# Local and Cloudflare setup

The repository is one Next.js application with a shared `/api/v1` backend. Run it locally with SQLite and disk storage, or build it with OpenNext to run as one Cloudflare Worker with D1 and R2. The two local modes use separate data stores.

## Prerequisites

- Use **Node.js 26 LTS**, pinned in [`.nvmrc`](../../.nvmrc), and **pnpm 12**, pinned in [`package.json`](../../package.json). Run commands from the repository root.
- Native Windows works for the regular Node.js server. For OpenNext builds, use Linux, macOS, or WSL with the checkout on the Linux filesystem (for example under `~`, not `/mnt/c`). Native Windows can fail when OpenNext creates symlinks.

## Node.js with SQLite

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Use `pnpm setup:local --sample-data` instead to import the [English](../../tests/fixtures/sample_bank.json) and [Kannada](../../tests/fixtures/sample_bank_kn.json) sample questions into local SQLite. Re-running the command skips matching questions. The flag is not available for Cloudflare deployments.

Open <http://localhost:3000>. Setup applies the migrations, creates `.dev.vars` and a local signing key if needed, and creates missing demo users. Use the admin email and password from your `.dev.vars` and the teacher/student credentials from `config/seed.local.json`. These are local-only credentials; the initial admin must change their password at first sign-in. Running setup again does not reset existing users. Restart the dev server after changing server-side API code.

The defaults are `.data/local.db` for SQLite and `.data/files` for logo storage. Environment variables override the vars file. The [schema 9 baseline](../../db/migrations/0001_initial_schema_v9.sql) creates the tables and default settings in one migration. It requires a fresh database. If you have an older SQLite database, including one under `apps/api`, back it up and use a clean checkout or configure a new database path before running setup. Do not point setup at the old database. Passwords are stored as plaintext; keep the database and backups private.

Local mock email does not leave the machine. Open `/api/v1/dev/mailbox` for verification and reset messages and `/api/v1/health` for service health. To exercise the question bank without external samples, use the committed [workbook template](../../public/templates/question_bank_template.xlsx) to enter test questions, then import them, generate a paper, and open a test session.

### Validate and run a production build locally

```sh
pnpm test
pnpm typecheck
pnpm build
pnpm start
```

Open <http://localhost:8787>. This still uses local SQLite unless you configured a different SQLite file. Set `PUBLIC_ORIGIN` explicitly only when links must use a different host, such as a reverse proxy. The optional [Playwright walkthrough](../../tests/e2e/walkthrough.py) changes the admin password and writes test records; use it only with a disposable local installation.

### Local maintenance

| Command | Purpose |
|---|---|
| `pnpm db:migrate` | Apply pending migrations to the configured SQLite database. |
| `pnpm cli doctor` | Print API and database health. |
| `pnpm cli backup --out backup.db` | Write a consistent SQLite snapshot to a new file. Back up the configured logo directory separately. |
| `pnpm cli keys generate --write .dev.vars` | Rotate the root local signing key and retain the previous key. Use the actual vars path for legacy setups. |
| `pnpm cli mail test --to test@example.test` | Check the configured local mail transport. Log mode does not deliver email. |

## Local Worker and D1

```sh
pnpm install --frozen-lockfile
pnpm cloudflare:build
pnpm exec wrangler d1 migrations apply DB --env dev --local --config wrangler.json
pnpm cloudflare:dev
```

Open <http://localhost:8788> and check `/api/v1/health`. Both commands use `env.dev` in [`wrangler.json`](../../wrangler.json) but run locally: no remote D1 or R2 resources are touched. The local Worker uses `.wrangler` state and mock mail and reports `environment: "local"`. If the local state is from an older baseline, stop Wrangler and move it aside before applying migrations.

For a disposable local Worker admin, set `BOOTSTRAP_ADMINS` in the private root `.dev.vars` using the JSON shape in the [release guide](CLOUDFLARE_RELEASE_GUIDE.md#configure-runtime-secrets-and-account-security). Visit the API to initialize the Worker, change the temporary password after signing in, then remove the bootstrap value. Rebuild `.open-next` after changing the Next.js app.

## Package a source ZIP

From the repository root in PowerShell, create a source-only archive outside the checkout. This includes working-tree changes and excludes local state:

```powershell
tar.exe -a -cf ..\question-paper-platform-source.zip .github\workflows architecture db public src tests .nvmrc .dev.vars.example .prod.vars.example .gitignore README.md package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.server.json next.config.ts open-next.config.ts cloudflare-worker.ts wrangler.json wrangler.preview-migrations.jsonc
tar.exe -tf ..\question-paper-platform-source.zip
```

Review the archive listing before sharing it. Do not package `.dev.vars`, `.prod.vars`, `.env` files, signing keys, credentials, generated seed files, databases, `.git`, dependencies, or build output. Ignore rules do not filter ordinary archive commands: make sure the listed directories do not contain private files. Extract into a fresh directory, select the pinned Node version, and install with `pnpm install --frozen-lockfile`. This ZIP is source code, not a prebuilt Worker or a Pages upload.

## Cloudflare without a custom domain

Use the [Cloudflare release guide](CLOUDFLARE_RELEASE_GUIDE.md) ([standalone HTML](CLOUDFLARE_RELEASE_GUIDE.html)) to verify account resources, configure secrets, and deploy from Wrangler or Workers Builds. `dev` publishes branch previews using dev credentials and storage; `production` publishes the live `workers.dev` Worker. Do **not** run local setup against Cloudflare: remote D1 migrations run through the deploy script and admins are provisioned with Worker secrets.
