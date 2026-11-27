//go:build !pysqlite

// Package testdb registers the SQLite driver for tests.
package testdb

import _ "modernc.org/sqlite"
