import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { preflight } from "./deploy.ts";

const config = (file = "wrangler.json") => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
const migrations = () => config("wrangler.preview-migrations.jsonc");

test("the committed dev and production profiles pass preflight", () => {
  assert.equal(preflight(config(), migrations()).origin, "https://qp-platform.sonupatel.workers.dev");
});

test("previews and dev must not share production storage", () => {
  const content = config();
  const { dev, production } = content.env;
  production.previews.d1_databases[0].database_id = production.d1_databases[0].database_id;
  assert.throws(() => preflight(content, migrations()), /must not use the production/);
  production.previews.d1_databases[0].database_id = dev.d1_databases[0].database_id;
  dev.r2_buckets[0].bucket_name = production.r2_buckets[0].bucket_name;
  assert.throws(() => preflight(content, migrations()), /must not use the production/);
});

test("preview runtime bindings and the migration target must stay aligned with dev", () => {
  const content = config();
  const previewMigrations = migrations();
  previewMigrations.d1_databases[0].database_id = content.env.production.d1_databases[0].database_id;
  assert.throws(() => preflight(content, previewMigrations), /must target the same D1 database as env.dev/);
  content.env.production.previews.vars.MAIL_MODE = "smtp";
  assert.throws(() => preflight(content, migrations()), /Preview variables and bindings must match env.dev/);
});

test("production SMTP and bootstrap credentials must not be added as plain Wrangler vars", () => {
  const content = config();
  for (const secret of ["MAIL_SENDERS", "BOOTSTRAP_USERS"]) {
    content.env.production.vars[secret] = "[]";
    assert.throws(() => preflight(content, migrations()), new RegExp(`configure ${secret} as a Cloudflare secret`));
    delete content.env.production.vars[secret];
  }
});
