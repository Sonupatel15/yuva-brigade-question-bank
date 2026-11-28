# Local and Cloudflare commands

## Local (Windows, macOS, Linux)
Install [Task](https://taskfile.dev/docs/installation), Go, Node.js and pnpm, then run these commands from the repository root:

```text
task setup
task dev
task test
```

Open <http://localhost:5173>. To test on a fresh database, use a separate checkout with its own local config and storage. Do not delete the database or logo directory to set up a test run.

For an existing installation, back up the database and apply migrations before starting the updated API.
Migration 0004 converts Managers to Question Paper Setters and invalidates their existing sessions;
migration 0005 retains existing classifications and keeps the scoring settings of existing online sessions.
For local test sign-ins, use the generated `student` and `setter` entries in the ignored `config/seed.local.json` after seeding.

## Useful qpctl commands
| Command | Purpose |
|---|---|
| `qpctl keys generate --write .dev.vars` | rotate the local JWT key (old key kept as PREVIOUS) |
| `qpctl keys generate --out jwt.key` | key file for `wrangler secret put ... < jwt.key` |
| `qpctl jobs sweep / daily --env local` | run the cron jobs once |
| `qpctl export --env local --out ./export` | JSON Lines export with manifest and checksums |
| `qpctl doctor --env staging` | configuration checklist |

## Cloudflare without a custom domain

Follow the [standalone workers.dev setup](../DEPLOYMENT_GUIDE.html#workers-dev) to deploy the frontend and API on one HTTPS origin with dedicated D1, R2 and secrets. The split staging commands below require a custom domain.

## Cloudflare (custom-domain staging)
```bash
cd apps/api
npx wrangler d1 create qp-staging
npx wrangler r2 bucket create qp-files-staging
npx wrangler d1 migrations apply qp-staging --remote --env staging
npx wrangler secret put ADMIN_DEFAULT_PASSWORD --env staging
npx wrangler secret put TURNSTILE_SECRET --env staging
npx wrangler secret put MAIL_SENDERS --env staging     # JSON list with app passwords
npx wrangler deploy --env staging
cd ../web && pnpm build && npx wrangler deploy --env staging
```
On Workers, configure SMTP on port 465 (implicit TLS). Verify actual delivery from the staging app before release; see the [email checklist](../DEPLOYMENT_GUIDE.html#mail).

## Rollback
1. Code: use `wrangler rollback --env <environment>` only if the previous Worker version is compatible with the database as it is now. Rolling back a Worker does not undo D1 migrations.
2. Schema: preserve applied migrations and add a new numbered migration to correct the schema where possible.
3. Data: as a last resort, use [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) or a tested backup restore for the affected database. Pause writes first and account for changes made after the restore point.
