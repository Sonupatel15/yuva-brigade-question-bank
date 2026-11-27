package main

import (
	"database/sql/driver"
	"testing"
)

func TestInline(t *testing.T) {
	got, err := inline("INSERT INTO t VALUES (?, ?, '?', ?, ?)", []driver.NamedValue{{Value: "O'Brien"}, {Value: int64(3)}, {Value: nil}, {Value: 1.5}})
	if err != nil || got != "INSERT INTO t VALUES ('O''Brien', 3, '?', NULL, 1.5)" {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := inline("SELECT ?", nil); err == nil {
		t.Fatal("expected error")
	}
}
