import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const target = z.literal("production");
const settings = z.record(z.string(), z.string());
const d1 = z.array(z.object({ binding: z.literal("DB"), database_id: z.uuid(), database_name: z.string(), migrations_dir: z.literal("db/migrations") })).length(1);
const r2 = z.array(z.object({ binding: z.literal("FILES"), bucket_name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/) })).length(1);
const profile = z.object({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  vars: settings,
  workers_dev: z.literal(true),
  preview_urls: z.boolean(),
  d1_databases: d1,
  r2_buckets: r2,
  previews: z.object({ vars: settings.optional(), d1_databases: d1.optional(), r2_buckets: r2.optional() }).optional(),
});

export function preflight(content: unknown) {
  const { env } = z.object({
    env: z.object({ production: profile }),
    assets: z.object({
      directory: z.literal(".open-next/assets"), binding: z.literal("ASSETS"),
      html_handling: z.literal("none"), not_found_handling: z.literal("none"),
      run_worker_first: z.tuple([z.literal("/api"), z.literal("/api/*")]),
    }),
  }).parse(content);
  const current = env.production;
  const origin = current.vars.PUBLIC_ORIGIN;
  const hostname = URL.canParse(origin) ? new URL(origin).hostname : "";
  if (origin !== `https://${hostname}` || !new RegExp(`^${current.name}\\.[a-z0-9-]+\\.workers\\.dev$`).test(hostname)) {
    throw new Error(`PUBLIC_ORIGIN must be https://${current.name}.<subdomain>.workers.dev with no trailing slash`);
  }
  if (current.vars.APP_ENV !== "production" || current.vars.MAIL_MODE !== "smtp" ||
      current.vars.SMTP_PORT !== "465" || current.vars.COOKIE_SECURE === "false") {
    throw new Error("Production requires APP_ENV=production, secure cookies and SMTP on 465");
  }
  // Hashing is optional (ADR-0003), but the runtime rejects anything other than an explicit boolean.
  if (!["true", "false"].includes(current.vars.PASSWORD_HASHING_ENABLED ?? "")) {
    throw new Error('Set PASSWORD_HASHING_ENABLED to "true" or "false"');
  }
  const db = current.d1_databases[0];
  if (db.database_id === "00000000-0000-0000-0000-000000000000") throw new Error(`Set a real D1 database ID for ${db.database_name}`);
  const previewDb = current.previews?.d1_databases?.[0];
  const previewBucket = current.previews?.r2_buckets?.[0];
  if (current.preview_urls && (!previewDb || !previewBucket)) {
    throw new Error("preview_urls requires separate previews.d1_databases and previews.r2_buckets");
  }
  if (previewDb?.database_id === db.database_id || previewBucket?.bucket_name === current.r2_buckets[0].bucket_name) {
    throw new Error("Previews must not use the production D1 database or R2 bucket");
  }
  return { origin, current };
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

function deploy() {
  const { values } = parseArgs({ options: {
    env: { type: "string" }, "dry-run": { type: "boolean" }, "check-only": { type: "boolean" },
  } });
  const parsed = target.safeParse(values.env ?? "production");
  if (!parsed.success) throw new Error(`Unknown --env ${values.env}; the only deploy target is production`);
  const env = parsed.data;
  const { origin, current } = preflight(JSON.parse(readFileSync(new URL("../../wrangler.json", import.meta.url), "utf8")));
  if (values["check-only"]) { console.log(origin); return; }
  const args = ["--config", "wrangler.json", "--env", env];
  wrangler(["deploy", ...args, "--dry-run"]);
  if (values["dry-run"]) return;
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
  if (current.vars.BOOTSTRAP_ADMIN === "true" || names.has("BOOTSTRAP_ADMIN")) {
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
