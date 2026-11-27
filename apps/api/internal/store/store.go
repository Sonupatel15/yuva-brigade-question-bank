// Package store is the database port: a thin, portable layer over database/sql that works with
// Cloudflare D1 (via workers-go), SQLite and PostgreSQL. All SQL is parameterised.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Stmt is one parameterised statement.
type Stmt struct {
	SQL  string
	Args []any
}

// S builds a statement.
func S(q string, args ...any) Stmt { return Stmt{SQL: q, Args: args} }

// BatchFunc executes statements atomically. D1 supplies a native batch; SQL databases use a transaction.
type BatchFunc func(ctx context.Context, stmts []Stmt) error

// DB wraps *sql.DB with helpers. It is safe for concurrent use.
type DB struct {
	SQL      *sql.DB
	Postgres bool
	// NativeBatch, when set, is used instead of a database/sql transaction (Cloudflare D1).
	NativeBatch BatchFunc
	// Clock for the write estimate; defaults to time.Now.
	Now func() time.Time

	mu      sync.Mutex
	pending int // rows written since the last flush of the daily estimate
}

// MaxParams keeps IN lists inside D1's 100 bound parameters per query (spec 13.3).
const MaxParams = 90

// Open wraps an existing *sql.DB.
func Open(db *sql.DB, postgres bool) *DB {
	return &DB{SQL: db, Postgres: postgres, Now: func() time.Time { return time.Now().UTC() }}
}

func (d *DB) rebind(q string) string {
	if !d.Postgres {
		return q
	}
	var b strings.Builder
	n := 0
	for _, r := range q {
		if r == '?' {
			n++
			b.WriteString("$" + strconv.Itoa(n))
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// Row is one result row keyed by column name.
type Row map[string]any

// Query returns all rows.
func (d *DB) Query(ctx context.Context, q string, args ...any) ([]Row, error) {
	rows, err := d.SQL.QueryContext(ctx, d.rebind(q), normArgs(args)...)
	if err != nil {
		return nil, fmt.Errorf("query: %w", err)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []Row
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		r := make(Row, len(cols))
		for i, c := range cols {
			r[c] = vals[i]
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// One returns the first row or nil.
func (d *DB) One(ctx context.Context, q string, args ...any) (Row, error) {
	rows, err := d.Query(ctx, q, args...)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}

// Exec runs one statement and returns rows affected.
func (d *DB) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	res, err := d.SQL.ExecContext(ctx, d.rebind(q), normArgs(args)...)
	if err != nil {
		return 0, fmt.Errorf("exec: %w", err)
	}
	n, _ := res.RowsAffected()
	d.count(int(n))
	return n, nil
}

// Batch runs statements atomically (one D1 batch or one SQL transaction).
func (d *DB) Batch(ctx context.Context, stmts ...Stmt) error {
	if len(stmts) == 0 {
		return nil
	}
	stmts = append(stmts, d.estimateStmt(len(stmts)))
	if d.NativeBatch != nil {
		for i := range stmts {
			stmts[i].SQL = d.rebind(stmts[i].SQL)
			stmts[i].Args = normArgs(stmts[i].Args)
		}
		return d.NativeBatch(ctx, stmts)
	}
	tx, err := d.SQL.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	for _, s := range stmts {
		if _, err := tx.ExecContext(ctx, d.rebind(s.SQL), normArgs(s.Args)...); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("batch: %w", err)
		}
	}
	return tx.Commit()
}

// Guarded runs an optimistic-locking guard statement (UPDATE ... WHERE id = ? AND version = ?)
// and, only if it changed exactly one row, the remaining statements. Returns false on conflict.
// With SQL databases everything is one transaction. With D1 the guard runs first and the rest
// as one batch (D1 batches cannot abort conditionally); the guard row is already committed then.
func (d *DB) Guarded(ctx context.Context, guard Stmt, rest ...Stmt) (bool, error) {
	if d.NativeBatch != nil {
		n, err := d.Exec(ctx, guard.SQL, guard.Args...)
		if err != nil || n != 1 {
			return false, err
		}
		return true, d.Batch(ctx, rest...)
	}
	tx, err := d.SQL.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, d.rebind(guard.SQL), normArgs(guard.Args)...)
	if err != nil {
		_ = tx.Rollback()
		return false, fmt.Errorf("guard: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		_ = tx.Rollback()
		return false, nil
	}
	for _, s := range append(rest, d.estimateStmt(len(rest)+1)) {
		if _, err := tx.ExecContext(ctx, d.rebind(s.SQL), normArgs(s.Args)...); err != nil {
			_ = tx.Rollback()
			return false, fmt.Errorf("batch: %w", err)
		}
	}
	return true, tx.Commit()
}

// count accumulates single-statement writes; they are flushed with the next batch.
func (d *DB) count(n int) {
	d.mu.Lock()
	d.pending += n
	d.mu.Unlock()
}

// estimateStmt upserts the daily write estimate (spec 7.5 guard rail). Each statement is
// counted as two rows to approximate index updates.
func (d *DB) estimateStmt(stmts int) Stmt {
	d.mu.Lock()
	n := d.pending + stmts*2
	d.pending = 0
	d.mu.Unlock()
	now := d.Now()
	key := "writes." + now.Format("2006-01-02")
	ts := now.Format("2006-01-02T15:04:05.000Z")
	return S(`INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(app_meta.value AS INTEGER) + ? AS TEXT), updated_at = ?`,
		key, strconv.Itoa(n), ts, n, ts)
}

func normArgs(args []any) []any {
	out := make([]any, len(args))
	for i, a := range args {
		switch v := a.(type) {
		case bool:
			if v {
				out[i] = int64(1)
			} else {
				out[i] = int64(0)
			}
		case int:
			out[i] = int64(v)
		case *string:
			if v == nil {
				out[i] = nil
			} else {
				out[i] = *v
			}
		case *int:
			if v == nil {
				out[i] = nil
			} else {
				out[i] = int64(*v)
			}
		case *float64:
			if v == nil {
				out[i] = nil
			} else {
				out[i] = *v
			}
		default:
			out[i] = a
		}
	}
	return out
}

// IsUniqueViolation detects unique-constraint errors on SQLite, D1 and PostgreSQL.
func IsUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	m := strings.ToLower(err.Error())
	return strings.Contains(m, "unique constraint") || strings.Contains(m, "duplicate key") || strings.Contains(m, "constraint failed: unique")
}

// ErrNoRows is returned by helpers that require a row.
var ErrNoRows = errors.New("no rows")

// Placeholders returns "?,?,?" for n values.
func Placeholders(n int) string {
	if n <= 0 {
		return "NULL"
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// Chunks splits ids into groups of at most size.
func Chunks(ids []string, size int) [][]string {
	var out [][]string
	for len(ids) > 0 {
		n := min(size, len(ids))
		out = append(out, ids[:n])
		ids = ids[n:]
	}
	return out
}

// Anys converts strings to []any for query args.
func Anys(s []string) []any {
	out := make([]any, len(s))
	for i, v := range s {
		out[i] = v
	}
	return out
}

// ---------- Row accessors (tolerant of int64/float64/string/[]byte from different drivers) ----------

// Str returns a column as string ("" for NULL).
func (r Row) Str(k string) string {
	switch v := r[k].(type) {
	case nil:
		return ""
	case string:
		return v
	case []byte:
		return string(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case time.Time:
		return v.UTC().Format("2006-01-02T15:04:05.000Z")
	default:
		return fmt.Sprint(v)
	}
}

// NStr returns a column as *string (nil for NULL).
func (r Row) NStr(k string) *string {
	if r[k] == nil {
		return nil
	}
	s := r.Str(k)
	return &s
}

// Int returns a column as int.
func (r Row) Int(k string) int {
	switch v := r[k].(type) {
	case int64:
		return int(v)
	case float64:
		return int(v)
	case string:
		n, _ := strconv.Atoi(v)
		return n
	case []byte:
		n, _ := strconv.Atoi(string(v))
		return n
	case bool:
		if v {
			return 1
		}
	}
	return 0
}

// NInt returns a column as *int.
func (r Row) NInt(k string) *int {
	if r[k] == nil {
		return nil
	}
	n := r.Int(k)
	return &n
}

// Float returns a column as float64.
func (r Row) Float(k string) float64 {
	switch v := r[k].(type) {
	case int64:
		return float64(v)
	case float64:
		return v
	case string:
		f, _ := strconv.ParseFloat(v, 64)
		return f
	case []byte:
		f, _ := strconv.ParseFloat(string(v), 64)
		return f
	}
	return 0
}

// NFloat returns a column as *float64.
func (r Row) NFloat(k string) *float64 {
	if r[k] == nil {
		return nil
	}
	f := r.Float(k)
	return &f
}

// Bool returns an INTEGER 0/1 column as bool.
func (r Row) Bool(k string) bool { return r.Int(k) != 0 }

// JSON decodes a JSON text column into v (no-op for NULL).
func (r Row) JSON(k string, v any) error {
	s := r.Str(k)
	if s == "" {
		return nil
	}
	return json.Unmarshal([]byte(s), v)
}

// RawJSON returns a JSON column as json.RawMessage (null for NULL).
func (r Row) RawJSON(k string) json.RawMessage {
	s := r.Str(k)
	if s == "" {
		return json.RawMessage("null")
	}
	return json.RawMessage(s)
}

// MustJSON marshals v to a JSON string for storage.
func MustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "null"
	}
	return string(b)
}
