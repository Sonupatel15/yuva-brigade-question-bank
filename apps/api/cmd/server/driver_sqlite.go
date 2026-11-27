//go:build !pysqlite

package main

// Pure-Go SQLite driver (no cgo). `go mod tidy` adds it to go.mod.
// For PostgreSQL add: _ "github.com/jackc/pgx/v5/stdlib" (driver name "pgx").
import _ "modernc.org/sqlite"
