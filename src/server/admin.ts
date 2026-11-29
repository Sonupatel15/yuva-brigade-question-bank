import { z } from "zod";
import { ApiError, bool, clampLimit, difficultySchema, hourBucket, json, notFound, num, parse, stmt, str } from "./core.ts";
import type { Context, Router, SqlValue } from "./core.ts";
import type { MailService } from "./mail.ts";
import { schemaVersion } from "./store.ts";

const writeLimit = 100_000;

async function getSettings(c: Context) {
  const row = await c.db.one("SELECT value FROM app_meta WHERE key = ?", `writes.${c.now().toISOString().slice(0, 10)}`);
  const writesToday = row ? num(row, "value") : 0;
  return {
    ...await c.settings(), passwordHashingEnabled: c.env.PASSWORD_HASHING_ENABLED === "true",
    passwordScheme: c.env.PASSWORD_SCHEME, mailMode: c.env.MAIL_MODE, appEnv: c.env.APP_ENV,
    writesToday, writeLimit, writeWarning: writesToday >= writeLimit * 0.7,
  };
}

const settings = z.object({
  difficultyTable: difficultySchema.optional(),
  selfRegistrationEnabled: z.boolean().optional(),
  draftRetentionDays: z.number().int().min(1).max(365).optional(),
  purgeEnabled: z.boolean().optional(),
  purgeAfterDays: z.number().int().min(30).optional(),
  readOnly: z.boolean().optional(),
});

async function updateSettings(c: Context) {
  const input = parse(settings, await c.body());
  const keys = {
    difficultyTable: "settings.difficulty_table", selfRegistrationEnabled: "settings.self_registration_enabled",
    draftRetentionDays: "settings.draft_retention_days", purgeEnabled: "settings.purge_enabled",
    purgeAfterDays: "settings.purge_after_days", readOnly: "read_only",
  } satisfies Record<keyof typeof input, string>;
  const entries = (Object.keys(keys) as (keyof typeof keys)[]).flatMap((key) => {
    const value = input[key];
    return value === undefined ? [] : [stmt(`INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    keys[key], JSON.stringify(value), c.now().toISOString())];
  });
  if (entries.length > 0) await c.db.batch(...entries, c.audit("settings.update", "settings", "", await c.settings(), input));
  return getSettings(c);
}

async function listSenders(c: Context, mail: MailService) {
  const day = c.now().toISOString().slice(0, 10);
  const rows = await c.db.query("SELECT * FROM mail_senders ORDER BY email");
  const counts = await c.db.query("SELECT status, COUNT(*) AS n FROM mail_outbox GROUP BY status");
  const outbox = { queued: 0, sent: 0, failed: 0 };
  for (const row of counts) {
    const status = str(row, "status");
    if (status === "queued" || status === "sent" || status === "failed") outbox[status] = num(row, "n");
  }
  return {
    senders: rows.map((row) => ({
      id: str(row, "id"), email: str(row, "email"), displayName: str(row, "display_name"),
      enabled: bool(row, "enabled"), dailyLimit: num(row, "daily_limit"),
      sentToday: str(row, "sent_day") === day ? num(row, "sent_count") : 0,
      lastUsedAt: row.last_used_at, consecutiveFailures: num(row, "consecutive_failures"),
      cooldownUntil: row.cooldown_until, lastError: row.last_error, hasCredential: mail.hasCredential(str(row, "email")),
    })),
    outbox, mailMode: c.env.MAIL_MODE,
  };
}

const senderPatch = z.object({
  enabled: z.boolean().optional(), dailyLimit: z.number().int().min(1).max(2000).optional(), clearCooldown: z.boolean().optional(),
});

async function updateSender(c: Context, mail: MailService) {
  const input = parse(senderPatch, await c.body());
  const clauses = ["updated_at = ?"];
  const args: SqlValue[] = [c.now().toISOString()];
  if (input.enabled !== undefined) { clauses.push("enabled = ?"); args.push(input.enabled); }
  if (input.dailyLimit !== undefined) { clauses.push("daily_limit = ?"); args.push(input.dailyLimit); }
  if (input.clearCooldown) clauses.push("cooldown_until = NULL", "consecutive_failures = 0", "last_error = NULL");
  const sender = c.param("id");
  await c.db.batch(stmt(`UPDATE mail_senders SET ${clauses.join(", ")} WHERE id = ?`, ...args, sender),
    c.audit("settings.mail_sender", "mail_sender", sender, null, input));
  return listSenders(c, mail);
}

async function listAudit(c: Context) {
  const conditions = ["1 = 1"];
  const args: SqlValue[] = [];
  for (const [key, condition, suffix] of [
    ["action", "l.action LIKE ?", "%"], ["actor", "l.actor_id = ?", ""],
    ["entityType", "l.entity_type = ?", ""], ["entityId", "l.entity_id = ?", ""],
    ["from", "l.occurred_at >= ?", ""], ["to", "l.occurred_at <= ?", "T23:59:59.999Z"],
  ]) {
    const value = c.q(key);
    if (value) { conditions.push(condition); args.push(value + suffix); }
  }
  const limit = clampLimit(Number(c.q("limit")));
  const cursor = Number(c.q("cursor"));
  const offset = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
  const rows = await c.db.query(`SELECT l.*, u.full_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
    WHERE ${conditions.join(" AND ")} ORDER BY l.occurred_at DESC, l.id DESC LIMIT ? OFFSET ?`, ...args, limit + 1, offset);
  return {
    items: rows.slice(0, limit).map((row) => ({
      id: str(row, "id"), occurredAt: str(row, "occurred_at"), action: str(row, "action"),
      actorId: row.actor_id, actorName: str(row, "full_name") || undefined, actorRole: row.actor_role,
      entityType: row.entity_type, entityId: row.entity_id, ip: row.ip_address ?? undefined,
      before: json(row, "before_json", undefined), after: json(row, "after_json", undefined),
    })),
    nextCursor: rows.length > limit ? String(offset + limit) : undefined,
  };
}

export async function health(c: Context) {
  const base = {
    appVersion: c.env.APP_VERSION || "1.2.0-dev", commit: c.env.APP_COMMIT || "unknown",
    minSchemaVersion: Number(c.env.MIN_SCHEMA_VERSION), password_hashing: c.env.PASSWORD_HASHING_ENABLED === "true",
    environment: c.env.APP_ENV, serverTime: c.now().toISOString(),
  };
  try {
    const version = await schemaVersion(c.db);
    return { ...base, status: version < base.minSchemaVersion ? "schema_too_old" : "ok", database: "ok", schemaVersion: version };
  } catch (error) {
    console.error("Database health check failed", error);
    return { ...base, status: "error", database: "unreachable", schemaVersion: 0 };
  }
}

export function registerAdmin(router: Router, getMail: (c: Context) => MailService) {
  const devMailbox = (c: Context) => getMail(c).mock && (c.env.APP_ENV === "local" || c.env.APP_ENV === "test");
  router.route("GET", "/api/v1/health", "public", health);
  router.route("GET", "/api/v1/config", "public", async (c) => {
    const settings = await c.settings();
    return {
      selfRegistrationEnabled: settings.selfRegistrationEnabled, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || "",
      appEnv: c.env.APP_ENV, devMailbox: devMailbox(c), passwordMin: 6, passwordMax: 14, difficultyTable: settings.difficultyTable,
    };
  });
  router.route("GET", "/api/v1/dev/mailbox", "public", async (c) => {
    if (!devMailbox(c)) throw notFound("Mailbox");
    await c.mail.processDue(50);
    return getMail(c).recent(50);
  });
  router.route("GET", "/api/v1/settings", "admin", getSettings);
  router.route("PATCH", "/api/v1/settings", "admin", updateSettings);
  router.route("GET", "/api/v1/mail-senders", "admin", (c) => listSenders(c, getMail(c)));
  router.route("PATCH", "/api/v1/mail-senders/:id", "admin", (c) => updateSender(c, getMail(c)));
  router.route("GET", "/api/v1/audit-logs", "admin", listAudit);
}

export async function daily(c: Context) {
  const settings = await c.settings();
  const now = c.now();
  const earlier = (hours: number) => new Date(now.valueOf() - hours * 3_600_000);
  const timestamp = now.toISOString();
  const authTokensRemoved = await c.db.exec("DELETE FROM auth_tokens WHERE expires_at < ?", earlier(24).toISOString());
  const refreshTokensRemoved = await c.db.exec("DELETE FROM refresh_tokens WHERE expires_at < ?", earlier(24).toISOString());
  const rateCountersRemoved = await c.db.exec("DELETE FROM counters WHERE name LIKE 'rl:%' AND name < ?", `rl:${hourBucket(earlier(2))}`);
  await c.db.exec("DELETE FROM app_meta WHERE key LIKE 'writes.%' AND key < ?", `writes.${earlier(40 * 24).toISOString().slice(0, 10)}`);
  const draftsCleaned = await c.db.exec(`UPDATE papers SET deleted_at = ?, version = version + 1
    WHERE status = 'draft' AND deleted_at IS NULL AND created_at < ?
    AND NOT EXISTS (SELECT 1 FROM exports e WHERE e.paper_id = papers.id)
    AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.paper_id = papers.id)`, timestamp, earlier(settings.draftRetentionDays * 24).toISOString());
  let questionsPurged = 0;
  if (settings.purgeEnabled) {
    const rows = await c.db.query(`SELECT id FROM questions q WHERE q.deleted_at IS NOT NULL AND q.deleted_at < ?
      AND NOT EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = q.id) LIMIT 200`, earlier(settings.purgeAfterDays * 24).toISOString());
    questionsPurged = rows.length;
    if (rows.length) await c.db.batch(...rows.flatMap((row) => {
      const questionId = str(row, "id");
      return [
        stmt("DELETE FROM question_tags WHERE question_id = ?", questionId),
        stmt("DELETE FROM question_versions WHERE question_id = ?", questionId),
        stmt("DELETE FROM questions WHERE id = ?", questionId),
      ];
    }), c.audit("data.purge", "question", "", null, { count: rows.length }));
  }
  if (draftsCleaned) await c.db.batch(c.audit("papers.auto_cleanup", "paper", "", null, { count: draftsCleaned }));
  return { authTokensRemoved, refreshTokensRemoved, rateCountersRemoved, draftsCleaned, questionsPurged };
}

export const maintenanceReadOnly = () =>
  new ApiError(503, "read_only", "The application is in read-only mode for maintenance");
