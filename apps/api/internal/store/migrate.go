package store

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Migrate applies db/migrations/*.sql in order to a local SQLite database, recording them in a
// d1_migrations table with the same shape Wrangler uses, so local and D1 behave alike.
// Remote D1 databases are migrated with `wrangler d1 migrations apply` instead.
func Migrate(ctx context.Context, d *DB, dir string) ([]string, error) {
	if _, err := d.SQL.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS d1_migrations(
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL)`); err != nil {
		return nil, fmt.Errorf("create d1_migrations: %w", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("read migrations: %w", err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	var applied []string
	for _, n := range names {
		row, err := d.One(ctx, "SELECT name FROM d1_migrations WHERE name = ?", n)
		if err != nil {
			return applied, err
		}
		if row != nil {
			continue
		}
		body, err := os.ReadFile(filepath.Join(dir, n))
		if err != nil {
			return applied, err
		}
		tx, err := d.SQL.BeginTx(ctx, nil)
		if err != nil {
			return applied, err
		}
		for _, stmt := range SplitSQL(string(body)) {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				_ = tx.Rollback()
				return applied, fmt.Errorf("%s: %w", n, err)
			}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO d1_migrations(name, applied_at) VALUES (?, ?)",
			n, time.Now().UTC().Format("2006-01-02 15:04:05")); err != nil {
			_ = tx.Rollback()
			return applied, err
		}
		if err := tx.Commit(); err != nil {
			return applied, err
		}
		applied = append(applied, n)
	}
	return applied, nil
}

// SchemaVersion reads app_meta.schema_version (0 when missing).
func SchemaVersion(ctx context.Context, d *DB) (int, error) {
	r, err := d.One(ctx, "SELECT value FROM app_meta WHERE key = 'schema_version'")
	if err != nil || r == nil {
		return 0, err
	}
	return r.Int("value"), nil
}

// SplitSQL splits a migration file into statements, ignoring "--" comments and semicolons
// inside quoted strings.
func SplitSQL(s string) []string {
	var out []string
	var b strings.Builder
	inQuote := false
	lines := strings.Split(s, "\n")
	for _, line := range lines {
		for i := 0; i < len(line); i++ {
			c := line[i]
			if !inQuote && c == '-' && i+1 < len(line) && line[i+1] == '-' {
				break
			}
			if c == '\'' {
				inQuote = !inQuote
			}
			if c == ';' && !inQuote {
				if st := strings.TrimSpace(b.String()); st != "" {
					out = append(out, st)
				}
				b.Reset()
				continue
			}
			b.WriteByte(c)
		}
		b.WriteByte('\n')
	}
	if st := strings.TrimSpace(b.String()); st != "" {
		out = append(out, st)
	}
	return out
}
