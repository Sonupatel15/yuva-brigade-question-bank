import { Buffer } from "node:buffer";
import {
  createHash, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify, type KeyObject,
} from "node:crypto";
import type { Env } from "../core.ts";

const issuer = "qp-api";
const audience = "qp-web";
const seedPrefix = Buffer.from("302e020100300506032b657004220420", "hex");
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

function decodeRaw(input: string): Buffer | undefined {
  const raw = input.replace(/[\r\n]/g, "");
  if (!/^[A-Za-z0-9_-]*$/.test(raw) || raw.length % 4 === 1) return undefined;
  return Buffer.from(raw, "base64url");
}

function parseKey(value: string, name: string) {
  const input = value.trim(), colon = input.indexOf(":");
  if (colon < 1) throw new Error(`${name}: JWT key must look like <kid>:<base64url seed>`);
  const seed = decodeRaw(input.slice(colon + 1));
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
  if (!current && (env.APP_ENV === "dev" || env.APP_ENV === "production")) {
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
    const header = JSON.parse(decodeRaw(encodedHeader)?.toString() ?? "");
    if (header?.alg !== "EdDSA" || typeof header.kid !== "string") return undefined;
    const key = verification.get(header.kid), signature = decodeRaw(encodedSignature);
    if (!key || signature?.length !== 64 || !verify(null, Buffer.from(`${encodedHeader}.${encodedPayload}`), key, signature)) {
      return undefined;
    }
    const claims = JSON.parse(decodeRaw(encodedPayload)?.toString() ?? "") as Claims;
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

export function passwordsMatch(stored: string, password: string): boolean {
  const expected = Buffer.from(stored), actual = Buffer.from(password);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
