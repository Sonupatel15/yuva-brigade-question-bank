import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { createRuntime } from "../app.ts";
import { getConfig } from "../config.ts";
import type { Env } from "../core.ts";
import { openSQLite } from "../sqlite.ts";
import { bootstrapAdmin, bootstrapAdmins, generateKey, migratePasswords, seedUsers } from "./index.ts";
import { hashPassword, issueToken, passwordPolicy, readToken, verifyPassword } from "./crypto.ts";

const hashConfig = { PASSWORD_HASHING_ENABLED: "true", PASSWORD_SCHEME: "pbkdf2_sha256", PBKDF2_ITERATIONS: "1000" };
const encode = (hex: string) => Buffer.from(hex, "hex").toString("base64").replace(/=+$/, "");

test("production allows password hashing to be off but still requires SMTP", () => {
  const production = { APP_ENV: "production", PUBLIC_ORIGIN: "https://qp.example.com", JWT_PRIVATE_KEY_CURRENT: generateKey(),
    PASSWORD_HASHING_ENABLED: "false", MAIL_MODE: "smtp" };
  assert.equal(getConfig(production).PASSWORD_HASHING_ENABLED, "false");
  assert.throws(() => getConfig({ ...production, MAIL_MODE: "log" }), /Production requires SMTP/);
});

test("legacy Go password encodings verify and request rehash without changing flag-off behavior", async () => {
  const pbkdf = `$pbkdf2-sha256$i=2$c2FsdA$${encode("ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43")}`;
  const argon = `$argon2id$v=19$m=64,t=2,p=1$c29tZXNhbHQxMjM0NTY3OA$${encode("d1dd9f4bfa15a408c1ae553f4c84aa83d73afcdb94a3b5b597e8eb201489b96b")}`;
  assert.deepEqual(await verifyPassword(hashConfig, pbkdf, "password"), [true, true]);
  assert.deepEqual(await verifyPassword({}, argon, "password"), [true, false]);
  assert.deepEqual(await verifyPassword(hashConfig, argon, "password"), [true, true]);
  assert.deepEqual(await verifyPassword(hashConfig, "plain$Secret#1", "Secret#1"), [true, true]);
  assert.deepEqual(await verifyPassword({}, argon, "not-password"), [false, false]);
  assert.deepEqual(await verifyPassword({}, `${pbkdf}=`, "password"), [false, false]);
  const [stored, scheme] = await hashPassword({ PASSWORD_HASHING_ENABLED: "true" }, "Secret#1");
  assert.equal(scheme, "argon2id");
  assert.match(stored, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.deepEqual(await verifyPassword({}, stored, "Secret#1"), [true, false]);
  assert.equal(passwordPolicy("𐐷𐐷𐐷𐐷𐐷"), "Password must be 6 to 14 characters");
  assert.equal(passwordPolicy("𐐷𐐷𐐷𐐷𐐷𐐷"), "");
  assert.equal(passwordPolicy("ADMIN@123"), "This password is too common; choose another one");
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
  const { client, mailToken, advance } = await fixture(t);
  const c = client();
  const email = "student@example.test", password = "Kaveri#77", credentials = { email, password, rememberMe: true };
  const registration = { ...credentials, email: ` ${email.toUpperCase()} `, fullName: " Ravi ", rollNumber: " 45 " };
  const generic = await expectStatus(await c.request("POST", "/auth/register", registration), 200);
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

test("admin bootstrap and account changes preserve permissions, invitation, statuses, and revocation", async (t) => {
  const { runtime, db, client, mailToken } = await fixture(t, hashConfig);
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

test("seed accepts existing files and migration hashes only plain records using configured scheme", async (t) => {
  const { runtime, db } = await fixture(t);
  const data = { users: [
    { email: "seed-admin@example.test", role: "admin" },
    { email: "seed-author@example.test", role: "manager", password: "Source#1" },
  ] };
  assert.deepEqual(await seedUsers(runtime.system, data), [
    "seed-admin@example.test: created (admin)", "seed-author@example.test: created (setter)",
  ]);
  assert.deepEqual(await seedUsers(runtime.system, data), ["seed-admin@example.test: exists", "seed-author@example.test: exists"]);
  await assert.rejects(migratePasswords(runtime.system), { code: "conflict" });
  const withHashing = { ...runtime.system, env: { ...runtime.env, ...hashConfig } };
  assert.equal(await migratePasswords(withHashing), 2);
  assert.equal(await migratePasswords(withHashing), 0);
  const row = await db.one("SELECT password_hash, password_scheme FROM users WHERE email = ?", "seed-author@example.test");
  assert.equal(row?.password_scheme, "pbkdf2_sha256");
  assert.deepEqual(await verifyPassword(withHashing.env, String(row?.password_hash), "Source#1"), [true, false]);
});
