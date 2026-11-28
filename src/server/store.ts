export type SqlValue = string | number | boolean | null | Uint8Array;
export type Row = Record<string, Exclude<SqlValue, boolean>>;
export interface Statement {
  sql: string;
  args: SqlValue[];
}

export interface Store {
  query(sql: string, ...args: SqlValue[]): Promise<Row[]>;
  one(sql: string, ...args: SqlValue[]): Promise<Row | undefined>;
  exec(sql: string, ...args: SqlValue[]): Promise<number>;
  batch(...statements: Statement[]): Promise<void>;
  guarded(guard: Statement, ...rest: Statement[]): Promise<boolean>;
}

export function stmt(sql: string, ...args: SqlValue[]): Statement {
  return { sql, args };
}

export function normalizeArg(value: SqlValue) {
  return typeof value === "boolean" ? Number(value) : value;
}

export function str(row: Row | undefined, key: string): string {
  const value = row?.[key];
  if (value == null) return "";
  return typeof value === "object" ? new TextDecoder().decode(value) : String(value);
}

export function num(row: Row | undefined, key: string): number {
  const value = Number(str(row, key));
  return Number.isFinite(value) ? value : 0;
}

export function bool(row: Row | undefined, key: string): boolean {
  const value = row?.[key];
  return value === 1 || value === "1" || value === "true";
}

export function json<T>(row: Row | undefined, key: string, fallback: T): T {
  const text = str(row, key);
  return text === "" ? fallback : JSON.parse(text);
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /unique constraint|primary key constraint/i.test(error.message);
}

export async function schemaVersion(db: Store): Promise<number> {
  const row = await db.one("SELECT value FROM app_meta WHERE key = 'schema_version'");
  return row ? num(row, "value") : 0;
}

export function trackedStore(driver: Store, now: () => Date): Store {
  let pending = 0;
  function estimate(writes: number) {
    const ts = now().toISOString();
    return stmt(`INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(app_meta.value AS INTEGER) + ? AS TEXT),
      updated_at = excluded.updated_at`, `writes.${ts.slice(0, 10)}`, String(writes), ts, writes);
  }
  return {
    query: driver.query.bind(driver),
    one: driver.one.bind(driver),
    async exec(sql, ...args) {
      const count = await driver.exec(sql, ...args);
      pending += count;
      return count;
    },
    async batch(...statements) {
      if (statements.length === 0) return;
      const snapshot = pending;
      pending = 0;
      try {
        await driver.batch(...statements, estimate(snapshot + statements.length * 2));
      } catch (error) {
        pending += snapshot;
        throw error;
      }
    },
    async guarded(guard, ...rest) {
      const snapshot = pending;
      pending = 0;
      try {
        const changed = await driver.guarded(guard, ...rest, estimate(snapshot + (rest.length + 1) * 2));
        if (!changed) pending += snapshot;
        return changed;
      } catch (error) {
        pending += snapshot;
        throw error;
      }
    },
  };
}
