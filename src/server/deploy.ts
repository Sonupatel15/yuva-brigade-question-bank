import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const target = z.enum(["workers-dev", "staging", "production"]);
const settings = z.record(z.string(), z.string());
const profile = z.object({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  vars: settings,
  workers_dev: z.boolean(),
  preview_urls: z.literal(false),
  routes: z.array(z.object({ pattern: z.string(), custom_domain: z.boolean().optional(), zone_name: z.string().optional() })).optional(),
  d1_databases: z.array(z.object({ binding: z.literal("DB"), database_id: z.uuid(), database_name: z.string(), migrations_dir: z.literal("db/migrations") })).length(1),
  r2_buckets: z.array(z.object({ binding: z.literal("FILES"), bucket_name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/) })).length(1),
});

export function preflight(content: unknown, name: z.output<typeof target>) {
  const { env } = z.object({
    env: z.record(target, profile),
    assets: z.object({
      directory: z.literal(".open-next/assets"), binding: z.literal("ASSETS"),
      html_handling: z.literal("none"), not_found_handling: z.literal("none"),
      run_worker_first: z.tuple([z.literal("/api"), z.literal("/api/*")]),
    }),
  }).parse(content);
  const current = env[name];
  const origin = current.vars.PUBLIC_ORIGIN;
  if (!URL.canParse(origin)) throw new Error(`Configure a bare HTTPS PUBLIC_ORIGIN for ${name}`);
  const url = new URL(origin);
  const hostname = url.hostname;
  if (origin !== `https://${hostname}` || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(hostname)) {
    throw new Error(`Configure a bare HTTPS PUBLIC_ORIGIN for ${name}`);
  }
  const routes = current.routes ?? [];
  if (name === "workers-dev") {
    if (!current.workers_dev || routes.length || !new RegExp(`^${current.name}\\.[a-z0-9-]+\\.workers\\.dev$`).test(hostname)) {
      throw new Error("workers-dev requires the matching Worker hostname and no custom routes");
    }
  } else if (current.workers_dev || routes.length !== 1 || routes[0].pattern !== hostname || routes[0].custom_domain !== true) {
    throw new Error(`Configure one Cloudflare custom domain for ${hostname}`);
  }
  if (current.vars.APP_ENV !== (name === "staging" ? "staging" : "production") ||
      current.vars.PASSWORD_HASHING_ENABLED !== "true" || current.vars.MAIL_MODE !== "smtp" ||
      current.vars.SMTP_PORT !== "465" || current.vars.COOKIE_SECURE === "false") {
    throw new Error("Cloudflare requires the designated environment, password hashing, secure cookies and SMTP on 465");
  }
  const db = current.d1_databases[0];
  if (db.database_id === "00000000-0000-0000-0000-000000000000") throw new Error(`Set a real D1 database ID for ${db.database_name}`);
  for (const [otherName, other] of Object.entries(env)) {
    if (otherName === name) continue;
    if (other.name === current.name || other.vars.PUBLIC_ORIGIN === origin ||
        other.d1_databases[0].database_id === db.database_id || other.r2_buckets[0].bucket_name === current.r2_buckets[0].bucket_name) {
      throw new Error(`Deployment targets must not share a name, origin, D1 database or R2 bucket (${otherName})`);
    }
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
  const env = target.parse(values.env ?? "workers-dev");
  const { origin, current } = preflight(JSON.parse(readFileSync(new URL("../../wrangler.json", import.meta.url), "utf8")), env);
  if (values["check-only"]) { console.log(origin); return; }
  const args = ["--config", "wrangler.json", "--env", env];
  wrangler(["deploy", ...args, "--dry-run"]);
  if (values["dry-run"]) return;
  const names = new Set(z.array(z.object({ name: z.string() })).parse(JSON.parse(wrangler(["secret", "list", ...args, "--format", "json"], true)))
    .map((secret) => secret.name));
  for (const required of ["JWT_PRIVATE_KEY_CURRENT", "MAIL_SENDERS"]) {
    if (!names.has(required)) throw new Error(`Provision Worker secret ${required} for ${env}`);
  }
  if (current.vars.BOOTSTRAP_ADMIN === "true" && (!z.email().safeParse(current.vars.ADMIN_EMAIL).success ||
      !names.has("ADMIN_DEFAULT_PASSWORD"))) {
    throw new Error("BOOTSTRAP_ADMIN requires a valid ADMIN_EMAIL and the ADMIN_DEFAULT_PASSWORD secret");
  }
  if (Boolean(current.vars.TURNSTILE_SITE_KEY) !== names.has("TURNSTILE_SECRET")) {
    throw new Error("Set both Turnstile keys or leave both unset");
  }
  wrangler(["d1", "migrations", "apply", current.d1_databases[0].database_name, "--remote", ...args]);
  wrangler(["deploy", ...args]);
}

try {
  deploy();
} catch (error) {
  console.error("Cloudflare deployment failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
