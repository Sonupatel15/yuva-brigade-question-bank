import { Buffer } from "node:buffer";
import {
  createHash, createPrivateKey, createPublicKey, pbkdf2, randomBytes, sign, timingSafeEqual, verify, type KeyObject,
} from "node:crypto";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import type { Env } from "../core.ts";

const issuer = "qp-api";
const audience = "qp-web";
const seedPrefix = Buffer.from("302e020100300506032b657004220420", "hex");
const memory = 19456;
const time = 2;
const dummySalt = Buffer.from("dummy-salt-value");
const commonPasswords = new Set([
  "123456", "1234567", "12345678", "123456789", "1234567890", "password", "password1", "qwerty", "qwerty123", "abc123",
  "111111", "000000", "iloveyou", "admin123", "welcome", "welcome1", "letmein", "monkey", "dragon", "123123",
  "654321", "superman", "india123", "admin@123", "test123",
]);

export function randomToken(size: number): string {
  return randomBytes(size).toString("base64url");
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateKey(): string {
  return `k${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomToken(3)}:${randomToken(32)}`;
}

function decodeRaw(input: string, url = false): Buffer | undefined {
  const raw = input.replace(/[\r\n]/g, "");
  const alphabet = url ? /^[A-Za-z0-9_-]*$/ : /^[A-Za-z0-9+/]*$/;
  if (!alphabet.test(raw) || raw.length % 4 === 1) return undefined;
  return Buffer.from(raw, url ? "base64url" : "base64");
}

function parseKey(value: string, name: string) {
  const input = value.trim(), colon = input.indexOf(":");
  if (colon < 1) throw new Error(`${name}: JWT key must look like <kid>:<base64url seed>`);
  const seed = decodeRaw(input.slice(colon + 1), true);
  if (seed?.length !== 32) throw new Error(`${name}: JWT key seed must be 32 bytes, base64url without padding`);
  const privateKey = createPrivateKey({ key: Buffer.concat([seedPrefix, seed]), format: "der", type: "pkcs8" });
  return { kid: input.slice(0, colon), privateKey, publicKey: createPublicKey(privateKey) };
}

let keyCache: {
  current: string; previous: string; signing: ReturnType<typeof parseKey>; verification: Map<string, KeyObject>;
} | undefined;

function keys(env: Env) {
  const current = env.JWT_PRIVATE_KEY_CURRENT ?? "";
  const previous = env.JWT_PRIVATE_KEY_PREVIOUS ?? "";
  if (keyCache?.current === current && keyCache.previous === previous) return keyCache;
  if (!current && (env.APP_ENV === "staging" || env.APP_ENV === "production")) {
    throw new Error(`JWT_PRIVATE_KEY_CURRENT is required in ${env.APP_ENV}`);
  }
  const signing = parseKey(current, "JWT_PRIVATE_KEY_CURRENT");
  const verification = new Map([[signing.kid, signing.publicKey]]);
  if (previous.trim()) {
    const old = parseKey(previous, "JWT_PRIVATE_KEY_PREVIOUS");
    verification.set(old.kid, old.publicKey);
  }
  keyCache = { current, previous, signing, verification };
  return keyCache;
}

export function validateKeys(env: Env): void {
  keys(env);
}

interface Claims {
  sub: string;
  role: string;
  tv: number;
  iat: number;
  exp: number;
  iss: string;
  aud: string;
  jti: string;
  room?: string;
  att?: string;
}

export function unixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export function issueToken(env: Env, claims: Omit<Claims, "iss" | "aud">): string {
  const { signing } = keys(env);
  const header = { alg: "EdDSA", kid: signing.kid, typ: "JWT" };
  const payload = {
    sub: claims.sub, role: claims.role, tv: claims.tv, iat: claims.iat, exp: claims.exp,
    iss: issuer, aud: audience, jti: claims.jti, room: claims.room, att: claims.att,
  };
  const signed = [header, payload].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  return `${signed}.${sign(null, Buffer.from(signed), signing.privateKey).toString("base64url")}`;
}

export function readToken(env: Env, token: string, now: Date): { claims: Claims; expired: boolean } | undefined {
  const { verification } = keys(env);
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [encodedHeader = "", encodedPayload = "", encodedSignature = ""] = parts;
  try {
    const header = JSON.parse(decodeRaw(encodedHeader, true)?.toString() ?? "");
    if (header?.alg !== "EdDSA" || typeof header.kid !== "string") return undefined;
    const key = verification.get(header.kid), signature = decodeRaw(encodedSignature, true);
    if (!key || signature?.length !== 64 || !verify(null, Buffer.from(`${encodedHeader}.${encodedPayload}`), key, signature)) {
      return undefined;
    }
    const claims = JSON.parse(decodeRaw(encodedPayload, true)?.toString() ?? "") as Claims;
    if (claims?.iss !== issuer || claims.aud !== audience || typeof claims.sub !== "string" ||
        typeof claims.role !== "string" || !Number.isSafeInteger(claims.tv) || !Number.isSafeInteger(claims.exp) ||
        (claims.room != null && typeof claims.room !== "string") || (claims.att != null && typeof claims.att !== "string")) {
      return undefined;
    }
    return { claims, expired: unixSeconds(now) >= claims.exp };
  } catch {
    return undefined;
  }
}

export function passwordPolicy(password: string): string {
  const length = Array.from(password).length;
  if (length < 6 || length > 14) return "Password must be 6 to 14 characters";
  if (commonPasswords.has(password.toLowerCase())) return "This password is too common; choose another one";
  return "";
}

export function hashingEnabled(env: Env): boolean {
  return /^(1|t|T|true|TRUE|True)$/.test(env.PASSWORD_HASHING_ENABLED?.trim() ?? "");
}

function preferredScheme(env: Env) {
  return env.PASSWORD_SCHEME?.trim() === "pbkdf2_sha256" ? "pbkdf2_sha256" : "argon2id";
}

function iterations(env: Env): number {
  const value = env.PBKDF2_ITERATIONS?.trim() ?? "";
  const n = /^[+-]?\d+$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(n) && n >= 1000 ? n : 100000;
}

function derivePBKDF2(password: string, salt: Uint8Array, count: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, count, length, "sha256", (error, key) => error ? reject(error) : resolve(key));
  });
}

function deriveArgon2(password: string, salt: Uint8Array, m: number, t: number, p: number, dkLen: number) {
  return argon2idAsync(password, salt, { m, t, p, dkLen });
}

function encodeRaw(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/=+$/, "");
}

export async function hashPassword(env: Env, password: string): Promise<[hash: string, scheme: string]> {
  if (!hashingEnabled(env)) return [`plain$${password}`, "plain"];
  const scheme = preferredScheme(env), salt = randomBytes(16);
  if (scheme === "pbkdf2_sha256") {
    const count = iterations(env);
    const key = await derivePBKDF2(password, salt, count, 32);
    return [`$pbkdf2-sha256$i=${count}$${encodeRaw(salt)}$${encodeRaw(key)}`, scheme];
  }
  const key = await deriveArgon2(password, salt, memory, time, 1, 32);
  return [`$argon2id$v=19$m=${memory},t=${time},p=1$${encodeRaw(salt)}$${encodeRaw(key)}`, scheme];
}

export async function verifyPassword(env: Env, stored: string, password: string): Promise<[ok: boolean, rehash: boolean]> {
  const enabled = hashingEnabled(env), preferred = preferredScheme(env);
  if (stored.startsWith("plain$")) {
    const want = Buffer.from(stored.slice(6)), got = Buffer.from(password);
    const ok = want.length === got.length && timingSafeEqual(want, got);
    return [ok, ok && enabled];
  }
  try {
    const parts = stored.split("$");
    if (stored.startsWith("$pbkdf2-sha256$") && parts.length === 5) {
      const count = Number(/^i=([+]?\d+)$/.exec(parts[2] ?? "")?.[1]);
      const salt = decodeRaw(parts[3] ?? ""), want = decodeRaw(parts[4] ?? "");
      if (!Number.isSafeInteger(count) || count < 1 || !salt || !want?.length) return [false, false];
      const ok = timingSafeEqual(await derivePBKDF2(password, salt, count, want.length), want);
      return [ok, ok && enabled && (preferred !== "pbkdf2_sha256" || count < iterations(env))];
    }
    if (stored.startsWith("$argon2id$") && parts.length === 6 && parts[2] === "v=19") {
      const params = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(parts[3] ?? "");
      if (!params) return [false, false];
      const m = Number(params[1]), t = Number(params[2]), p = Number(params[3]);
      const salt = decodeRaw(parts[4] ?? ""), want = decodeRaw(parts[5] ?? "");
      if (!Number.isSafeInteger(m) || !Number.isSafeInteger(t) || p < 1 || p > 255 || !salt || !want?.length) {
        return [false, false];
      }
      const ok = timingSafeEqual(await deriveArgon2(password, salt, m, t, p, want.length), want);
      return [ok, ok && enabled && (preferred !== "argon2id" || m < memory || t < time)];
    }
  } catch {
    return [false, false];
  }
  return [false, false];
}

export async function dummyVerify(env: Env, password: string): Promise<void> {
  if (!hashingEnabled(env)) return;
  if (preferredScheme(env) === "pbkdf2_sha256") await derivePBKDF2(password, dummySalt, iterations(env), 32);
  else await deriveArgon2(password, dummySalt, memory, time, 1, 32);
}
