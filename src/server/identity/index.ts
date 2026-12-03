import { z } from "zod";
import {
  ApiError, auditStatement, bool, clampLimit, conflict, duplicate, forbidden, id, invalid, isUniqueViolation,
  notFound, num, parse, stmt, str,
  type Actor, type Context, type Row, type Router, type SqlValue, type Statement,
} from "../core.ts";
import {
  issueToken, passwordPolicy, passwordsMatch, randomToken, readToken, tokenHash, unixSeconds,
} from "./crypto.ts";
import { ensureBuiltInTemplates } from "../papers/templates.ts";

export { generateKey, validateKeys } from "./crypto.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const ended = "Session ended, please log in again";
const genericRegister = { message: "If the address can be registered, a verification email has been sent. Please check your inbox." };
const permissions: Record<string, string[]> = {
  admin: [
    "users.manage", "users.delete", "users.assign_staff", "settings.manage", "templates.manage", "templates.view",
    "questions.view", "questions.edit", "questions.restore_all", "data.purge", "papers.create", "papers.view_all",
    "rooms.manage_all", "audit.view", "tests.take",
  ],
  setter: ["templates.view", "questions.view", "questions.edit", "papers.create", "tests.take"],
  student: ["tests.take"],
};

const emptyString = z.string().nullish().transform((value) => value ?? "");
const falseFlag = z.boolean().nullish().transform((value) => value ?? false);
const emailInput = z.object({ email: emptyString, turnstileToken: emptyString });
const loginInput = emailInput.extend({ password: emptyString, role: emptyString, rememberMe: falseFlag });
const registerInput = emailInput.extend({ fullName: emptyString, password: emptyString, rollNumber: emptyString });
const tokenInput = z.object({ token: emptyString, password: emptyString });
const passwordInput = z.object({ currentPassword: emptyString, newPassword: emptyString });
const tempInput = z.object({ tempPassword: emptyString });
const createUserInput = tempInput.extend({
  email: emptyString, fullName: emptyString, role: emptyString, rollNumber: emptyString, useTemporaryPassword: falseFlag,
});
const updateUserInput = z.object({
  fullName: z.string().nullish(), role: z.string().nullish(), status: z.string().nullish(), rollNumber: z.string().nullish(),
});
const seedUserInput = z.object({
  email: emptyString, fullName: emptyString, role: emptyString, password: emptyString, rollNumber: emptyString,
});
const seedArray = z.array(seedUserInput.nullish().transform((value) => value ?? seedUserInput.parse({})));

type FieldError = { field: string; message: string };
type Purpose = "email_verify" | "password_reset" | "invite";
type CreateUser = z.output<typeof createUserInput>;
type UpdateUser = z.output<typeof updateUserInput>;

const unauthenticated = (message = "Please log in") => new ApiError(401, "unauthenticated", message);
const badLogin = () => unauthenticated("Email or password is incorrect");
const rateLimited = () => new ApiError(429, "rate_limited", "Too many requests, try again later");
const invalidLink = () => invalid("token", "This link is invalid or has expired. Request a new one.");
const validation = (fields: FieldError[]) => new ApiError(422, "validation_failed", "Some fields are invalid", fields);
const optional = (value: string) => value.trim() || null;
const normEmail = (value: string) => value.trim().toLowerCase();
const byteLength = (value: string) => new TextEncoder().encode(value).length;
const validRole = (role: string) => Object.hasOwn(permissions, role);
const canManage = (c: Context, role: string) => c.actor.role === "admin" && validRole(role);
const timeString = (c: Context) => c.now().toISOString();
const plus = (date: Date, ms: number) => new Date(date.getTime() + ms);
const byEmail = (c: Context, email: string) => c.db.one("SELECT * FROM users WHERE email = ? AND deleted_at IS NULL", normEmail(email));
const byId = (c: Context, userId: string) => c.db.one("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", userId);
const activeSessionStatus = (row: Row) => !["disabled", "unverified"].includes(str(row, "status"));

function validEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  return at > 0 && byteLength(email.slice(at)) > 3 && email.slice(at).includes(".") &&
    !/[ ,;<>]/.test(email) && byteLength(email) <= 254;
}

function userView(row: Row, withPermissions = false) {
  const role = str(row, "role");
  return {
    id: str(row, "id"), email: str(row, "email"), fullName: str(row, "full_name"), role, status: str(row, "status"),
    rollNumber: row.roll_number == null ? undefined : str(row, "roll_number"),
    mustChangePassword: bool(row, "must_change_password"), emailVerified: str(row, "email_verified_at") !== "",
    lastLoginAt: row.last_login_at == null ? undefined : str(row, "last_login_at"),
    createdAt: str(row, "created_at"), deletedAt: row.deleted_at == null ? undefined : str(row, "deleted_at"),
    permissions: withPermissions && validRole(role) ? permissions[role] : undefined,
  };
}

function auditAs(c: Context, userId: string, role: string, action: string, entityType: string, entityId: string,
  after?: unknown, { request = true, onlyAfterChange = false } = {}): Statement {
  const actor = {
    ...c.actor, userId, role, guestAttemptId: "", ip: request ? c.actor.ip : "", requestId: request ? c.actor.requestId : "",
  };
  return auditStatement(actor, c.now(), action, entityType, entityId, undefined, after, onlyAfterChange);
}

function kickMail(c: Context): void {
  c.after(c.mail.processDue(5));
}

async function guardIdentity(c: Context, guard: Statement, ...rest: Statement[]): Promise<boolean> {
  // Keep the identity write and all dependent session/audit writes in one D1 batch.
  const marker = "qp_identity_guard_mismatch";
  try {
    await c.db.batch(guard, stmt("SELECT CASE WHEN changes() <> 1 THEN json_extract('{}', ?) END", marker), ...rest);
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes(marker)) return false;
    throw error;
  }
}

export async function authenticate(c: Context, token: string): Promise<Partial<Actor> | undefined> {
  if (!token) return undefined;
  const parsed = readToken(c.env, token, c.now());
  if (!parsed) return undefined;
  if (parsed.expired) throw new ApiError(401, "token_expired", "Access token expired");
  const { claims } = parsed;
  if (claims.role === "guest") return { role: "guest", guestAttemptId: claims.att ?? "", guestRoomId: claims.room ?? "" };
  const user = await c.db.one(`SELECT id, email, full_name, role, status, token_version, must_change_password
    FROM users WHERE id = ? AND deleted_at IS NULL`, claims.sub);
  if (!user || claims.tv < num(user, "token_version") || !activeSessionStatus(user)) return undefined;
  return {
    userId: str(user, "id"), role: str(user, "role"), email: str(user, "email"), name: str(user, "full_name"),
    mustChange: bool(user, "must_change_password"),
  };
}

export async function signGuest(c: Context, attemptId: string, roomId: string, expires: Date): Promise<string> {
  return issueToken(c.env, {
    sub: attemptId, role: "guest", tv: 0, iat: unixSeconds(c.now()), exp: unixSeconds(expires), jti: id(),
    room: roomId || undefined, att: attemptId || undefined,
  });
}

function session(c: Context, u: Row, ttl: number, family: string, now = c.now()) {
  const accessExp = plus(now, 6 * hour), refreshExp = plus(now, ttl);
  const access = issueToken(c.env, {
    sub: str(u, "id"), role: str(u, "role"), tv: num(u, "token_version"),
    iat: unixSeconds(now), exp: unixSeconds(accessExp), jti: id(),
  });
  const refresh = randomToken(32), refreshId = id();
  const agent = new TextDecoder().decode(new TextEncoder().encode(c.actor.userAgent).subarray(0, 200));
  const args: SqlValue[] = [refreshId, str(u, "id"), family, tokenHash(refresh), now.toISOString(), refreshExp.toISOString(), agent];
  return { access, accessExp, refresh, refreshExp, refreshId, args };
}

const insertSession = "INSERT INTO refresh_tokens(id, user_id, family_id, token_hash, issued_at, expires_at, user_agent)";

function sendSession(c: Context, value: ReturnType<typeof session>, user: Row) {
  c.setCookie("qp_at", value.access, "/api", value.accessExp);
  c.setCookie("qp_rt", value.refresh, "/api/v1/auth", value.refreshExp);
  return userView(user, true);
}

function clearSession(c: Context): void {
  c.clearCookie("qp_at", "/api");
  c.clearCookie("qp_rt", "/api/v1/auth");
}

async function login(c: Context) {
  const inData = parse(loginInput, await c.body() ?? {});
  const user = await byEmail(c, inData.email);
  if (!user || typeof user.password !== "string") {
    await c.db.batch(c.audit("auth.login_failed", "user", "", undefined, { email: normEmail(inData.email), reason: "unknown" }))
      .catch(() => undefined);
    throw badLogin();
  }
  const now = c.now(), storedStatus = str(user, "status"), userId = str(user, "id");
  let status = storedStatus;
  if (num(user, "failed_login_count") >= 6 && !await c.verifyTurnstile(inData.turnstileToken)) {
    throw new ApiError(403, "turnstile_required", "Please complete the verification check");
  }
  if (status === "locked") {
    const until = new Date(str(user, "locked_until"));
    if (now < until) {
      throw new ApiError(403, "account_locked",
        `Too many failed attempts. Try again after ${until.toISOString().slice(11, 16)} UTC or reset your password.`);
    }
    status = "active";
  }
  if (status === "disabled") {
    throw new ApiError(403, "account_disabled", "This account is disabled. Contact an administrator.");
  }
  const storedPassword = user.password;
  const ok = passwordsMatch(storedPassword, inData.password);
  if (status === "unverified") {
    if (ok) throw new ApiError(403, "email_unverified", "Please verify your email address first. You can resend the verification email.");
    throw badLogin();
  }
  if (!ok) {
    const at = now.toISOString(), lockedUntil = plus(now, 15 * minute).toISOString();
    const statements = [
      stmt(`UPDATE users SET failed_login_count = failed_login_count + 1, updated_at = ?,
        status = CASE WHEN failed_login_count >= 9 THEN 'locked' ELSE status END,
        locked_until = CASE WHEN failed_login_count >= 9 THEN ? ELSE locked_until END
        WHERE id = ? AND deleted_at IS NULL AND password = ? AND status = ?`, at, lockedUntil, userId, storedPassword, storedStatus),
    ];
    if (num(user, "failed_login_count") >= 9) statements.push(c.audit("auth.lockout", "user", userId));
    statements.push(c.audit("auth.login_failed", "user", userId));
    await c.db.batch(...statements);
    throw badLogin();
  }
  const role = str(user, "role");
  if (inData.role && inData.role !== role) {
    throw new ApiError(403, "login_role_mismatch", "Select the account type assigned to your account and try again.");
  }
  const at = now.toISOString();
  const s = session(c, user, (inData.rememberMe ? 30 : 7) * day, id());
  const changed = await guardIdentity(c, stmt(`UPDATE users SET failed_login_count = 0, locked_until = NULL,
    status = ?, last_login_at = ?, updated_at = ?
    WHERE id = ? AND deleted_at IS NULL AND password = ? AND status = ? AND token_version = ?`,
  status, at, at, userId, storedPassword, storedStatus, num(user, "token_version")),
  auditAs(c, userId, role, "auth.login", "user", userId),
  stmt(`${insertSession} VALUES (?, ?, ?, ?, ?, ?, ?)`, ...s.args));
  if (!changed) throw badLogin();
  return sendSession(c, s, { ...user, status });
}

async function refresh(c: Context) {
  try {
    const refreshToken = c.cookie("qp_rt");
    if (!refreshToken) throw unauthenticated();
    const token = await c.db.one("SELECT * FROM refresh_tokens WHERE token_hash = ?", tokenHash(refreshToken));
    if (!token) throw unauthenticated();
    const now = c.now(), at = now.toISOString(), family = str(token, "family_id"), userId = str(token, "user_id");
    if (str(token, "revoked_at")) {
      if (str(token, "replaced_by")) {
        await c.db.batch(
          stmt("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'reuse_detected' WHERE family_id = ? AND revoked_at IS NULL", at, family),
          auditAs(c, userId, "", "auth.refresh_reuse", "user", userId, { family }),
        );
      }
      throw unauthenticated(ended);
    }
    const expires = Date.parse(str(token, "expires_at")), issued = Date.parse(str(token, "issued_at"));
    if (!(now.getTime() < expires) || !Number.isFinite(issued) || expires <= issued) {
      throw unauthenticated("Session expired, please log in again");
    }
    const user = await byId(c, userId);
    if (!user || user.password == null || !activeSessionStatus(user)) throw unauthenticated();
    const s = session(c, user, expires - issued, family, now);
    const rotated = await guardIdentity(c,
      stmt("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'rotated', replaced_by = ? WHERE id = ? AND revoked_at IS NULL",
        at, s.refreshId, str(token, "id")),
      stmt(`${insertSession} VALUES (?, ?, ?, ?, ?, ?, ?)`, ...s.args),
    );
    if (!rotated) throw unauthenticated(ended);
    return sendSession(c, s, user);
  } catch (error) {
    clearSession(c);
    throw error;
  }
}

const revokeUser = (at: string, reason: string, userId: string) => stmt(
  "UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL", at, reason, userId,
);

async function logout(c: Context, all = false): Promise<void> {
  try {
    if (all) {
      const { userId } = c.actor, now = timeString(c);
      await c.db.batch(
        revokeUser(now, "logout_all", userId),
        stmt("UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?", now, userId),
        c.audit("auth.logout_all", "user", userId),
      );
    } else {
      const refreshToken = c.cookie("qp_rt");
      if (!refreshToken) return;
      const token = await c.db.one("SELECT family_id, user_id FROM refresh_tokens WHERE token_hash = ?", tokenHash(refreshToken));
      if (token) {
        await c.db.batch(
          stmt("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'logout' WHERE family_id = ? AND revoked_at IS NULL",
            timeString(c), str(token, "family_id")),
          c.audit("auth.logout", "user", str(token, "user_id")),
        );
      }
    }
  } finally {
    clearSession(c);
  }
}

async function changePassword(c: Context) {
  const input = parse(passwordInput, await c.body() ?? {});
  const userId = c.actor.userId, user = await byId(c, userId);
  if (!user) throw unauthenticated();
  const storedPassword = user.password;
  if (typeof storedPassword !== "string" || !passwordsMatch(storedPassword, input.currentPassword)) {
    throw invalid("currentPassword", "Current password is incorrect");
  }
  const issue = passwordPolicy(input.newPassword);
  if (issue) throw invalid("newPassword", issue);
  if (input.newPassword === input.currentPassword) {
    throw invalid("newPassword", "Choose a password different from the current one");
  }
  const now = timeString(c);
  const version = num(user, "token_version");
  const updated = { ...user, token_version: version + 1, status: "active", must_change_password: 0 };
  const s = session(c, updated, 7 * day, id());
  const changed = await guardIdentity(c,
    stmt(`UPDATE users SET password = ?, password_changed_at = ?, must_change_password = 0,
      status = 'active', token_version = token_version + 1, updated_at = ?, updated_by = ?
      WHERE id = ? AND deleted_at IS NULL AND token_version = ? AND password = ?`,
    input.newPassword, now, now, userId, userId, version, storedPassword),
    revokeUser(now, "password_change", userId),
    stmt(`${insertSession} VALUES (?, ?, ?, ?, ?, ?, ?)`, ...s.args),
    c.audit("auth.password_change", "user", userId),
  );
  if (!changed) throw unauthenticated(ended);
  return sendSession(c, s, updated);
}

function createToken(c: Context, userId: string, purpose: Purpose, token: string, ttl: number): Statement {
  const now = c.now();
  return stmt("INSERT INTO auth_tokens(id, user_id, purpose, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id(), userId, purpose, tokenHash(token), plus(now, ttl).toISOString(), now.toISOString());
}

async function consumeToken(c: Context, token: string, purpose: Purpose): Promise<Row> {
  const row = await c.db.one("SELECT * FROM auth_tokens WHERE token_hash = ? AND purpose = ?", tokenHash(token.trim()), purpose);
  if (!row || str(row, "used_at") || !(c.now().getTime() < Date.parse(str(row, "expires_at")))) throw invalidLink();
  return row;
}

async function register(c: Context) {
  const input = parse(registerInput, await c.body() ?? {});
  if (!(await c.settings()).selfRegistrationEnabled) {
    throw forbidden("Self-registration is switched off. Ask an administrator for an account.");
  }
  if (!await c.verifyTurnstile(input.turnstileToken)) throw invalid("turnstileToken", "Verification check failed, please try again");
  const fields: FieldError[] = [];
  const email = normEmail(input.email), name = input.fullName.trim(), issue = passwordPolicy(input.password);
  if (!validEmail(email)) fields.push({ field: "email", message: "Enter a valid email address" });
  if (!name || byteLength(input.fullName) > 120) {
    fields.push({ field: "fullName", message: "Name is required (up to 120 characters)" });
  }
  if (issue) fields.push({ field: "password", message: issue });
  if (fields.length) throw validation(fields);
  if (!await c.hit("register:ip", c.actor.ip, 20).catch(() => false)) throw rateLimited();
  if (await byEmail(c, email)) return genericRegister;
  const now = timeString(c), userId = id(), token = randomToken(32);
  try {
    await c.db.batch(
      stmt(`INSERT INTO users(id, email, full_name, password, role, status, roll_number, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'student', 'unverified', ?, ?, ?)`, userId, email, name, input.password, optional(input.rollNumber), now, now),
      createToken(c, userId, "email_verify", token, day),
      c.mail.enqueue(email, "verify_email", { name, token }),
      auditAs(c, userId, "student", "users.register", "user", userId, { email }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) return genericRegister;
    throw error;
  }
  kickMail(c);
  return genericRegister;
}

async function verifyEmail(c: Context) {
  const { token } = parse(tokenInput, await c.body() ?? {});
  const row = await consumeToken(c, token, "email_verify");
  const now = timeString(c), userId = str(row, "user_id");
  const changed = await guardIdentity(c,
    stmt("UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?", now, str(row, "id"), now),
    stmt(`UPDATE users SET email_verified_at = ?, status = CASE WHEN status = 'unverified' THEN 'active' ELSE status END,
      updated_at = ? WHERE id = ?`, now, now, userId),
    c.audit("users.email_verified", "user", userId),
  );
  if (!changed) throw invalidLink();
  return { message: "Your email address is verified. You can log in now." };
}

async function resendVerification(c: Context) {
  const input = parse(emailInput, await c.body() ?? {});
  const message = { message: "If the account exists and is not verified yet, a new verification email has been sent." };
  if (!await c.hit("resend:email", normEmail(input.email), 3).catch(() => false)) throw rateLimited();
  const user = await byEmail(c, input.email);
  if (!user || str(user, "status") !== "unverified") return message;
  const token = randomToken(32);
  await c.db.batch(
    createToken(c, str(user, "id"), "email_verify", token, day),
    c.mail.enqueue(str(user, "email"), "verify_email", { name: str(user, "full_name"), token }),
  );
  kickMail(c);
  return message;
}

async function forgotPassword(c: Context) {
  const input = parse(emailInput, await c.body() ?? {});
  const message = { message: "If the account exists, an email has been sent with a link to reset the password." };
  if (!await c.verifyTurnstile(input.turnstileToken)) throw invalid("turnstileToken", "Verification check failed, please try again");
  const okEmail = await c.hit("forgot:email", normEmail(input.email), 3);
  const okIp = await c.hit("forgot:ip", c.actor.ip, 10);
  if (!okEmail || !okIp) throw rateLimited();
  const user = await byEmail(c, input.email);
  if (!user || str(user, "status") === "disabled") return message;
  const token = randomToken(32), userId = str(user, "id");
  await c.db.batch(
    createToken(c, userId, "password_reset", token, 30 * minute),
    c.mail.enqueue(str(user, "email"), "password_reset", { name: str(user, "full_name"), token }),
    c.audit("auth.password_reset_requested", "user", userId),
  );
  kickMail(c);
  return message;
}

async function resetFromToken(c: Context, purpose: "password_reset" | "invite") {
  const input = parse(tokenInput, await c.body() ?? {});
  const issue = passwordPolicy(input.password);
  if (issue) throw invalid("password", issue);
  const token = await consumeToken(c, input.token, purpose);
  const userId = str(token, "user_id"), user = await byId(c, userId);
  if (!user || str(user, "status") === "disabled") throw invalidLink();
  const now = timeString(c);
  const changed = await guardIdentity(c,
    stmt(`UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?
      AND EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL AND status <> 'disabled')`, now, str(token, "id"), now, userId),
    stmt(`UPDATE users SET password = ?, password_changed_at = ?, must_change_password = 0,
      status = 'active', email_verified_at = COALESCE(email_verified_at, ?), failed_login_count = 0, locked_until = NULL,
      token_version = token_version + 1, updated_at = ? WHERE id = ?`, input.password, now, now, now, userId),
    revokeUser(now, "password_reset", userId),
    c.audit(purpose === "invite" ? "users.invite_accepted" : "auth.password_reset", "user", userId),
  );
  if (!changed) throw invalidLink();
  return { message: "Your password has been set. You can log in now." };
}

function queryInteger(value: string): number {
  const parsed = /^[+-]?\d+$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

async function listUsers(c: Context) {
  const deleted = /^(1|t|T|true|TRUE|True)$/.test(c.q("deleted"));
  if (deleted && c.actor.role !== "admin") throw forbidden("Only admins can see deleted users");
  const where = [deleted ? "deleted_at IS NOT NULL" : "deleted_at IS NULL"];
  const args: SqlValue[] = [];
  for (const key of ["role", "status"] as const) {
    const filter = c.q(key);
    if (filter) {
      where.push(`${key} = ?`);
      args.push(filter);
    }
  }
  const query = c.q("q").trim();
  if (query) {
    where.push("(email LIKE ? OR full_name LIKE ? OR roll_number LIKE ?)");
    const like = `%${query}%`;
    args.push(like, like, like);
  }
  const limit = clampLimit(queryInteger(c.q("limit"))), offset = queryInteger(c.q("cursor"));
  const rows = await c.db.query(`SELECT * FROM users WHERE ${where.join(" AND ")}
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, ...args, limit + 1, offset);
  return { items: rows.slice(0, limit).map((row) => userView(row)), nextCursor: rows.length > limit ? String(offset + limit) : undefined };
}

async function createUser(c: Context, input: CreateUser) {
  const email = normEmail(input.email), name = input.fullName.trim(), { role, tempPassword } = input;
  const fields: FieldError[] = [];
  if (!validEmail(email)) fields.push({ field: "email", message: "Enter a valid email address" });
  if (!name) fields.push({ field: "fullName", message: "Name is required" });
  if (!validRole(role)) fields.push({ field: "role", message: "Choose a role" });
  if (input.useTemporaryPassword || tempPassword) {
    const issue = passwordPolicy(tempPassword);
    if (issue) fields.push({ field: "tempPassword", message: issue });
  }
  if (fields.length) throw validation(fields);
  if (!canManage(c, role)) throw forbidden("You cannot create users with this role");
  const duplicateEmail = () => duplicate("A user with this email already exists");
  if (await byEmail(c, email)) throw duplicateEmail();

  const userId = id(), now = timeString(c), status = tempPassword ? "active" : "pending";
  const roll = optional(input.rollNumber), mustChange = Boolean(tempPassword);
  const statements = [stmt(`INSERT INTO users(id, email, full_name, password, role, status, roll_number,
    must_change_password, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  userId, email, name, tempPassword || null, role, status, roll, mustChange, now, c.actor.userId, now, c.actor.userId)];
  if (!tempPassword) {
    const token = randomToken(32);
    statements.push(createToken(c, userId, "invite", token, 3 * day), c.mail.enqueue(email, "invite", { name, token, role }));
  }
  statements.push(c.audit("users.create", "user", userId, undefined, { email, role }));
  try {
    await c.db.batch(...statements);
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicateEmail();
    throw error;
  }
  kickMail(c);
  return {
    id: userId, email, fullName: name, role, status, rollNumber: roll ?? undefined,
    mustChangePassword: mustChange, emailVerified: false, createdAt: now,
  };
}

async function importUsers(c: Context) {
  const schema = z.object({
    rows: z.array(createUserInput.nullish().transform((row) => row ?? createUserInput.parse({}))).nullish(),
  });
  const { rows } = parse(schema, await c.body() ?? {});
  if ((rows?.length ?? 0) > 500) throw invalid("rows", "At most 500 users per file");
  const result = { created: 0, errors: [] as { row: number; email: string; message: string }[] };
  for (const [index, row] of (rows ?? []).entries()) {
    try {
      await createUser(c, { ...row, tempPassword: "", useTemporaryPassword: false });
      result.created++;
    } catch (error) {
      const field = error instanceof ApiError && Array.isArray(error.details) ? (error.details as FieldError[])[0] : undefined;
      const message = field ? `${field.field}: ${field.message}` : error instanceof Error ? error.message : String(error);
      result.errors.push({ row: index + 2, email: row.email, message });
    }
  }
  return result;
}

async function managedUser(c: Context, userId: string, deleted = false): Promise<Row> {
  const row = await c.db.one(`SELECT * FROM users WHERE id = ? AND deleted_at IS ${deleted ? "NOT " : ""}NULL`, userId);
  if (!row) throw notFound("User");
  if (!canManage(c, str(row, "role"))) throw forbidden("You cannot manage this user");
  return row;
}

async function updateUser(c: Context, userId: string, input: UpdateUser) {
  const user = await managedUser(c, userId);
  const now = timeString(c), adminId = c.actor.userId;
  const sets = ["updated_at = ?", "updated_by = ?", "version = version + 1"];
  const args: SqlValue[] = [now, adminId];
  if (input.fullName?.trim()) {
    sets.push("full_name = ?");
    args.push(input.fullName.trim());
  }
  if (input.rollNumber != null) {
    sets.push("roll_number = ?");
    args.push(optional(input.rollNumber));
  }
  const nextRole = input.role;
  const roleChanged = nextRole != null && nextRole !== str(user, "role");
  if (roleChanged) {
    if (!canManage(c, nextRole)) throw forbidden("You cannot assign this role");
    if (userId === adminId) throw conflict("You cannot change your own role");
    sets.push("role = ?");
    args.push(nextRole);
  }
  let disable = false;
  if (input.status != null && input.status !== str(user, "status")) {
    switch (input.status) {
      case "disabled":
        if (userId === adminId) throw conflict("You cannot disable your own account");
        sets.push("status = 'disabled'");
        disable = true;
        break;
      case "active":
        sets.push("status = 'active'", "failed_login_count = 0", "locked_until = NULL");
        break;
      default:
        throw invalid("status", "Status can be set to active or disabled");
    }
  }
  if (disable || roleChanged) sets.push("token_version = token_version + 1");
  const after = { fullName: input.fullName ?? null, role: input.role ?? null, status: input.status ?? null, rollNumber: input.rollNumber ?? null };
  await c.db.batch(
    stmt(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, ...args, userId),
    ...(disable ? [revokeUser(now, "disabled", userId)] : []),
    c.audit("users.update", "user", userId, userView(user), after),
  );
  const updated = await byId(c, userId);
  if (!updated) throw notFound("User");
  return userView(updated);
}

async function deleteUser(c: Context, userId: string): Promise<void> {
  if (userId === c.actor.userId) throw conflict("You cannot delete your own account");
  const before = await managedUser(c, userId), now = timeString(c);
  await c.db.batch(
    stmt(`UPDATE users SET deleted_at = ?, deleted_by = ?, status = 'disabled', token_version = token_version + 1, version = version + 1
      WHERE id = ?`, now, c.actor.userId, userId),
    revokeUser(now, "deleted", userId),
    c.audit("users.delete", "user", userId, userView(before)),
  );
}

async function restoreUser(c: Context, userId: string): Promise<void> {
  const user = await managedUser(c, userId, true);
  const email = str(user, "email"), message = "Another active user now uses this email address";
  if (await byEmail(c, email)) throw conflict(message);
  try {
    await c.db.batch(
      stmt(`UPDATE users SET deleted_at = NULL, deleted_by = NULL, updated_at = ?, updated_by = ?, version = version + 1
        WHERE id = ?`, timeString(c), c.actor.userId, userId),
      c.audit("users.restore", "user", userId),
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(message);
    throw error;
  }
}

async function sendReset(c: Context, userId: string) {
  const user = await managedUser(c, userId), token = randomToken(32);
  const invite = str(user, "status") === "pending", email = str(user, "email");
  const purpose = invite ? "invite" : "password_reset";
  await c.db.batch(
    createToken(c, userId, purpose, token, invite ? 3 * day : 30 * minute),
    c.mail.enqueue(email, purpose, { name: str(user, "full_name"), token, role: str(user, "role") }),
    c.audit("users.send_reset", "user", userId),
  );
  kickMail(c);
  return { message: `An email with a link has been sent to ${email}.` };
}

async function setTempPassword(c: Context, userId: string, password: string) {
  await managedUser(c, userId);
  const tempPassword = password || `Tmp${randomToken(6)}`, issue = passwordPolicy(tempPassword);
  if (issue) throw invalid("tempPassword", issue);
  const now = timeString(c);
  await c.db.batch(
    stmt(`UPDATE users SET password = ?, must_change_password = 1, status = 'pending',
      failed_login_count = 0, locked_until = NULL, token_version = token_version + 1, updated_at = ?, updated_by = ? WHERE id = ?`,
    tempPassword, now, c.actor.userId, userId),
    revokeUser(now, "temp_password", userId),
    c.audit("users.temp_password", "user", userId),
  );
  return { tempPassword };
}

const existingAdmin = (c: Context) => c.db.one("SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1");

export async function bootstrapAdmin(c: Context): Promise<string> {
  const email = normEmail(c.env.ADMIN_EMAIL ?? ""), password = c.env.ADMIN_DEFAULT_PASSWORD;
  if (!email || !password) throw invalid("config", "ADMIN_EMAIL and ADMIN_DEFAULT_PASSWORD must be set (in .dev.vars or the environment)");
  const existing = await existingAdmin(c);
  if (existing) {
    await ensureBuiltInTemplates(c, str(existing, "id"));
    return "An admin already exists; nothing changed.";
  }
  const userId = id(), now = timeString(c);
  const inserted = await guardIdentity(c,
    stmt(`INSERT INTO users(id, email, full_name, password, role, status, must_change_password,
      email_verified_at, created_at, updated_at)
      SELECT ?, ?, 'Administrator', ?, 'admin', 'pending', 1, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND deleted_at IS NULL)`,
    userId, email, password, now, now, now),
    auditAs(c, userId, "admin", "users.bootstrap_admin", "user", userId, { email }, { request: false }),
  );
  if (!inserted) {
    const admin = await existingAdmin(c);
    if (admin) await ensureBuiltInTemplates(c, str(admin, "id"));
    return "An admin already exists; nothing changed.";
  }
  await ensureBuiltInTemplates(c, userId);
  return `Admin ${email} created. The password must be changed at first login.`;
}

const bootstrapAdminList = z.array(z.object({
  email: z.email(),
  password: z.string().min(1),
  fullName: z.string().trim().min(1).default("Administrator"),
  mustChangePassword: z.boolean().default(true),
})).min(1);

/** Creates each admin in BOOTSTRAP_ADMINS whose email has no active account. Existing users are never changed. */
export async function bootstrapAdmins(c: Context, raw: string): Promise<string[]> {
  let admins: z.output<typeof bootstrapAdminList>;
  try {
    admins = bootstrapAdminList.parse(JSON.parse(raw));
  } catch {
    throw new Error("BOOTSTRAP_ADMINS must be a JSON list of {email, password, fullName?, mustChangePassword?}");
  }
  const messages: string[] = [];
  for (const admin of admins) {
    const email = normEmail(admin.email);
    if (await byEmail(c, email)) {
      messages.push(`${email}: exists`);
      continue;
    }
    const userId = id(), now = timeString(c);
    const mustChange = admin.mustChangePassword ? 1 : 0;
    const inserted = await guardIdentity(c,
      stmt(`INSERT INTO users(id, email, full_name, password, role, status, must_change_password,
        email_verified_at, created_at, updated_at)
        SELECT ?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ? AND deleted_at IS NULL)`,
      userId, email, admin.fullName, admin.password, mustChange ? "pending" : "active", mustChange, now, now, now, email),
      auditAs(c, userId, "admin", "users.bootstrap_admin", "user", userId, { email }, { request: false }),
    );
    messages.push(`${email}: ${inserted ? "created" : "exists"}`);
  }
  const first = await existingAdmin(c);
  if (first) await ensureBuiltInTemplates(c, str(first, "id"));
  return messages;
}

const bootstrapUserSchema = z.strictObject({
  role: z.enum(["admin", "teacher", "student"]),
  email: z.email(),
  password: z.string(),
  fullName: z.string().trim().min(1).max(120),
});
const bootstrapUsersList = z.array(z.unknown());

export async function bootstrapConfiguredUsers(c: Context): Promise<void> {
  const raw = c.env.BOOTSTRAP_USERS;
  if (raw === undefined) {
    if (c.env.BOOTSTRAP_ADMIN === "true") await bootstrapAdmin(c);
    if (c.env.BOOTSTRAP_ADMINS?.trim()) {
      for (const message of await bootstrapAdmins(c, c.env.BOOTSTRAP_ADMINS)) {
        if (message.endsWith("created")) console.log("Bootstrap admin", message);
      }
    }
    return;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.warn("BOOTSTRAP_USERS ignored: expected a JSON array");
    return;
  }
  const list = bootstrapUsersList.safeParse(data);
  if (!list.success) {
    console.warn("BOOTSTRAP_USERS ignored: expected a JSON array");
    return;
  }

  const emails = new Set<string>();
  const statements: Statement[] = [];
  const userIds: string[] = [];
  for (const [index, entry] of list.data.entries()) {
    const label = `BOOTSTRAP_USERS entry ${index + 1} skipped`;
    const parsed = bootstrapUserSchema.safeParse(entry);
    if (!parsed.success) {
      console.warn(`${label}: expected role (admin, teacher, or student), email, fullName, and password`);
      continue;
    }
    const { role, fullName, password } = parsed.data;
    const email = normEmail(parsed.data.email);
    if (!password.trim()) {
      console.warn(`${label}: temporary password cannot be blank`);
      continue;
    }
    if (emails.has(email)) {
      console.warn(`${label}: duplicate email`);
      continue;
    }
    emails.add(email);
    const userId = id(), now = timeString(c), accountRole = role === "teacher" ? "setter" : role;
    userIds.push(userId);
    statements.push(
      stmt(`INSERT INTO users(id, email, full_name, password, role, status, must_change_password,
        email_verified_at, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ?)`,
      userId, email, fullName, password, accountRole, now, now, now, email),
      auditAs(c, userId, accountRole, "users.bootstrap_user", "user", userId, { email },
        { request: false, onlyAfterChange: true }),
    );
  }
  // One D1 request for the entire list; each audit statement checks the preceding insert.
  if (statements.length) await c.db.batch(...statements);
  const admin = await existingAdmin(c);
  if (admin) await ensureBuiltInTemplates(c, str(admin, "id"));
  if (userIds.length) {
    const result = await c.db.one("SELECT count(*) AS n FROM users WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(userIds));
    const created = num(result, "n");
    if (created) console.log(`Bootstrapped ${created} configured account(s)`);
  }
}

export async function seedUsers(c: Context, data: unknown): Promise<string[]> {
  if (c.env.APP_ENV === "production") throw forbidden("Seeding is not allowed in production");
  const entries = Array.isArray(data) ? parse(seedArray, data) :
    parse(z.object({ users: seedArray.nullish() }), data ?? {}).users ?? [];
  const messages: string[] = [];
  for (const user of entries) {
    const email = normEmail(user.email), role = user.role === "manager" ? "setter" : user.role;
    if (await byEmail(c, email)) {
      messages.push(`${email}: exists`);
      continue;
    }
    if (!validRole(role)) {
      messages.push(`${email}: invalid role ${role}`);
      continue;
    }
    const mustChange = role === "admin" && !user.password;
    const password = mustChange ? c.env.ADMIN_DEFAULT_PASSWORD : user.password;
    if (!password) {
      messages.push(`${email}: no password in seed file`);
      continue;
    }
    const now = timeString(c);
    await c.db.exec(`INSERT INTO users(id, email, full_name, password, role, status, roll_number,
      must_change_password, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id(), email, user.fullName || email.split("@")[0] || "", password, role,
    mustChange ? "pending" : "active", optional(user.rollNumber), mustChange, now, now, now);
    messages.push(`${email}: created (${role})`);
  }
  const admin = await existingAdmin(c);
  if (admin) await ensureBuiltInTemplates(c, str(admin, "id"));
  return messages;
}

export function registerIdentity(router: Router): void {
  router.route("POST", "/api/v1/auth/login", "public", login);
  router.route("POST", "/api/v1/auth/refresh", "public", refresh);
  router.route("POST", "/api/v1/auth/logout", "public", (c) => logout(c));
  router.route("POST", "/api/v1/auth/logout-all", "must-change", (c) => logout(c, true));
  router.route("POST", "/api/v1/auth/change-password", "must-change", changePassword);
  router.route("POST", "/api/v1/auth/register", "public", register);
  router.route("POST", "/api/v1/auth/verify-email", "public", verifyEmail);
  router.route("POST", "/api/v1/auth/resend-verification", "public", resendVerification);
  router.route("POST", "/api/v1/auth/forgot-password", "public", forgotPassword);
  router.route("POST", "/api/v1/auth/reset-password", "public", (c) => resetFromToken(c, "password_reset"));
  router.route("POST", "/api/v1/auth/accept-invite", "public", (c) => resetFromToken(c, "invite"));
  router.route("GET", "/api/v1/me", "must-change", async (c) => {
    const user = await byId(c, c.actor.userId);
    if (!user) throw unauthenticated();
    return userView(user, true);
  });
  router.route("GET", "/api/v1/users", "admin", listUsers);
  router.route("POST", "/api/v1/users", "admin", async (c) => createUser(c, parse(createUserInput, await c.body() ?? {})));
  router.route("POST", "/api/v1/users/import", "admin", importUsers);
  router.route("PATCH", "/api/v1/users/:id", "admin", async (c) => updateUser(c, c.param("id"), parse(updateUserInput, await c.body() ?? {})));
  router.route("DELETE", "/api/v1/users/:id", "admin", (c) => deleteUser(c, c.param("id")));
  router.route("POST", "/api/v1/users/:id/restore", "admin", (c) => restoreUser(c, c.param("id")));
  router.route("POST", "/api/v1/users/:id/send-reset", "admin", (c) => sendReset(c, c.param("id")));
  router.route("POST", "/api/v1/users/:id/temp-password", "admin", async (c) =>
    setTempPassword(c, c.param("id"), parse(tempInput, await c.body() ?? {}).tempPassword));
}
