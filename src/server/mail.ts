import { z } from "zod";
import { id, json, num, stmt, str } from "./core.ts";
import type { Env, Mail, Row, Store } from "./core.ts";

const senderSchema = z.object({
  email: z.email(),
  // SMTP login when it differs from the From address (e.g. Brevo, SendGrid "apikey", Resend "resend").
  username: z.string().min(1).optional(),
  appPassword: z.string().min(1),
  displayName: z.string().trim().min(1),
});
const localSenderSchema = senderSchema.extend({ displayName: senderSchema.shape.displayName.default("Question Paper Platform") });
export type Sender = z.output<typeof senderSchema>;
export interface Message {
  from: string;
  fromName: string;
  to: string;
  subject: string;
  body: string;
  sentAt: string;
}
export type Transport = (sender: Sender, message: Message) => Promise<void>;
export class SmtpAuthError extends Error {}

function render(template: string, payload: Record<string, string>, origin: string): [string, string] {
  const greeting = `Hello ${payload.name || "there"},\n\n`;
  const link = (path: string) => `${origin}/${path}?token=${encodeURIComponent(payload.token ?? "")}`;
  switch (template) {
    case "verify_email":
      return ["Verify your email address", `${greeting}Please verify your email address to activate your account:\n${link("verify-email")}\n\nThe link is valid for 24 hours. If you did not register, you can ignore this email.\n`];
    case "invite":
      return ["You have been invited to the Question Paper Platform", `${greeting}An account has been created for you (role: ${payload.role}). Set your password here:\n${link("accept-invite")}\n\nThe link is valid for 72 hours.\n`];
    case "password_reset":
      return ["Reset your password", `${greeting}Use this link to set a new password:\n${link("reset-password")}\n\nThe link is valid for 30 minutes and can be used once. If you did not ask for this, ignore this email; your password stays unchanged.\n`];
    case "test":
      return ["Test email from the Question Paper Platform", "If you can read this, email delivery works.\n"];
    default:
      return ["Message from the Question Paper Platform", payload.body ?? ""];
  }
}

export function createMail(db: Store, env: Env, now: () => Date, smtp: Transport) {
  const mock = env.MAIL_MODE === "log";
  let senders: Sender[] = [];
  if (env.MAIL_SENDERS?.trim()) {
    try {
      senders = z.array(env.APP_ENV === "production" ? senderSchema : localSenderSchema).parse(JSON.parse(env.MAIL_SENDERS));
    } catch {
      throw new Error("MAIL_SENDERS must be a JSON array with email, appPassword, displayName (required in production), and optional username");
    }
  }
  if (!mock && senders.length === 0) throw new Error("MAIL_MODE=smtp requires one or more MAIL_SENDERS");
  const credentials = new Map(senders.map((sender) => [sender.email.toLowerCase(), sender]));
  if (mock && credentials.size === 0) {
    const email = "mock-sender@localhost";
    credentials.set(email, { email, appPassword: "", displayName: "Question Paper Platform (mock)" });
  }
  const configuredEmails = JSON.stringify([...credentials.keys()]);
  const mailbox: Message[] = [];

  function enqueue(to: string, template: string, payload: Record<string, string>, messageId: string) {
    const timestamp = now().toISOString();
    return stmt(`INSERT INTO mail_outbox(id, to_email, template, payload_json, status, attempts, next_attempt_at, created_at)
      VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)`, messageId, to.toLowerCase(), template, JSON.stringify(payload), timestamp, timestamp);
  }

  async function sendOne(row: Row): Promise<boolean> {
    const moment = now();
    const timestamp = moment.toISOString();
    const day = timestamp.slice(0, 10);
    const minutes = (n: number) => new Date(moment.valueOf() + n * 60_000).toISOString();
    const messageId = str(row, "id");
    // Lease the message before contacting SMTP; a crashed process leaves it eligible for retry.
    const claimed = await db.exec(`UPDATE mail_outbox SET next_attempt_at = ?
      WHERE id = ? AND status = 'queued' AND next_attempt_at <= ?`, minutes(15), messageId, timestamp);
    if (!claimed) return false;
    const sender = await db.one(`UPDATE mail_senders SET sent_count = CASE WHEN sent_day = ? THEN sent_count + 1 ELSE 1 END,
      sent_day = ?, last_used_at = ?, updated_at = ?
      WHERE id = (SELECT id FROM mail_senders WHERE enabled = 1 AND (cooldown_until IS NULL OR cooldown_until <= ?)
        AND (sent_day IS NULL OR sent_day <> ? OR sent_count < daily_limit)
        AND (? OR email IN (SELECT value FROM json_each(?)))
        ORDER BY COALESCE(last_used_at, ''), email LIMIT 1) RETURNING id, email, display_name`,
    day, day, timestamp, timestamp, timestamp, day, mock, configuredEmails);
    if (!sender) {
      await db.exec("UPDATE mail_outbox SET last_error = 'no sender available' WHERE id = ?", messageId);
      return false;
    }
    const senderId = str(sender, "id");
    const email = str(sender, "email");
    const credential = credentials.get(email);
    if (!credential && !mock) throw new Error("Selected SMTP sender is missing from MAIL_SENDERS");
    const [subject, body] = render(str(row, "template"), json<Record<string, string>>(row, "payload_json", {}), env.PUBLIC_ORIGIN ?? "");
    const message = { from: email, fromName: str(sender, "display_name"), to: str(row, "to_email"), subject, body, sentAt: timestamp };
    try {
      if (mock) {
        mailbox.push(message);
        if (mailbox.length > 200) mailbox.shift();
      } else if (credential) {
        await smtp(credential, message);
      }
    } catch (error) {
      const attempts = num(row, "attempts") + 1;
      const authFailed = error instanceof SmtpAuthError;
      const reason = authFailed ? "SMTP authentication failed" : "SMTP delivery failed";
      const audit = (action: string, type: string, entityId: string, data: Record<string, string>) => stmt(
        `INSERT INTO audit_logs(id, occurred_at, actor_role, action, entity_type, entity_id, after_json)
         VALUES (?, ?, 'system', ?, ?, ?, ?)`, id(), timestamp, action, type, entityId, JSON.stringify(data));
      const failed = attempts >= 5;
      await db.batch(
        authFailed
          ? stmt("UPDATE mail_senders SET enabled = 0, last_error = ?, updated_at = ? WHERE id = ?", reason, timestamp, senderId)
          : stmt("UPDATE mail_senders SET cooldown_until = ?, consecutive_failures = consecutive_failures + 1, last_error = ?, updated_at = ? WHERE id = ?",
            minutes(15), reason, timestamp, senderId),
        audit(authFailed ? "mail.sender_disabled" : "mail.sender_cooldown", "mail_sender", senderId, { email, error: reason }),
        stmt("UPDATE mail_outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, sender_id = ? WHERE id = ?",
          failed ? "failed" : "queued", attempts, minutes([1, 5, 15, 60][Math.min(3, attempts - 1)]), reason, senderId, messageId),
        ...(failed ? [audit("mail.failed", "mail_outbox", messageId, { to: message.to })] : []),
      );
      return false;
    }
    await db.batch(
      stmt("UPDATE mail_outbox SET status = 'sent', sent_at = ?, sender_id = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?",
        timestamp, senderId, messageId),
      stmt("UPDATE mail_senders SET consecutive_failures = 0, last_error = NULL WHERE id = ?", senderId),
    );
    return true;
  }

  return {
    mock,
    hasCredential: (email: string) => mock || credentials.has(email),
    recent: (limit: number) => mailbox.slice(-limit).reverse(),
    async syncSenders() {
      const timestamp = now().toISOString();
      // Avoid rewriting unchanged rows on cold Worker starts.
      const existing = new Map((await db.query("SELECT email, display_name FROM mail_senders"))
        .map((row) => [str(row, "email"), str(row, "display_name")]));
      await db.batch(...Array.from(credentials.entries()).filter(([email, sender]) => existing.get(email) !== sender.displayName)
        .map(([email, sender]) => stmt(`INSERT INTO mail_senders(id, email, display_name, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET display_name = excluded.display_name`,
        id(), email, sender.displayName, timestamp, timestamp)));
    },
    enqueue(to: string, template: string, payload: Record<string, string>) { return enqueue(to, template, payload, id()); },
    async processDue(limit: number) {
      const rows = await db.query(`SELECT * FROM mail_outbox WHERE status = 'queued' AND next_attempt_at <= ?
        ORDER BY next_attempt_at LIMIT ?`, now().toISOString(), limit);
      let sent = 0;
      for (const row of rows) if (await sendOne(row)) sent++;
      return sent;
    },
    async sendTest(to: string) {
      const messageId = id();
      await db.batch(enqueue(to, "test", {}, messageId));
      const row = await db.one("SELECT * FROM mail_outbox WHERE id = ?", messageId);
      if (!row) throw new Error("Test email is missing from the outbox");
      if (!(await sendOne(row))) throw new Error("Test email queued for retry; check mail sender status");
    },
  } satisfies Mail & Record<string, unknown>;
}

export type MailService = ReturnType<typeof createMail>;
