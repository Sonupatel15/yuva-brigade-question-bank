import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { minSchemaVersion } from "./config.ts";

const target = z.enum(["dev", "production"]);
const settings = z.record(z.string(), z.string());
const database = z.object({ database_id: z.uuid(), database_name: z.string().min(1), migrations_dir: z.literal("db/migrations") });
const d1 = z.tuple([database.extend({ binding: z.literal("DB") })]);
const r2 = z.tuple([z.object({ binding: z.literal("FILES"), bucket_name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/) })]);
const bindings = z.object({
  vars: settings,
  d1_databases: d1,
  r2_buckets: r2,
});
const workerName = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const mainConfig = z.object({
  name: workerName,
  compatibility_date: z.string(),
  env: z.strictObject({
    dev: bindings.extend({ name: workerName }),
    production: bindings.extend({
      name: workerName, workers_dev: z.literal(true), preview_urls: z.literal(true), previews: bindings,
    }),
  }),
  assets: z.object({
    directory: z.literal(".open-next/assets"), binding: z.literal("ASSETS"),
    html_handling: z.literal("none"), not_found_handling: z.literal("none"),
    run_worker_first: z.tuple([z.literal("/api"), z.literal("/api/*")]),
  }),
});
const migrationConfig = z.object({
  compatibility_date: z.string(),
  d1_databases: z.tuple([database.extend({ binding: z.literal("PREVIEW_DB") })]),
});
const secretVars = ["JWT_PRIVATE_KEY_CURRENT", "JWT_PRIVATE_KEY_PREVIOUS", "MAIL_SENDERS", "BOOTSTRAP_USERS", "BOOTSTRAP_ADMINS",
  "ADMIN_DEFAULT_PASSWORD", "TURNSTILE_SECRET"];

export function preflight(content: unknown, previewMigrations: unknown) {
  const { name, env: { dev, production }, compatibility_date } = mainConfig.parse(content);
  const { previews } = production;
  const migrations = migrationConfig.parse(previewMigrations);
  const origin = production.vars.PUBLIC_ORIGIN;
  const hostname = origin && URL.canParse(origin) ? new URL(origin).hostname : "";
  if (!origin || origin !== `https://${hostname}` || !new RegExp(`^${production.name}\\.[a-z0-9-]+\\.workers\\.dev$`).test(hostname)) {
    throw new Error(`PUBLIC_ORIGIN must be https://${production.name}.<subdomain>.workers.dev with no trailing slash`);
  }
  if (production.vars.APP_ENV !== "production" || production.vars.MAIL_MODE !== "smtp" ||
      !production.vars.SMTP_HOST?.trim() || production.vars.SMTP_PORT !== "465" ||
      (production.vars.COOKIE_SECURE != null && production.vars.COOKIE_SECURE !== "true")) {
    throw new Error("Production requires APP_ENV=production, secure cookies, SMTP_HOST and SMTP_PORT=465");
  }
  if (dev.vars.APP_ENV !== "dev" || dev.vars.MAIL_MODE !== "log" || dev.vars.COOKIE_SECURE !== "true" || "PUBLIC_ORIGIN" in dev.vars) {
    throw new Error("Dev requires APP_ENV=dev, log-only mail and secure cookies. Dev previews use their own request origin.");
  }
  for (const [label, { vars, d1_databases }] of [["dev", dev], ["production", production], ["previews", previews]] as const) {
    const secret = secretVars.find((key) => key in vars);
    if (secret) throw new Error(`${label}: configure ${secret} as a Cloudflare secret, not a Wrangler variable`);
    if (!/^[1-9]\d*$/.test(vars.MIN_SCHEMA_VERSION ?? "") || Number(vars.MIN_SCHEMA_VERSION) < minSchemaVersion) {
      throw new Error(`${label}: MIN_SCHEMA_VERSION must be at least ${minSchemaVersion}`);
    }
    if (d1_databases[0].database_id === "00000000-0000-0000-0000-000000000000") {
      throw new Error(`${label}: set a real D1 database ID`);
    }
  }
  const liveDb = production.d1_databases[0];
  for (const candidate of [dev, previews]) {
    const db = candidate.d1_databases[0];
    if (db.database_id === liveDb.database_id || db.database_name === liveDb.database_name ||
        candidate.r2_buckets[0].bucket_name === production.r2_buckets[0].bucket_name) {
      throw new Error("Dev and previews must not use the production D1 database or R2 bucket");
    }
  }
  if (name === production.name || dev.name === production.name) throw new Error("The dev Worker name must not match production");
  if (!isDeepStrictEqual(previews.vars, dev.vars) || !isDeepStrictEqual(previews.d1_databases, dev.d1_databases) ||
      !isDeepStrictEqual(previews.r2_buckets, dev.r2_buckets)) {
    throw new Error("Preview variables and bindings must match env.dev");
  }
  if (migrations.compatibility_date !== compatibility_date ||
      !isDeepStrictEqual(database.parse(migrations.d1_databases[0]), database.parse(dev.d1_databases[0]))) {
    throw new Error("wrangler.preview-migrations.jsonc must target the same D1 database as env.dev");
  }
  return { origin, production };
}

function wrangler(args: string[], capture = false): string {
  // Use the workspace dependency directly; no global Wrangler installation is required.
  const wranglerScript = new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(wranglerScript), ...args],
    { stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Wrangler ${args[0]} failed (exit ${result.status})`);
  return result.stdout ?? "";
}

function deployPreview(production: z.output<typeof mainConfig>["env"]["production"]) {
  const args = ["--config", "wrangler.json", "--env", "production"];
  const listed = wrangler(["preview", "base-config", "secret", "list", ...args, "--json"], true);
  const names = new Set(z.array(z.object({ name: z.string() })).parse(JSON.parse(listed)).map(({ name }) => name));
  if (!names.has("JWT_PRIVATE_KEY_CURRENT")) {
    throw new Error(`Add a separate JWT_PRIVATE_KEY_CURRENT under Previews Base for ${production.name}`);
  }
  wrangler(["d1", "migrations", "apply", "PREVIEW_DB", "--remote", "--config", "wrangler.preview-migrations.jsonc"]);
  wrangler(["preview", ...args]);
}

function deploy() {
  const { values } = parseArgs({ options: {
    env: { type: "string" }, "dry-run": { type: "boolean" }, "check-only": { type: "boolean" },
  } });
  const parsed = target.safeParse(values.env ?? "production");
  if (!parsed.success) throw new Error(`Unknown --env ${values.env}; choose dev or production`);
  const env = parsed.data;
  const readConfig = (file: string): unknown => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
  const { origin, production: current } = preflight(readConfig("wrangler.json"), readConfig("wrangler.preview-migrations.jsonc"));
  if (values["check-only"]) {
    console.log(env === "production" ? origin : "Dev preview configuration is valid");
    return;
  }
  const args = ["--config", "wrangler.json", "--env", env];
  wrangler(["deploy", ...args, "--dry-run"]);
  if (values["dry-run"]) return;
  if (process.env.WRANGLER_CI_OVERRIDE_NAME && process.env.WRANGLER_CI_OVERRIDE_NAME !== current.name) {
    throw new Error(`Workers Builds is connected to the wrong Worker; expected ${current.name}`);
  }
  if (env === "dev") {
    deployPreview(current);
    return;
  }
  let listed: string;
  try {
    listed = wrangler(["secret", "list", ...args, "--format", "json"], true);
  } catch {
    throw new Error(`Cannot read the secrets of Worker ${current.name}; create the Worker first and check the API token account`);
  }
  const names = new Set(z.array(z.object({ name: z.string() })).parse(JSON.parse(listed)).map((secret) => secret.name));
  for (const required of ["JWT_PRIVATE_KEY_CURRENT", "MAIL_SENDERS"]) {
    if (!names.has(required)) throw new Error(`Add the Worker secret ${required} for ${current.name} (${env}) in Cloudflare`);
  }
  if (!names.has("BOOTSTRAP_USERS") && (current.vars.BOOTSTRAP_ADMIN === "true" || names.has("BOOTSTRAP_ADMIN"))) {
    const email = names.has("ADMIN_EMAIL") || z.email().safeParse(current.vars.ADMIN_EMAIL).success;
    if (!email || !names.has("ADMIN_DEFAULT_PASSWORD")) {
      throw new Error("BOOTSTRAP_ADMIN requires a valid ADMIN_EMAIL and the ADMIN_DEFAULT_PASSWORD secret");
    }
  }
  if ((Boolean(current.vars.TURNSTILE_SITE_KEY) || names.has("TURNSTILE_SITE_KEY")) !== names.has("TURNSTILE_SECRET")) {
    throw new Error("Set both Turnstile keys or leave both unset");
  }
  wrangler(["d1", "migrations", "apply", current.d1_databases[0].database_name, "--remote", ...args]);
  wrangler(["deploy", ...args]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    deploy();
  } catch (error) {
    console.error("Cloudflare deployment failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
