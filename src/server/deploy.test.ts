import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { preflight } from "./deploy.ts";

const config = () => JSON.parse(readFileSync(new URL("../../wrangler.json", import.meta.url), "utf8"));

test("the committed production profile passes preflight", () => {
  assert.equal(preflight(config()).origin, "https://qp-platform.sonupatel.workers.dev");
});

test("previews must not share the live database", () => {
  const content = config();
  const live = content.env.production;
  live.previews.d1_databases[0].database_id = live.d1_databases[0].database_id;
  assert.throws(() => preflight(content), /Previews must not use the production/);
});

test("PASSWORD_HASHING_ENABLED must be an explicit boolean", () => {
  const content = config();
  content.env.production.vars.PASSWORD_HASHING_ENABLED = "yes";
  assert.throws(() => preflight(content), /PASSWORD_HASHING_ENABLED/);
});
