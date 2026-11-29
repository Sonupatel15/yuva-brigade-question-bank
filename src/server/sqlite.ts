import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { backup, DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { normalizeArg } from "./store.ts";
import type { Row, Statement, Store } from "./store.ts";

function rowValues(row: Record<string, SQLOutputValue>): Row {
  const normalized: Row = {};
  for (const [column, value] of Object.entries(row)) {
    if (typeof value === "bigint") {
      const integer = Number(value);
      if (!Number.isSafeInteger(integer)) throw new Error(`SQLite value in ${column} is outside the safe integer range`);
      normalized[column] = integer;
    } else {
      normalized[column] = value;
    }
  }
  return normalized;
}

export function openSQLite(databaseUrl = "file:.data/local.db") {
  if (!databaseUrl.startsWith("file:") && databaseUrl !== ":memory:") {
    throw new Error("DATABASE_URL must be file:<path> for the Node.js SQLite server");
  }
  const filename = databaseUrl.startsWith("file://") ? fileURLToPath(databaseUrl) : databaseUrl.replace(/^file:/, "");
  if (!filename) throw new Error("DATABASE_URL needs a SQLite file path");
  if (filename !== ":memory:") mkdirSync(dirname(resolve(filename)), { recursive: true });
  const connection = new DatabaseSync(filename);
  connection.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");

  function run(statement: Statement): number {
    return Number(connection.prepare(statement.sql).run(...statement.args.map(normalizeArg)).changes);
  }

  function transaction<T>(job: () => T): T {
    connection.exec("BEGIN IMMEDIATE");
    try {
      const result = job();
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  }

  const db: Store = {
    async query(sql, ...args) { return connection.prepare(sql).all(...args.map(normalizeArg)).map(rowValues); },
    async one(sql, ...args) {
      const row = connection.prepare(sql).get(...args.map(normalizeArg));
      return row && rowValues(row);
    },
    async exec(sql, ...args) { return run({ sql, args }); },
    async batch(...statements) { transaction(() => { for (const statement of statements) run(statement); }); },
    async guarded(guard, ...rest) {
      return transaction(() => {
        // A non-matching guard must not commit an accidental multi-row update.
        connection.exec("SAVEPOINT optimistic_lock");
        const changed = run(guard) === 1;
        if (!changed) connection.exec("ROLLBACK TO optimistic_lock");
        connection.exec("RELEASE optimistic_lock");
        if (changed) for (const statement of rest) run(statement);
        return changed;
      });
    },
  };

  function migrate(dir = fileURLToPath(new URL("../../db/migrations/", import.meta.url))): string[] {
    connection.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL
    )`);
    const applied: string[] = [];
    for (const name of readdirSync(dir).filter((file) => /^\d+_.+\.sql$/.test(file)).sort()) {
      try {
        transaction(() => {
          if (connection.prepare("SELECT name FROM d1_migrations WHERE name = ?").get(name)) return;
          connection.exec(readFileSync(resolve(dir, name), "utf8"));
          connection.prepare("INSERT INTO d1_migrations(name, applied_at) VALUES (?, CURRENT_TIMESTAMP)").run(name);
          applied.push(name);
        });
      } catch (error) {
        throw new Error(`Failed to apply ${name}`, { cause: error });
      }
    }
    return applied;
  }

  return { db, migrate, backup: (filename: string) => backup(connection, filename), close: () => connection.close() };
}
