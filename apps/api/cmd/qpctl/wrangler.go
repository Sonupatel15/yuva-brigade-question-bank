package main

// A minimal database/sql driver that runs statements against a REMOTE Cloudflare D1 database
// through the workspace's locked Wrangler. Used only by qpctl for remote operations
// (bootstrap, seed, password migration, export). Writes go through a temporary
// 0600 SQL file (so values never appear in process arguments) that is deleted immediately;
// SELECTs use --command. Requires Node.js and a logged-in Wrangler (or CLOUDFLARE_API_TOKEN).

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var registerOnce sync.Once

func registerWrangler() { registerOnce.Do(func() { sql.Register("wrangler", wranglerDriver{}) }) }

type wranglerDriver struct{}

func (wranglerDriver) Open(dsn string) (driver.Conn, error) {
	name, env, _ := strings.Cut(dsn, "|")
	return &wconn{db: name, env: env}, nil
}

type wconn struct {
	db, env string
	tx      *wtx
}

type wresult struct {
	Results []map[string]any `json:"results"`
	Success bool             `json:"success"`
	Meta    struct {
		Changes int64 `json:"changes"`
	} `json:"meta"`
}

func (c *wconn) run(sqlText string, query bool) ([]wresult, error) {
	args := []string{"wrangler", "d1", "execute", c.db, "--remote", "--json", "--yes"}
	if c.env != "" {
		args = append(args, "--env", c.env)
	}
	if query {
		args = append(args, "--command", sqlText)
	} else {
		f, err := os.CreateTemp("", "qpctl-*.sql")
		if err != nil {
			return nil, err
		}
		defer os.Remove(f.Name())
		_ = f.Chmod(0o600)
		if _, err := f.WriteString(sqlText); err != nil {
			f.Close()
			return nil, err
		}
		f.Close()
		args = append(args, "--file", f.Name())
	}
	args[0] = filepath.Join("..", "web", "node_modules", "wrangler", "bin", "wrangler.js")
	cmd := exec.Command("node", args...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("wrangler: %v: %s", err, strings.TrimSpace(errb.String()+" "+out.String()))
	}
	body := out.Bytes()
	if i := bytes.IndexByte(body, '['); i >= 0 {
		body = body[i:]
	}
	var res []wresult
	if err := json.Unmarshal(body, &res); err != nil {
		if query {
			return nil, fmt.Errorf("wrangler output not understood: %w", err)
		}
		return nil, nil // file imports may not return per-statement JSON
	}
	return res, nil
}

func (c *wconn) Prepare(q string) (driver.Stmt, error) { return &wstmt{c: c, q: q}, nil }
func (c *wconn) Close() error                          { return nil }
func (c *wconn) Begin() (driver.Tx, error) {
	c.tx = &wtx{c: c}
	return c.tx, nil
}

func (c *wconn) ExecContext(_ context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	s, err := inline(q, args)
	if err != nil {
		return nil, err
	}
	if c.tx != nil {
		c.tx.stmts = append(c.tx.stmts, s)
		return driver.RowsAffected(1), nil
	}
	res, err := c.run(s+";", false)
	if err != nil {
		return nil, err
	}
	var n int64 = 1
	if len(res) > 0 {
		n = res[len(res)-1].Meta.Changes
	}
	return driver.RowsAffected(n), nil
}

func (c *wconn) QueryContext(_ context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	s, err := inline(q, args)
	if err != nil {
		return nil, err
	}
	res, err := c.run(s, true)
	if err != nil {
		return nil, err
	}
	r := &wrows{}
	if len(res) > 0 {
		r.rows = res[len(res)-1].Results
	}
	cols := map[string]bool{}
	for _, row := range r.rows {
		for k := range row {
			cols[k] = true
		}
	}
	for k := range cols {
		r.cols = append(r.cols, k)
	}
	sort.Strings(r.cols)
	return r, nil
}

type wtx struct {
	c     *wconn
	stmts []string
}

func (t *wtx) Commit() error {
	t.c.tx = nil
	if len(t.stmts) == 0 {
		return nil
	}
	_, err := t.c.run(strings.Join(t.stmts, ";\n")+";", false)
	return err
}
func (t *wtx) Rollback() error { t.c.tx = nil; return nil }

type wstmt struct {
	c *wconn
	q string
}

func (s *wstmt) Close() error  { return nil }
func (s *wstmt) NumInput() int { return -1 }
func (s *wstmt) Exec(a []driver.Value) (driver.Result, error) {
	return s.c.ExecContext(context.Background(), s.q, toNamed(a))
}
func (s *wstmt) Query(a []driver.Value) (driver.Rows, error) {
	return s.c.QueryContext(context.Background(), s.q, toNamed(a))
}

func toNamed(a []driver.Value) []driver.NamedValue {
	out := make([]driver.NamedValue, len(a))
	for i, v := range a {
		out[i] = driver.NamedValue{Ordinal: i + 1, Value: v}
	}
	return out
}

type wrows struct {
	cols []string
	rows []map[string]any
	i    int
}

func (r *wrows) Columns() []string { return r.cols }
func (r *wrows) Close() error      { return nil }
func (r *wrows) Next(dest []driver.Value) error {
	if r.i >= len(r.rows) {
		return io.EOF
	}
	row := r.rows[r.i]
	r.i++
	for i, c := range r.cols {
		switch v := row[c].(type) {
		case float64:
			if v == float64(int64(v)) {
				dest[i] = int64(v)
			} else {
				dest[i] = v
			}
		case bool:
			dest[i] = v
		case string:
			dest[i] = v
		case nil:
			dest[i] = nil
		default:
			b, _ := json.Marshal(v)
			dest[i] = string(b)
		}
	}
	return nil
}

// inline replaces ? placeholders (outside string literals) with escaped SQL literals.
func inline(q string, args []driver.NamedValue) (string, error) {
	var b strings.Builder
	n := 0
	inQuote := false
	for i := 0; i < len(q); i++ {
		ch := q[i]
		if ch == '\'' {
			inQuote = !inQuote
		}
		if ch == '?' && !inQuote {
			if n >= len(args) {
				return "", errors.New("not enough arguments")
			}
			b.WriteString(literal(args[n].Value))
			n++
			continue
		}
		b.WriteByte(ch)
	}
	if n != len(args) {
		return "", fmt.Errorf("expected %d arguments, got %d", n, len(args))
	}
	return b.String(), nil
}

func literal(v any) string {
	switch x := v.(type) {
	case nil:
		return "NULL"
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case bool:
		if x {
			return "1"
		}
		return "0"
	case []byte:
		return quote(string(x))
	case string:
		return quote(x)
	case time.Time:
		return quote(x.UTC().Format("2006-01-02T15:04:05.000Z"))
	}
	return quote(fmt.Sprint(v))
}

func quote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
