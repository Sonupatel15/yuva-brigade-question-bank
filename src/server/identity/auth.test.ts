import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { createRuntime } from "../app.ts";
import { getConfig } from "../config.ts";
import type { Env } from "../core.ts";
import { createMail, type Sender } from "../mail.ts";
import { openSQLite } from "../sqlite.ts";
import { bootstrapAdmin, bootstrapAdmins, bootstrapConfiguredUsers, generateKey, seedUsers } from "./index.ts";
import { issueToken, passwordPolicy, readToken } from "./crypto.ts";

test("production requires SMTP", () => {
  const production = { APP_ENV: "production", PUBLIC_ORIGIN: "https://qp.example.com", JWT_PRIVATE_KEY_CURRENT: generateKey(),
    MAIL_MODE: "smtp", SMTP_HOST: "smtp.example.test", SMTP_PORT: "465" };
  assert.equal(getConfig(production).MAIL_MODE, "smtp");
  assert.throws(() => getConfig({ ...production, MAIL_MODE: "log" }), /Production requires SMTP/);
  assert.throws(() => getConfig({ ...production, SMTP_HOST: undefined }), /requires SMTP_HOST and SMTP_PORT=465/);
});

test("dev previews require a signing key, HTTPS, and log-only mail", () => {
  const dev = { APP_ENV: "dev", PUBLIC_ORIGIN: "https://branch-preview.workers.dev" };
  assert.throws(() => getConfig(dev), /JWT_PRIVATE_KEY_CURRENT is required/);
  const withKey = { ...dev, JWT_PRIVATE_KEY_CURRENT: generateKey() };
  assert.equal(getConfig(withKey).COOKIE_SECURE, "true");
  assert.throws(() => getConfig({ ...withKey, PUBLIC_ORIGIN: "http://localhost:8788" }), /requires HTTPS and secure cookies/);
  assert.throws(() => getConfig({ ...withKey, MAIL_MODE: "smtp" }), /require log-only mail/);
});
test("password policy counts Unicode characters and rejects common passwords", () => {
  assert.equal(passwordPolicy("𐐷𐐷𐐷𐐷𐐷"), "Password must be 6 to 14 characters");
  assert.equal(passwordPolicy("𐐷𐐷𐐷𐐷𐐷𐐷"), "");
  assert.equal(passwordPolicy("ADMIN@123"), "This password is too common; choose another one");
});

test("the fresh-install baseline rejects an initialized database without changing its schema version", async (t) => {
  const sql = openSQLite(":memory:");
  t.after(() => sql.close());
  await sql.db.exec("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)");
  await sql.db.exec("INSERT INTO app_meta VALUES ('schema_version', '8', '2026-11-28T15:00:00.000Z')");

  assert.throws(() => sql.migrate(), /Failed to apply 0001_initial_schema_v9/);
  assert.equal((await sql.db.one("SELECT value FROM app_meta WHERE key = 'schema_version'"))?.value, "8");
});

test("Ed25519 signs over Go-compatible claims; current and previous seed rotation, expiry and tampering work", async () => {
  // RFC 8032 test vector 1 allows independent verification of seed-to-public-key conversion.
  const seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
  const publicKey = Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex");
  const previous = `old:${Buffer.from(seed, "hex").toString("base64url")}`;
  const old = { JWT_PRIVATE_KEY_CURRENT: previous };
  const claims = { sub: "attempt", role: "guest", tv: 0, iat: 100, exp: 200, jti: "jti", room: "room", att: "attempt" };
  const token = issueToken(old, claims);
  const [header, payload, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "EdDSA", kid: "old", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url").toString()), { ...claims, iss: "qp-api", aud: "qp-web" });
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(publicKey), "Ed25519", false, ["verify"]);
  assert.ok(await crypto.subtle.verify("Ed25519", key,
    Uint8Array.from(Buffer.from(signature, "base64url")), new TextEncoder().encode(`${header}.${payload}`)));
  const current = { JWT_PRIVATE_KEY_CURRENT: generateKey(), JWT_PRIVATE_KEY_PREVIOUS: previous };
  assert.equal(readToken(current, token, new Date(199_000))?.claims.att, "attempt");
  assert.equal(readToken(current, token, new Date(200_000))?.expired, true);
  assert.equal(readToken(current, `${token}X`, new Date(199_000)), undefined);
  assert.equal(readToken({ ...current, JWT_PRIVATE_KEY_PREVIOUS: "" }, token, new Date(199_000)), undefined);
});

async function fixture(t: { after(fn: () => void): void }, env: Env = {}) {
  const sql = openSQLite(":memory:");
  t.after(() => sql.close());
  sql.migrate();
  let time = Date.parse("2026-11-28T15:00:00.000Z");
  const runtime = createRuntime({
    db: sql.db, files: { async get() { return undefined; }, async put() {} },
    async mailTransport() { throw new Error("SMTP must not be used by identity tests"); },
    env: { APP_ENV: "test", ADMIN_EMAIL: "admin@example.test", ADMIN_DEFAULT_PASSWORD: "Start#2026", ...env },
    now: () => new Date(time),
  });
  await runtime.startup();
  function client() {
    const jar = new Map<string, string>();
    async function request(method: string, path: string, data?: unknown) {
      const jobs: Promise<unknown>[] = [], headers = new Headers({ "X-Requested-With": "qp-web" });
      if (jar.size) headers.set("Cookie", [...jar].map(([key, value]) => `${key}=${value}`).join("; "));
      if (data != null) headers.set("Content-Type", "application/json");
      const response = await runtime.fetch(new Request(`http://localhost:8787/api/v1${path}`, {
        method, headers, body: data == null ? undefined : JSON.stringify(data),
      }), { ip: "127.0.0.1", after: (job) => { jobs.push(job); } });
      await Promise.all(jobs);
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const equals = pair.indexOf("=");
        const key = pair.slice(0, equals), value = pair.slice(equals + 1);
        if (value) jar.set(key, value);
        else jar.delete(key);
      }
      return response;
    }
    return { jar, request };
  }
  async function mailToken(email: string, template: string) {
    const row = await sql.db.one(`SELECT payload_json FROM mail_outbox WHERE to_email = ? AND template = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, email, template);
    assert.ok(row);
    return (JSON.parse(String(row.payload_json)) as { token: string }).token;
  }
  return { runtime, db: sql.db, client, mailToken, advance: (ms: number) => { time += ms; } };
}

async function expectStatus(response: Response, status: number, errorCode?: string) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  const result = text ? JSON.parse(text) : undefined;
  if (errorCode) assert.equal(result.error.code, errorCode);
  return result;
}

test("registration, resend/verification, refresh reuse, reset, lockout and logout follow the current HTTP wire", async (t) => {
  const { db, client, mailToken, advance } = await fixture(t);
  const c = client();
  const email = "student@example.test", password = "plain$Kaveri#7", credentials = { email, password, rememberMe: true };
  const registration = { ...credentials, email: ` ${email.toUpperCase()} `, fullName: " Ravi ", rollNumber: " 45 " };
  const generic = await expectStatus(await c.request("POST", "/auth/register", registration), 200);
  assert.equal((await db.one("SELECT password FROM users WHERE email = ?", email))?.password, password);
  assert.deepEqual(await expectStatus(await c.request("POST", "/auth/register", registration), 200), generic);
  await expectStatus(await c.request("POST", "/auth/login", credentials), 403, "email_unverified");
  await expectStatus(await c.request("POST", "/auth/resend-verification", { email }), 200);
  const token = await mailToken(email, "verify_email");
  const verify = await Promise.all([c, client()].map((browser) =>
    browser.request("POST", "/auth/verify-email", { token })));
  assert.deepEqual(verify.map((r) => r.status).sort(), [200, 422]);
  await expectStatus(await c.request("POST", "/auth/login", { ...credentials, role: "admin" }), 403, "login_role_mismatch");
  assert.equal(c.jar.size, 0);
  const login = await c.request("POST", "/auth/login", { ...credentials, role: "student" });
  assert.match(login.headers.getSetCookie().find((cookie) => cookie.startsWith("qp_rt=")) ?? "",
    /Path=\/api\/v1\/auth;.*Max-Age=2592000; HttpOnly; SameSite=Strict/);
  const user = await expectStatus(login, 200);
  assert.equal(user.fullName, "Ravi");
  assert.equal(user.rollNumber, "45");
  assert.equal(user.emailVerified, true);
  assert.deepEqual(user.permissions, ["tests.take"]);
  assert.equal((await expectStatus(await c.request("GET", "/me"), 200)).id, user.id);
  const stolen = client(), previous = c.jar.get("qp_rt");
  assert.ok(previous);
  stolen.jar.set("qp_rt", previous);
  await expectStatus(await c.request("POST", "/auth/refresh"), 200);
  assert.notEqual(c.jar.get("qp_rt"), previous);
  await expectStatus(await stolen.request("POST", "/auth/refresh"), 401, "unauthenticated");
  await expectStatus(await c.request("POST", "/auth/refresh"), 401, "unauthenticated");
  assert.equal(c.jar.size, 0);
  const missing = await expectStatus(await c.request("POST", "/auth/forgot-password", { email: "missing@example.test" }), 200);
  assert.deepEqual(await expectStatus(await c.request("POST", "/auth/forgot-password", { email }), 200), missing);
  const reset = await mailToken(email, "password_reset");
  await expectStatus(await c.request("POST", "/auth/reset-password", { token: reset, password: "Yamuna#99" }), 200);
  assert.equal((await db.one("SELECT password FROM users WHERE email = ?", email))?.password, "Yamuna#99");
  await expectStatus(await c.request("POST", "/auth/reset-password", { token: reset, password: "Yamuna#99" }), 422, "validation_failed");
  for (let i = 0; i < 10; i++) await expectStatus(await c.request("POST", "/auth/login", credentials), 401, "unauthenticated");
  const updated = { email, password: "Yamuna#99" };
  await expectStatus(await c.request("POST", "/auth/login", updated), 403, "account_locked");
  advance(16 * 60_000);
  await expectStatus(await c.request("POST", "/auth/login", updated), 200);
  await expectStatus(await c.request("POST", "/auth/logout"), 204);
  assert.equal(c.jar.size, 0);
  await expectStatus(await c.request("GET", "/me"), 401, "unauthenticated");
});

test("BOOTSTRAP_ADMINS creates admins once, honours mustChangePassword and never overwrites existing users", async (t) => {
  const { runtime, client } = await fixture(t);
  const list = JSON.stringify([
    { email: "Owner@Example.test", password: "Owner#2026", fullName: "Owner", mustChangePassword: false },
    { email: "second@example.test", password: "Second#2026" },
  ]);
  assert.deepEqual(await bootstrapAdmins(runtime.system, list), ["owner@example.test: created", "second@example.test: created"]);
  const changed = JSON.stringify([{ email: "owner@example.test", password: "Other#2026", mustChangePassword: false }]);
  assert.deepEqual(await bootstrapAdmins(runtime.system, changed), ["owner@example.test: exists"]);
  const owner = await expectStatus(await client().request("POST", "/auth/login", { email: "owner@example.test", password: "Owner#2026" }), 200);
  assert.equal(owner.mustChangePassword, false);
  assert.equal(owner.role, "admin");
  const second = await expectStatus(await client().request("POST", "/auth/login", { email: "second@example.test", password: "Second#2026" }), 200);
  assert.equal(second.mustChangePassword, true);
  await assert.rejects(bootstrapAdmins(runtime.system, "[{\"email\":\"x\"}]"), /BOOTSTRAP_ADMINS must be a JSON list/);
});

test("configured bootstrap accepts common and repeated temporary passwords and never overwrites accounts", async (t) => {
  const rows = [
    { role: "admin", email: "release-owner@example.test", fullName: "Release owner", password: "ADMIN@123" },
    { role: "teacher", email: "release-teacher@example.test", fullName: "Release teacher", password: "ADMIN@123" },
    { role: "student", email: "release-student@example.test", fullName: "Release student", password: "2468" },
  ];
  const { runtime, db, client } = await fixture(t, {
    BOOTSTRAP_USERS: JSON.stringify(rows), BOOTSTRAP_ADMIN: "true",
  });
  await Promise.all([bootstrapConfiguredUsers(runtime.system), bootstrapConfiguredUsers(runtime.system)]);
  assert.equal((await db.one("SELECT count(*) AS n FROM users"))?.n, 3);
  assert.equal((await db.one("SELECT count(*) AS n FROM audit_logs WHERE action = 'users.bootstrap_user'"))?.n, 3);
  assert.equal((await db.one("SELECT name FROM templates WHERE is_default = 1"))?.name, "Default");
  assert.deepEqual(await db.query("SELECT name FROM templates ORDER BY name").then((rows) => rows.map(({ name }) => name)),
    ["Default", "Yuva Brigade"]);
  await bootstrapConfiguredUsers({ ...runtime.system, env: { ...runtime.env, BOOTSTRAP_USERS: JSON.stringify([
    { ...rows[1], role: "admin", password: "Changed#77" },
  ]) } });
  for (const { email, role, password, fullName } of rows) {
    const login = await expectStatus(await client().request("POST", "/auth/login", { email, password }), 200);
    assert.equal(login.role, role === "teacher" ? "setter" : role);
    assert.equal(login.fullName, fullName);
    assert.equal(login.mustChangePassword, true);
    assert.equal("password" in login, false);
  }
});

test("bootstrap handles an empty list and adds all missing accounts from a large updated list", async (t) => {
  const { runtime, db } = await fixture(t);
  const rows = Array.from({ length: 55 }, (_, i) => ({
    role: "student", email: `s${i}@t.test`, fullName: "Student", password: "2468",
  }));
  const provision = (entries: typeof rows) => bootstrapConfiguredUsers({
    ...runtime.system, env: { ...runtime.env, BOOTSTRAP_USERS: JSON.stringify(entries) },
  });
  await provision([]);
  assert.equal((await db.one("SELECT count(*) AS n FROM users"))?.n, 0);

  await provision(rows.slice(0, 2));
  const existing = await db.one("SELECT id, full_name, password FROM users WHERE email = ?", rows[0].email);
  const updated = [
    { ...rows[0], email: rows[0].email.toUpperCase(), fullName: "Changed", password: "4321" },
    ...rows.slice(2),
  ];
  assert.ok(Buffer.byteLength(JSON.stringify(updated)) < 5000);
  const batch = t.mock.method(db, "batch");
  const guarded = t.mock.method(db, "guarded");
  await provision(updated);
  assert.ok(batch.mock.callCount() + guarded.mock.callCount() < 50, "must stay within D1's free-plan request limit");
  await provision(updated);

  assert.deepEqual(await db.query("SELECT email FROM users ORDER BY email"),
    rows.map(({ email }) => email).sort().map((email) => ({ email })));
  assert.deepEqual(await db.one("SELECT id, full_name, password FROM users WHERE email = ?", rows[0].email), existing);
  assert.equal((await db.one("SELECT count(*) AS n FROM audit_logs WHERE action = 'users.bootstrap_user'"))?.n, rows.length);
});

test("bootstrap skips invalid rows without preventing valid accounts or student self-registration", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { runtime, db, client } = await fixture(t, { BOOTSTRAP_USERS: JSON.stringify([
    { role: "admin", email: "blank@example.test", fullName: "Blank", password: "" },
    { role: "admin", email: "first@example.test", fullName: "First", password: "2468" },
    { role: "teacher", email: "FIRST@example.test", fullName: "Duplicate", password: "2468" },
    { role: "teacher", email: "invalid", fullName: "Invalid", password: "2468" },
    { role: "student", email: "last@example.test", fullName: "Last", password: "2468" },
  ]) });
  await bootstrapConfiguredUsers(runtime.system);
  assert.deepEqual(await db.query("SELECT email, role FROM users ORDER BY email"), [
    { email: "first@example.test", role: "admin" }, { email: "last@example.test", role: "student" },
  ]);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args[0]), [
    "BOOTSTRAP_USERS entry 1 skipped: temporary password cannot be blank",
    "BOOTSTRAP_USERS entry 3 skipped: duplicate email",
    "BOOTSTRAP_USERS entry 4 skipped: expected role (admin, teacher, or student), email, fullName, and password",
  ]);
  assert.equal((await expectStatus(await client().request("GET", "/config"), 200)).selfRegistrationEnabled, true);
});

test("malformed bootstrap secrets are reported without failing startup", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { runtime, db } = await fixture(t);
  for (const BOOTSTRAP_USERS of ["{", "{}"]) {
    await bootstrapConfiguredUsers({ ...runtime.system, env: { ...runtime.env, BOOTSTRAP_USERS } });
  }
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args[0]), [
    "BOOTSTRAP_USERS ignored: expected a JSON array",
    "BOOTSTRAP_USERS ignored: expected a JSON array",
  ]);
  assert.equal((await db.one("SELECT count(*) AS n FROM users"))?.n, 0);
});

test("production SMTP requires configured sender values and passes them to the transport", async (t) => {
  const { db, runtime } = await fixture(t);
  const sender = { email: "smtp-sender@example.test", appPassword: "test-transport-credential", displayName: "Configured sender" };
  const env = { APP_ENV: "production", MAIL_MODE: "smtp" };
  assert.throws(() => createMail(db, env, runtime.system.now, async () => {}), /requires one or more MAIL_SENDERS/);
  assert.throws(() => createMail(db, { ...env, MAIL_SENDERS: JSON.stringify([{ ...sender, displayName: undefined }]) },
    runtime.system.now, async () => {}), /displayName \(required in production\)/);
  const delivered: Sender[] = [];
  const mail = createMail(db, { ...env, MAIL_SENDERS: JSON.stringify([sender]) },
    runtime.system.now, async (configured) => { delivered.push(configured); });
  await mail.syncSenders();
  await mail.sendTest("recipient@example.test");
  assert.deepEqual(delivered, [sender]);
});

test("admin bootstrap and account changes preserve permissions, invitation, statuses, and revocation", async (t) => {
  const { runtime, db, client, mailToken } = await fixture(t);
  assert.match(await bootstrapAdmin(runtime.system), /must be changed at first login/);
  assert.match(await bootstrapAdmin(runtime.system), /already exists/);
  assert.equal(await db.one("SELECT name FROM templates WHERE is_default = 1").then((row) => row?.name), "Default");
  const admin = client();
  const adminCredentials = { email: "admin@example.test", password: "Start#2026" };
  const loggedIn = await expectStatus(await admin.request("POST", "/auth/login", adminCredentials), 200);
  assert.equal(loggedIn.mustChangePassword, true);
  await expectStatus(await admin.request("GET", "/me"), 200);
  await expectStatus(await admin.request("GET", "/users"), 403, "password_change_required");
  await expectStatus(await admin.request("POST", "/auth/change-password", {
    currentPassword: adminCredentials.password, newPassword: "Narmada#7",
  }), 200);
  const email = "invited@example.test";
  const created = await expectStatus(await admin.request("POST", "/users", { email, fullName: "Invited", role: "setter" }), 200);
  assert.equal(created.status, "pending");
  assert.equal("permissions" in created, false);
  assert.equal((await db.one("SELECT password FROM users WHERE id = ?", created.id))?.password, null);
  await expectStatus(await client().request("POST", "/auth/login", { email, password: "" }), 401, "unauthenticated");
  const imported = await expectStatus(await admin.request("POST", "/users/import", { rows: [
    { email: "second@example.test", fullName: "Second", role: "student", tempPassword: "Skipped#1" },
    { email, fullName: "Repeated", role: "setter" }, { email: "bad", fullName: "", role: "student" },
  ] }), 200);
  assert.equal(imported.created, 1);
  assert.deepEqual(imported.errors, [
    { row: 3, email, message: "A user with this email already exists" },
    { row: 4, email: "bad", message: "email: Enter a valid email address" },
  ]);
  assert.equal((await expectStatus(await admin.request("GET", "/users?status=pending&limit=1"), 200)).nextCursor, "1");
  const path = `/users/${created.id}`;
  await expectStatus(await admin.request("POST", `${path}/send-reset`), 200);
  const token = await mailToken(email, "invite"), setter = client();
  await expectStatus(await setter.request("POST", "/auth/accept-invite", { token, password: "Accept#1" }), 200);
  await expectStatus(await setter.request("POST", "/auth/login", { email, password: "Accept#1" }), 200);
  await expectStatus(await setter.request("GET", "/users"), 403, "forbidden");
  await expectStatus(await admin.request("PATCH", path, { status: "disabled", role: "student" }), 200);
  await expectStatus(await setter.request("POST", "/auth/refresh"), 401, "unauthenticated");
  const temp = await expectStatus(await admin.request("POST", `${path}/temp-password`, {}), 200);
  assert.match(temp.tempPassword, /^Tmp/);
  const pending = await expectStatus(await setter.request("POST", "/auth/login", { email, password: temp.tempPassword }), 200);
  assert.equal(pending.mustChangePassword, true);
  assert.equal(pending.status, "pending");
  await expectStatus(await setter.request("POST", "/auth/logout-all"), 204);
  await expectStatus(await admin.request("DELETE", path), 204);
  assert.equal((await expectStatus(await admin.request("GET", "/users?deleted=true"), 200)).items[0].id, created.id);
  await expectStatus(await admin.request("POST", `${path}/restore`), 204);
  const restored = await expectStatus(await admin.request("GET", "/users?status=disabled"), 200);
  assert.equal(restored.items[0].id, created.id);
  await expectStatus(await admin.request("PATCH", path, { fullName: "Restored", status: "active", rollNumber: " " }), 200);
  await expectStatus(await admin.request("DELETE", `/users/${loggedIn.id}`), 409, "conflict");
});

test("seed stores passwords directly and never overwrites existing accounts", async (t) => {
  const { runtime, db } = await fixture(t);
  const data = { users: [
    { email: "seed-admin@example.test", role: "admin" },
    { email: "seed-author@example.test", role: "manager", password: "Source#1" },
  ] };
  assert.deepEqual(await seedUsers(runtime.system, data), [
    "seed-admin@example.test: created (admin)", "seed-author@example.test: created (setter)",
  ]);
  assert.deepEqual(await seedUsers(runtime.system, data), ["seed-admin@example.test: exists", "seed-author@example.test: exists"]);
  const row = await db.one("SELECT password FROM users WHERE email = ?", "seed-author@example.test");
  assert.equal(row?.password, "Source#1");
});
