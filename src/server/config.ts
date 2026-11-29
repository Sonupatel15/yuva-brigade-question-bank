import type { Env } from "./core.ts";

export const minSchemaVersion = 8;

function flag(value: string, key: string): string {
  if (/^(1|true|t)$/i.test(value)) return "true";
  if (/^(0|false|f)$/i.test(value)) return "false";
  throw new Error(`${key} must be true or false`);
}

export function getConfig(input: Env, serving = true): Env {
  const env = {
    ...input,
    APP_ENV: input.APP_ENV || "local",
    PUBLIC_ORIGIN: (input.PUBLIC_ORIGIN || "http://localhost:5173").replace(/\/+$/, ""),
    PASSWORD_SCHEME: input.PASSWORD_SCHEME || "argon2id",
    PASSWORD_HASHING_ENABLED: flag(input.PASSWORD_HASHING_ENABLED || "false", "PASSWORD_HASHING_ENABLED"),
    SELF_REGISTRATION_ENABLED: flag(input.SELF_REGISTRATION_ENABLED || "true", "SELF_REGISTRATION_ENABLED"),
    MAIL_MODE: input.MAIL_MODE || "log",
    MIN_SCHEMA_VERSION: input.MIN_SCHEMA_VERSION || String(minSchemaVersion),
  };
  if (!["local", "test", "staging", "production"].includes(env.APP_ENV)) throw new Error("Invalid APP_ENV");
  if (!["argon2id", "pbkdf2_sha256"].includes(env.PASSWORD_SCHEME)) throw new Error("Invalid PASSWORD_SCHEME");
  if (!["smtp", "log"].includes(env.MAIL_MODE)) throw new Error("Invalid MAIL_MODE");
  if (!/^[1-9]\d*$/.test(env.MIN_SCHEMA_VERSION) || Number(env.MIN_SCHEMA_VERSION) < minSchemaVersion) {
    throw new Error(`MIN_SCHEMA_VERSION must be at least ${minSchemaVersion}`);
  }
  const origin = new URL(env.PUBLIC_ORIGIN);
  if (origin.origin !== env.PUBLIC_ORIGIN || !["http:", "https:"].includes(origin.protocol)) {
    throw new Error("PUBLIC_ORIGIN must be an HTTP(S) origin without a path");
  }
  const cookieSecure = flag(input.COOKIE_SECURE || String(origin.protocol === "https:"), "COOKIE_SECURE") === "true";
  const deployed = env.APP_ENV === "staging" || env.APP_ENV === "production";
  if (deployed && !input.JWT_PRIVATE_KEY_CURRENT) throw new Error("JWT_PRIVATE_KEY_CURRENT is required when deployed");
  if (serving && env.APP_ENV === "production") {
    if (origin.protocol !== "https:" || !cookieSecure) throw new Error("Production requires HTTPS and secure cookies");
    // Password hashing is optional here; plain passwords are rehashed at next sign-in once it is enabled.
    if (env.MAIL_MODE !== "smtp") throw new Error("Production requires SMTP");
    if (Boolean(input.TURNSTILE_SECRET) !== Boolean(input.TURNSTILE_SITE_KEY)) {
      throw new Error("Set both Turnstile keys or leave both unset");
    }
  }
  return { ...env, COOKIE_SECURE: String(cookieSecure) };
}
