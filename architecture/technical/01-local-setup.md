# 01 – Local setup and commands

## What you need installed

| Tool | Version | Why | How to check |
|---|---|---|---|
| Node.js | 26.13 or later 26.x (pinned to `26.13.1` in `.nvmrc`; `package.json` requires `^26.13.0`) | Runs the server, the CLI, the tests and the Next.js build. The server code is TypeScript run directly by Node (type stripping), so no separate compile step is needed. | `node --version` |
| pnpm | 12.23.0 (pinned in `package.json` → `packageManager`) | Installs dependencies from `pnpm-lock.yaml`. Do not use npm or yarn. | `pnpm --version` |
| Git | any recent | Source control. | `git --version` |
| A modern browser | Chrome, Edge, Firefox, Safari | The app, and all PDF/DOCX/ZIP exports, run in the browser. | |

Optional:

| Tool | Needed for |
|---|---|
| WSL, Linux or macOS | `pnpm cloudflare:build` (OpenNext). Native Windows can fail when OpenNext creates symlinks. The plain Node server works on native Windows. |
| Cloudflare account + Wrangler (installed as a dev dependency) | Deploying to Cloudflare Workers, D1 and R2. |
| Python 3 + Playwright | The optional browser walkthrough in `tests/e2e/walkthrough.py`. |

Install Node with a version manager (nvm, fnm, Volta) so `.nvmrc` is honoured. Enable pnpm with `corepack enable` or install pnpm 12 globally.

## First run

From the repository root:

```sh
pnpm install --frozen-lockfile     # install exactly what the lockfile lists
pnpm setup:local                   # create .dev.vars, a signing key, apply migrations, create demo users
pnpm dev                           # Next.js + API on http://localhost:3000
```

Add `--sample-data` to `pnpm setup:local` to load the English and Kannada sample question banks from `tests/fixtures/`.

Sign in with the admin email and password from `.dev.vars` (the administrator must change the password at first sign-in), or with a teacher or student from `config/seed.local.json`. These files are git-ignored; never commit them.

Local data lives in `.data/local.db` (SQLite) and `.data/files` (uploaded logos). Delete `.data/` for a fresh start, then run `pnpm setup:local` again.

## `package.json` scripts

| Command | What it does |
|---|---|
| `pnpm dev` | `node src/server/node.ts --dev`. One Node process serves Next.js (with hot reload for React code) and the `/api/v1` API on port 3000. Restart it after editing server code. |
| `pnpm build` | Typechecks the server (`tsc -p tsconfig.server.json`), then builds Next.js with webpack. |
| `pnpm start` | `node src/server/node.ts`. Serves the production build on port 8787. Run `pnpm build` first. |
| `pnpm typecheck` | Typechecks server code and browser code. No output means no errors. |
| `pnpm test` | Server tests with Node's built-in test runner (`src/server/**/*.test.ts`, each on a disposable SQLite database), then browser-side unit tests with Vitest (`src/web`). |
| `pnpm setup:local` | `node src/server/cli.ts setup`. Writes `.dev.vars` from `.dev.vars.example` if missing, generates a JWT signing key, applies migrations, creates missing demo users. Never resets existing passwords. |
| `pnpm db:migrate` | Applies pending migrations from `db/migrations/` to the configured SQLite database. Run this after pulling a change that adds a migration (for example `0003_paper_sets_unlimited_codes.sql`). |
| `pnpm cli <command>` | Operations CLI. Commands: `setup`, `migrate`, `keys generate`, `bootstrap-admin`, `seed`, `mail test`, `doctor`, `jobs sweep`, `jobs daily`, `backup`. |
| `pnpm cloudflare:build` | Builds the Cloudflare Worker bundle with OpenNext into `.open-next/`. |
| `pnpm cloudflare:dev` | Runs that Worker locally with Wrangler on port 8788, using local D1/R2 state in `.wrangler/` and log-only mail. |
| `pnpm cloudflare:deploy` | Builds, runs preflight checks, applies D1 migrations, and deploys (`--env production` or `--env dev`; add `--dry-run` to check only). |
| `pnpm cloudflare:preview` | Deploys a branch preview to the `dev` environment. |

Useful CLI examples:

```sh
pnpm cli doctor                         # API and database health
pnpm cli backup --out backup.db         # consistent SQLite snapshot
pnpm cli keys generate --write .dev.vars # rotate the local signing key, keep the previous one
pnpm cli mail test --to someone@example.test
```

## Environment variables

Local values come from `.dev.vars` (created by `pnpm setup:local` from `.dev.vars.example`). Real environment variables override the file. Cloudflare values come from `wrangler.json` (`vars`) and Worker secrets.

| Variable | Default / example | Meaning |
|---|---|---|
| `APP_ENV` | `local` | One of `local`, `test`, `dev`, `production`. `dev` and `production` require HTTPS, secure cookies and a signing key. |
| `PUBLIC_ORIGIN` | derived from the port locally | Origin used in links and emails, e.g. `https://example.workers.dev`. Must be an origin without a path. |
| `LISTEN_ADDR` | `127.0.0.1:8787` (`pnpm start`), port 3000 for `pnpm dev` | Host and port for the Node server. |
| `DATABASE_URL` | `file:.data/local.db` | SQLite file for the Node server. |
| `FILES_DIR` | `.data/files` | Directory for uploaded logos and footer artwork. |
| `JWT_PRIVATE_KEY_CURRENT` | generated by setup | Ed25519 key that signs sign-in tokens. Required when deployed. |
| `JWT_PRIVATE_KEY_PREVIOUS` | empty | The previous key, accepted during rotation. |
| `COOKIE_SECURE` | inferred from `PUBLIC_ORIGIN` | `true` for HTTPS origins. |
| `MIN_SCHEMA_VERSION` | `9` | Startup refuses to run against an older database schema. |
| `SELF_REGISTRATION_ENABLED` | `true` | Whether students can register themselves. |
| `MAIL_MODE` | `log` | `log` keeps mail on the machine (view it at `/api/v1/dev/mailbox`); `smtp` sends real mail. Production requires `smtp`. |
| `MAIL_SENDERS` | empty | JSON array of sender accounts for SMTP. A secret: never commit real values. |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.gmail.com`, `587` locally | SMTP server. Production requires port `465`. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | empty | Optional Cloudflare Turnstile anti-bot check. Set both or neither. |
| `ADMIN_EMAIL`, `ADMIN_DEFAULT_PASSWORD`, `DEV_TEACHER_*`, `DEV_STUDENT_*` | see `.dev.vars.example` | Local demo accounts created by `pnpm setup:local`. Local only. |
| `BOOTSTRAP_ADMINS` / `BOOTSTRAP_USERS` | empty | Cloudflare only: JSON list of accounts the Worker creates once. Remove after use. |

Cloudflare bindings (in `wrangler.json`): `DB` (D1 database), `FILES` (R2 bucket for logos), `ASSETS` (OpenNext static assets).

## Checking your setup

```sh
pnpm typecheck && pnpm test && pnpm build
```

Then open `http://localhost:3000/api/v1/health`. A healthy server returns `"status": "ok"` and `"database": "ok"`.

## Common problems

| Symptom | Fix |
|---|---|
| `Schema version N is older than 9; apply migrations first` | Run `pnpm db:migrate`, or start with a fresh `.data/` directory. |
| Generating a paper with more than five sets fails with a database CHECK error | The database is missing migration `0003_paper_sets_unlimited_codes.sql`. Run `pnpm db:migrate` (local) or deploy again (D1). |
| API changes do not show up | Restart `pnpm dev`; only browser code hot-reloads. |
| `pnpm cloudflare:build` fails on Windows | Run it from WSL with the checkout on the Linux filesystem. |
| Exports show boxes instead of Kannada/Hindi text | Make sure the `@fontsource/noto-sans-*` packages installed (`pnpm install --frozen-lockfile`); the PDF builder loads those fonts. |
