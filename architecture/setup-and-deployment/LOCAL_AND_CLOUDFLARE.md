# Local and Cloudflare deployment

<<<<<<< HEAD
One Next.js project deploys with a shared TypeScript API. Local Node uses `node:sqlite` and disk for logos. Cloudflare serves Next.js through OpenNext and runs the API with the `DB` D1 and `FILES` R2 bindings. Both run the SQL in `db/migrations`; D1 is not a filesystem SQLite file.

## Package a source ZIP

From the repository root in PowerShell, archive the source and build inputs by name. This works even if the latest source changes have not been committed:

```powershell
tar.exe -a -cf ..\question-paper-platform-source.zip .github architecture data db public src tests .dev.vars.example .gitignore README.md package.json pnpm-lock.yaml tsconfig.json tsconfig.server.json next.config.ts open-next.config.ts cloudflare-worker.ts wrangler.json
tar.exe -tf ..\question-paper-platform-source.zip
```

Inspect the file list before sharing. Do not include `.git`, `.dev.vars`, `.env*`, `config/seed.local.json`, `.data`, database backups, signing keys, `node_modules`, `.next`, `.open-next`, or `.wrangler`. The example vars file contains public demo credentials only. Never place private files inside the listed source folders.
=======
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
>>>>>>> origin/main

Extract into a new folder. For Cloudflare builds on Windows, use WSL and extract to its Linux filesystem (for example, under `~`, not `/mnt/c`). Run `pnpm install --frozen-lockfile` inside the extracted folder with Node.js 22.18+ and pnpm 10. Do not run `pnpm setup:local` to initialize Cloudflare; Wrangler applies the migrations directly to the configured D1 database. The source ZIP is not an uploadable static site.

## Node.js with SQLite

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Use Node.js 22.18+ and pnpm 10. The development server serves Next.js and the API on port 3000. The default database is `.data/local.db`; the root `.dev.vars` is git-ignored. If the root vars file is absent, existing `apps/api/.dev.vars` or `apps/api/.data/local.db` are recognized and their relative paths retain their old base. Process environment values take precedence. `pnpm build` followed by `pnpm start` serves the production build and API on port 8787 by default. Update any explicit development `PUBLIC_ORIGIN` still pointing at the old port 5173. Set `PUBLIC_ORIGIN` explicitly when using a reverse proxy or other public hostname.

| Command (from the root) | Purpose |
|---|---|
<<<<<<< HEAD
| `pnpm db:migrate` | Apply pending migrations to the configured SQLite database |
| `pnpm cli doctor` | Print API and database health |
| `pnpm cli bootstrap-admin` | Create the first administrator from configured credentials |
| `pnpm cli seed` | Create missing users from `config/seed.local.json` (local/test only) |
| `pnpm cli keys generate --write .dev.vars` | Rotate the local key, retaining the previous key for verification |
| `pnpm cli keys generate --out jwt.key` | Write a new key to a private file; existing files are not overwritten |
| `pnpm cli passwords migrate` | Hash remaining plain passwords in the local database; enable hashing first |
| `pnpm cli mail test --to test@example.test` | Test the configured local mail transport |
| `pnpm cli jobs sweep` / `pnpm cli jobs daily` | Run a maintenance job immediately |
| `pnpm cli backup --out backup.db` | Take a consistent SQLite snapshot, including committed WAL data |

CLI paths are relative to the repository root. Back up the logo directory separately; database backups do not include logo objects.

## Local Worker and D1

```sh
pnpm cloudflare:build
pnpm exec wrangler d1 migrations apply DB --local
pnpm cloudflare:dev
```

Open <http://localhost:8788> and check `/api/v1/health`. Wrangler uses separate local D1/R2 state under `.wrangler`, not the Node database. `pnpm cloudflare:dev` uses mock mail and does not connect to remote bindings. To try the first-login flow in this disposable D1 instance, add `BOOTSTRAP_ADMIN=true` plus an `ADMIN_EMAIL` and temporary `ADMIN_DEFAULT_PASSWORD` to a private local Wrangler vars file; remove the bootstrap flag after use.

OpenNext writes `.open-next/`; build it again after changing the Next.js app. OpenNext recommends Linux, macOS, or WSL for its build; the regular Next.js development server also works on native Windows.

## Cloudflare without a custom domain

1. Authenticate Wrangler (`pnpm exec wrangler login`) or set `CLOUDFLARE_ACCOUNT_ID` and a suitably scoped `CLOUDFLARE_API_TOKEN` in the environment. Check the target account with `pnpm exec wrangler whoami` and enable its `workers.dev` subdomain in Cloudflare.
2. Create dedicated resources for the target if they do not already exist:

   ```sh
   pnpm exec wrangler d1 create qp-workers-dev
   pnpm exec wrangler r2 bucket create qp-files-workers-dev
   ```

   In root `wrangler.json`, set `env.workers-dev.d1_databases[0].database_id` to the returned UUID, confirm the R2 bucket name, and replace `env.workers-dev.vars.PUBLIC_ORIGIN` with the exact `https://qp-platform.<account-subdomain>.workers.dev` URL, without a trailing slash. Keep `DB`, `FILES`, and `ASSETS` binding names unchanged. The all-zero database ID and placeholder host are not deployable.

   ```sh
   node src/server/deploy.ts --env workers-dev --check-only
   pnpm cloudflare:deploy --env workers-dev --dry-run
   ```

   The first command checks the local profile; the second builds the bundle without deploying it, uploading secrets, or applying remote migrations.
3. Generate an Ed25519 JWT key using `pnpm cli keys generate --out <private-file>`. Set `JWT_PRIVATE_KEY_CURRENT` and `MAIL_SENDERS` as Worker secrets. Use the existing keys when migrating an existing environment. `MAIL_SENDERS` is a JSON string containing a list of objects with `email`, `appPassword`, and optional `displayName`. Configure SMTP over implicit TLS (port 465); the app does not ship a sender account. If using Turnstile, set both `TURNSTILE_SITE_KEY` (var) and `TURNSTILE_SECRET` (secret).

   ```sh
   pnpm exec wrangler secret put JWT_PRIVATE_KEY_CURRENT --env workers-dev
   pnpm exec wrangler secret put MAIL_SENDERS --env workers-dev
   ```

   On the first secret upload, Wrangler may prompt to create the Worker if it does not exist. Confirm only if the Worker and account are correct. Supply values through the prompt or stdin, not on the command line. Remove temporary key files after provisioning them. Do not copy secrets into `wrangler.json` or include them in the ZIP.
4. For a new D1 database only, add `"BOOTSTRAP_ADMIN": "true"` and `"ADMIN_EMAIL": "<real-admin-email>"` to the selected profile's `vars`. Use a unique initial password and upload it with `pnpm exec wrangler secret put ADMIN_DEFAULT_PASSWORD --env workers-dev`. Do not reuse the example credentials or enable bootstrap on a database with an administrator.
5. For an existing installation, take a recovery copy before applying migrations. Deploy once you have reviewed the target and configured its secrets:

   ```sh
   pnpm cloudflare:deploy --env workers-dev
   ```

6. Verify `/` and `/api/v1/health` on the configured hostname. Health should report `"status":"ok"`, `"database":"ok"`, and `schemaVersion` at or above `minSchemaVersion`. Sign in, change the bootstrap password, and redeploy without `BOOTSTRAP_ADMIN`. Then run `pnpm exec wrangler secret delete ADMIN_DEFAULT_PASSWORD --env workers-dev`. Confirm real email delivery and the test workflow with non-production data before opening registration.

## Staging and production with custom domains

Use `--env staging` or `--env production`. Each needs a distinct hostname, D1 database, R2 bucket, and secrets. Set the profile's `PUBLIC_ORIGIN` and add a single `routes` entry such as `{"pattern":"staging.example.com","custom_domain":true}`. Leave `workers_dev` and `preview_urls` disabled. An existing two-Worker installation needs an explicit cutover: remove or remap the old web and `/api/*` routes when assigning the hostname to the unified Worker. Test this in staging before changing production routing.

The `deploy-staging` workflow runs manually. Production runs only on `main` after CI passes when `PRODUCTION_DEPLOY_ENABLED=true`, with a protected GitHub environment. Both workflows require `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as GitHub environment secrets. Worker application secrets are provisioned in Cloudflare, not via CI source files.

## Backups and rollback

- **Local:** Use `pnpm cli backup --out <new-file>` and copy the configured logo directory. To restore, stop the server, keep the current database for recovery, and point `DATABASE_URL=file:<path>` at the restored copy.
- **Cloudflare:** Use D1 Time Travel or `wrangler d1 export` for the target's database and back up R2 separately. Test the restore. Use `wrangler rollback --env <profile> --config wrangler.json` only if the previous Worker supports the current schema. A Worker rollback does not reverse database migrations.
- **Legacy data:** Preserve migrations 0001–0008, JWT rotation keys and R2 objects. Migrations 0003 and 0004 remove the retired practice tables and reclassify Manager accounts. If an existing deployment still has plain passwords, verify rehashing and plan a bulk migration in a protected environment before accepting real traffic. The local password command does not write to remote D1.
=======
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
>>>>>>> origin/main
