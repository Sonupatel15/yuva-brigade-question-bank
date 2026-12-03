import { z } from "zod";
import { stmt, str } from "./store.ts";
import type { Statement, Store } from "./store.ts";

export { bool, isUniqueViolation, json, num, stmt, str } from "./store.ts";
export type { Row, SqlValue, Statement, Store } from "./store.ts";

export type Env = Record<string, string | undefined>;
export type Access = "public" | "user" | "guest" | "staff" | "admin" | "must-change";
export type Handler = (context: Context) => unknown | Promise<unknown>;
export interface Router {
  route(method: string, path: string, access: Access, handler: Handler): void;
}

export interface Actor {
  userId: string;
  role: string;
  email: string;
  name: string;
  ip: string;
  requestId: string;
  userAgent: string;
  guestAttemptId: string;
  guestRoomId: string;
  mustChange: boolean;
}

export interface Files {
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | undefined>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

export interface Mail {
  enqueue(to: string, template: string, payload: Record<string, string>): Statement;
  processDue(limit: number): Promise<number>;
}

export interface Settings {
  difficultyTable: Record<string, number[]>;
  selfRegistrationEnabled: boolean;
  draftRetentionDays: number;
  purgeEnabled: boolean;
  purgeAfterDays: number;
  readOnly: boolean;
}

export interface Context {
  db: Store;
  request: Request;
  url: URL;
  actor: Actor;
  env: Env;
  mail: Mail;
  files: Files;
  param(name: string): string;
  q(name: string): string;
  body(): Promise<unknown>;
  now(): Date;
  audit(action: string, entityType: string, entityId: string, before?: unknown, after?: unknown): Statement;
  settings(): Promise<Settings>;
  hit(scope: string, identity: string, limit: number): Promise<boolean>;
  verifyTurnstile(token: string): Promise<boolean>;
  guestToken(attemptId: string, roomId: string, expires: Date): Promise<void>;
  setCookie(name: string, value: string, path: string, expires: Date): void;
  clearCookie(name: string, path: string): void;
  cookie(name: string): string;
  after(task: Promise<unknown>): void;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const invalid = (field: string, message: string) =>
  new ApiError(422, "validation_failed", "Some fields are invalid", [{ field, message }]);
export const notFound = (entity: string) => new ApiError(404, "not_found", `${entity} not found`);
export const conflict = (message: string, details?: unknown) => new ApiError(409, "conflict", message, details);
export const duplicate = (message: string, details?: unknown) => new ApiError(409, "duplicate", message, details);
export const forbidden = (message: string) => new ApiError(403, "forbidden", message);

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new ApiError(422, "validation_failed", "Some fields are invalid",
    result.error.issues.map((issue) => ({ field: issue.path.join(".") || "body", message: issue.message })));
}

export function id(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const view = new DataView(bytes.buffer);
  const now = Date.now();
  view.setUint16(0, Math.floor(now / 2 ** 32));
  view.setUint32(2, now);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function clampLimit(value: number): number {
  return Number.isInteger(value) && value > 0 && value <= 200 ? value : 50;
}

export const hourBucket = (date: Date) => date.toISOString().slice(0, 13).replace(/\D/g, "");

export function auditStatement(actor: Actor, date: Date, action: string, entityType: string, entityId: string, before: unknown, after: unknown,
  onlyAfterChange = false) {
  const values = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";
  return stmt(`INSERT INTO audit_logs(id, occurred_at, actor_id, actor_role, action, entity_type, entity_id, before_json, after_json, ip_address, request_id)
    ${onlyAfterChange ? `SELECT ${values} WHERE changes() = 1` : `VALUES (${values})`}`, id(), date.toISOString(),
    (actor.userId || (actor.guestAttemptId && `guest:${actor.guestAttemptId}`)) || null, actor.role || null, action,
    entityType || null, entityId || null, before == null ? null : JSON.stringify(before),
    after == null ? null : JSON.stringify(after), actor.ip || null, actor.requestId || null);
}

const difficultySchema = z.record(z.string(), z.array(z.number().int().nonnegative()).length(5))
  .refine((table) => Object.keys(table).length === 5 && [1, 2, 3, 4, 5].every((level) =>
    table[level]?.reduce((sum, value) => sum + value, 0) === 100));
export { difficultySchema };

export async function readSettings(db: Store, env: Env): Promise<Settings> {
  const settings: Settings = {
    difficultyTable: { 1: [50, 30, 15, 5, 0], 2: [30, 35, 20, 10, 5], 3: [10, 20, 40, 20, 10], 4: [5, 10, 20, 35, 30], 5: [0, 5, 15, 30, 50] },
    selfRegistrationEnabled: env.SELF_REGISTRATION_ENABLED !== "false",
    draftRetentionDays: 14, purgeEnabled: false, purgeAfterDays: 180, readOnly: false,
  };
  for (const row of await db.query("SELECT key, value FROM app_meta WHERE key LIKE 'settings.%' OR key = 'read_only'")) {
    const value = str(row, "value");
    switch (str(row, "key")) {
      case "settings.difficulty_table":
        settings.difficultyTable = difficultySchema.parse(JSON.parse(value));
        break;
      case "settings.self_registration_enabled": settings.selfRegistrationEnabled = value === "true"; break;
      case "settings.draft_retention_days": settings.draftRetentionDays = Number(value); break;
      case "settings.purge_enabled": settings.purgeEnabled = value === "true"; break;
      case "settings.purge_after_days": settings.purgeAfterDays = Number(value); break;
      case "read_only": settings.readOnly = value === "true"; break;
    }
  }
  return settings;
}
