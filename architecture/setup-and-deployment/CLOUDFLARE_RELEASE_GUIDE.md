# Deploy the Yuva Brigade Question Bank from GitHub

**Goal:** A push to `main` deploys the Next.js app and API to one Cloudflare Worker. A pull request from a trusted branch gets a temporary URL backed by test data. Cloudflare stores the app secrets; GitHub stores the code. No ZIP, Pages project, database password, or separate API deployment is needed.

## 1. What is on GitHub now

Reviewed [public `main` at `71fca48`](https://github.com/Sonupatel15/yuva-brigade-question-bank/tree/71fca487784009d2542cf2e19addde8675ed8ae9). The root contains the Next.js app, OpenNext adapter, custom Worker, pnpm lockfile, and eight SQLite/D1 migrations. The current [Wrangler file](https://github.com/Sonupatel15/yuva-brigade-question-bank/blob/71fca487784009d2542cf2e19addde8675ed8ae9/wrangler.json) still has placeholder HTTPS origins and all-zero D1 IDs. It has no Preview bindings and explicitly disables Preview URLs. GitHub reported **zero registered Actions workflows**: the two YAML files on `main` are under `.github/workflow` (singular). The local copy uses `.github/workflows` (plural); ensure the corrected paths are pushed. Do not copy the workflow wholesale from `feature/ui-enhacement`: it still references the removed Go and split-app build.

**Recommended deployment owner:** Cloudflare **Workers Builds** connected to GitHub. Keep GitHub Actions for checks; leave `PRODUCTION_DEPLOY_ENABLED` unset or `false`. Do not enable a second production deployer on `main`.

## 2. Create the Cloudflare resources

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/) and select the target account. Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) and enable the account's `workers.dev` subdomain if it is not already enabled. Record the subdomain Cloudflare shows. The current live Worker name in `env.workers-dev` is `qp-platform`, so its URL is `https://qp-platform.<account-subdomain>.workers.dev`. Do not substitute `qp-platform-local` (that is the local profile). If you choose a different Worker name, update both the profile name and `PUBLIC_ORIGIN`.
2. Open [D1 SQL Database](https://dash.cloudflare.com/?to=/:account/workers/d1) → **Create database**. Create the following databases in the same account as the Worker:

   | Field | Live app | Pull requests |
   |---|---|---|
   | Name | `qp-workers-dev` | `qp-preview` |
   | Data location | Automatic, or an optional Asia-Pacific (`apac`) hint if most writes are from Asia | Same as live for comparable tests |
   | Jurisdiction | Leave at default unless your organization requires a specific supported jurisdiction | Follow the same policy; use fake data |
   | After creation | Copy the database UUID into `env.workers-dev.d1_databases[0].database_id` | Copy its **different** UUID into the Preview configuration and migration file in section 5 |

   A location hint is not a data residency guarantee. Jurisdiction is set at creation; confirm any student-data residency requirement first. D1 has a dashboard page and a UUID, not a public database URL to enter into the app. In the Worker, use the binding name **`DB`** and the migration directory **`db/migrations`**. Do not upload `.data/local.db`.
3. Open [R2 Object Storage](https://dash.cloudflare.com/?to=/:account/r2/overview) → **Create bucket**. Create `qp-files-workers-dev` for live and `qp-files-preview` for PRs. Use the default location unless your organization requires otherwise. Keep public bucket access disabled. The Worker reads the bucket through the **`FILES`** binding; no R2 S3 access key, secret key, or public bucket URL is needed.

Optional CLI equivalents after `pnpm exec wrangler login`:

```sh
pnpm exec wrangler d1 create qp-workers-dev
pnpm exec wrangler d1 create qp-preview
pnpm exec wrangler r2 bucket create qp-files-workers-dev
pnpm exec wrangler r2 bucket create qp-files-preview
```

## 3. Configure runtime variables and secrets

Set **non-secret, reproducible** values in the selected `env.workers-dev` profile in `wrangler.json`. Deploys take this file as the source of truth for vars and bindings, so do not rely on dashboard-only edits to those fields.

| Wrangler field or var | Live value |
|---|---|
| `name`, `workers_dev`, `PUBLIC_ORIGIN` | `qp-platform`, `true`, exact HTTPS Worker URL without a trailing slash |
| `d1_databases[0]`, `r2_buckets[0]` | `DB` → `qp-workers-dev` and its real UUID; `FILES` → `qp-files-workers-dev` |
| Static assets | Keep `ASSETS` pointing to `.open-next/assets`; keep API paths Worker-first |
| `APP_ENV`, `MIN_SCHEMA_VERSION` | `production`, `"8"` for this revision |
| `PASSWORD_HASHING_ENABLED`, `PASSWORD_SCHEME`, `PBKDF2_ITERATIONS` | `"true"`, `pbkdf2_sha256`, `"100000"`; leave secure cookies enabled |
| `MAIL_MODE`, `SMTP_HOST`, `SMTP_PORT` | `smtp`, `smtp.gmail.com`, `"465"` (implicit TLS) |
| `SELF_REGISTRATION_ENABLED` | Set `"false"` for launch. **Also turn it off in the app's Admin Settings:** migration `0002` seeds a database value of `true`, and the saved value overrides the environment default. Keep the Worker behind an access restriction during initial setup if public signups must be prevented from the first request. Verify the public config afterward. |
| `BOOTSTRAP_ADMIN`, `ADMIN_EMAIL` | Only for a blank live DB: `"true"` and an administrator mailbox. This repository is public, so use an organizational alias you are willing to publish, not a private personal email. After first sign-in and password change, remove the bootstrap settings and redeploy. |
| `TURNSTILE_SITE_KEY` | Optional public site key. Create a widget at [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile), allow the hostnames where you will actually use it, and pair the site key with the runtime secret below. Leave both unset if Turnstile is not used. |

Configure these values as **secrets** under **Workers & Pages → `qp-platform` → Settings → Variables & Secrets → Production**. For the first setup, the CLI commands below also work; Wrangler can prompt to create a draft Worker if it does not exist. Confirm the account and name.

| Exact name | Value and how to obtain it |
|---|---|
| `JWT_PRIVATE_KEY_CURRENT` | **Required.** Generate a private Ed25519 key with `pnpm cli keys generate --out ../qp-live-jwt.key` from the repository root. Paste the generated `kid:base64url-seed` value into the secret field. Never copy a local or Preview key. Retain the existing live key when redeploying an existing instance. |
| `MAIL_SENDERS` | **Required.** A JSON array of sender credentials, described below. Put the entire array in one encrypted Worker secret. |
| `ADMIN_DEFAULT_PASSWORD` | **Temporary, first setup only.** A unique initial admin password that meets the app's password policy (6–14 characters, not a common password). This is not a Gmail password. Delete this secret after the bootstrap flag has been removed and the replacement version has deployed. |
| `TURNSTILE_SECRET` | Optional private key from the Turnstile widget. Must be paired with `TURNSTILE_SITE_KEY` for live. |
| `JWT_PRIVATE_KEY_PREVIOUS` | Optional. A previous live signing key during planned rotation. Do not put fresh keys in both slots. |

### Gmail: use an App Password, not a Google API key

Use a dedicated sender mailbox. Enable [Google 2-Step Verification](https://myaccount.google.com/security), then go to [Google App Passwords](https://myaccount.google.com/apppasswords). Create an App Password for this Worker. Paste the passcode, without the display spaces, into `appPassword` below. Use the sender's full Gmail or Google Workspace address. The `displayName` is optional and is shown to recipients. This code uses SMTP username/App Password authentication, not the Gmail API, OAuth client credentials, or your regular Google sign-in password.

```json
[
  {
    "email": "your-sender@gmail.com",
    "appPassword": "<GOOGLE_APP_PASSWORD_WITHOUT_SPACES>",
    "displayName": "Yuva Brigade Question Bank"
  }
]
```

If App Passwords are unavailable due to Google Workspace policy, Advanced Protection, or the account's 2-Step Verification setup, use an approved SMTP provider that supports implicit TLS on port 465 with username/password credentials, or implement an OAuth/email API transport. An API key alone will not make the current Gmail SMTP flow work. Verify actual delivery with an invitation or password reset to a test mailbox before using live accounts.

```sh
pnpm exec wrangler secret put JWT_PRIVATE_KEY_CURRENT --env workers-dev
pnpm exec wrangler secret put MAIL_SENDERS --env workers-dev
# Only for first bootstrap:
pnpm exec wrangler secret put ADMIN_DEFAULT_PASSWORD --env workers-dev
```

Supply values through prompts or stdin. Remove the temporary key file once stored securely. Never put actual secret values in GitHub files, `wrangler.json`, Cloudflare **Build** settings, `.dev.vars.example`, or an archive.

## 4. Connect GitHub and automate live deploys

1. Push the `wrangler.json` edits from sections 2–3 and, if you want CI checks, the corrected `.github/workflows` paths to GitHub. From a clean checkout with Node 22.18+ and pnpm 10, use WSL/Linux or macOS for the one-time setup:

   ```sh
   pnpm install --frozen-lockfile
   pnpm exec wrangler login
   pnpm exec wrangler whoami
   node src/server/deploy.ts --env workers-dev --check-only
   pnpm cloudflare:deploy --env workers-dev --dry-run
   pnpm cloudflare:deploy --env workers-dev
   ```

   Set the live secrets first as described in section 3. The final command creates/updates the selected Worker and applies the remote migrations. For an existing DB, take a recovery copy before running it. Do not run `pnpm setup:local` for Cloudflare. Then complete first-login checks in section 6 so the build pipeline starts with the bootstrap settings removed.
2. In [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), open the existing `qp-platform` Worker → **Settings → Build** → connect the Git repository. Install and authorize the [Cloudflare Workers & Pages GitHub App](https://github.com/apps/cloudflare-workers-and-pages) with **Only select repositories → `Sonupatel15/yuva-brigade-question-bank`**. A GitHub user token is not needed for this integration. The repository owner (or organization's authorized GitHub App manager) must grant the installation access; the person connecting it must also authorize their GitHub account.
3. Set the build fields as follows. Keep Preview Builds off initially; section 5 enables them after isolation is configured.

   | Workers Builds field | Value |
   |---|---|
   | Repository / root / production branch | `Sonupatel15/yuva-brigade-question-bank` / leave root blank (repository root) / `main` |
   | Build command | `pnpm test && pnpm cloudflare:build` |
   | Deploy command | `node src/server/deploy.ts --env workers-dev` |
   | Build variables | Set `NODE_VERSION` to a supported Node 22 release at or above 22.18 (for example `22.22.0`). `package.json` already pins pnpm `10.0.0`; keep the lockfile. No runtime secrets in this section. |
   | Build API token | In Cloudflare Build settings, select a **custom user API token** with the permissions below. The autogenerated token does not list D1 write, which this deploy command requires. |

   The deploy command runs the repo's preflight against the built bundle, checks secret names, applies remote D1 migrations, and only then deploys. Do not substitute bare `wrangler deploy` or rerun `pnpm cloudflare:deploy` as the dashboard deploy command; the former skips migrations and checks, and the latter rebuilds.
4. **Permissions:** Create the token at [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens) and scope it to the target account. Grant **Workers Scripts: Write** (often shown as **Edit**) for script deployment and secret management, plus **D1: Write** for applying migrations. Scope to the intended Worker/database if the token UI and operations support resource-level access. If account discovery requires it, add only **Account Settings: Read** and the read-only identity/membership scopes required by the connection. For custom-domain attachment or routing changes, grant **Workers Routes: Write** only for the affected zone. Workers Builds supports user tokens; do not use a Global API Key. Binding a pre-existing R2 bucket does not require R2 write access for the deploy token. Use an owner/provisioning identity separately to create D1, R2, and the initial Worker if the deployment token cannot create them.
5. **GitHub settings:** Keep `PRODUCTION_DEPLOY_ENABLED` unset or `false` under **Settings → Secrets and variables → Actions → Variables** when using Workers Builds for production. A normal CI-check-only job needs `GITHUB_TOKEN` with `contents: read`. Only if you instead choose the repo's **GitHub Actions deployer**: set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` under **Settings → Environments → `production` or `staging` → Environment secrets**. Those existing jobs target `--env production` or `--env staging`, which require real custom domains and their own bindings. To use the Actions deployer for `workers-dev`, change the deploy and health-check steps to `--env workers-dev`, and do not also enable Workers Builds production deploys. Restrict production to `main` and add a reviewer where supported.

## 5. Turn on temporary pull request URLs

Use **Worker Previews**, not `wrangler versions upload`. Version URLs do not isolate data or bindings. A Preview gets a branch URL and a unique deployment URL; branches using the same D1 UUID or R2 bucket still share that test data.

1. In `wrangler.json`, change only `env.workers-dev.preview_urls` to `true`. Add a `previews` object **inside `env.workers-dev`**, alongside `vars`, `d1_databases`, and `r2_buckets`. Do not paste credentials into it. Example object (replace the test UUID):

   ```json
   {
     "vars": {
       "APP_ENV": "staging",
       "PUBLIC_ORIGIN": "https://preview.example.test",
       "COOKIE_SECURE": "true",
       "MIN_SCHEMA_VERSION": "8",
       "PASSWORD_HASHING_ENABLED": "true",
       "PASSWORD_SCHEME": "pbkdf2_sha256",
       "PBKDF2_ITERATIONS": "100000",
       "SELF_REGISTRATION_ENABLED": "false",
       "MAIL_MODE": "log"
     },
     "d1_databases": [
       { "binding": "DB", "database_name": "qp-preview", "database_id": "<PREVIEW_D1_UUID>", "migrations_dir": "db/migrations" }
     ],
     "r2_buckets": [
       { "binding": "FILES", "bucket_name": "qp-files-preview" }
     ]
   }
   ```

   `APP_ENV=staging` keeps the public developer mailbox disabled. The placeholder origin is a non-production fallback: same-origin requests already pass the API's request-origin check, but email links use `PUBLIC_ORIGIN`. With mock mail, do not use this configuration to test email delivery or emailed links. Keep Turnstile off on previews unless you have a separate widget configured for the preview hosts.
2. In `src/server/deploy.ts`, change the `profile` schema from `preview_urls: z.literal(false)` to `preview_urls: z.boolean()`. To keep custom-domain targets closed under the current policy, add `if (name !== "workers-dev" && current.preview_urls) throw new Error("Enable preview URLs only for workers-dev");` immediately after `const current = env[name];`. Otherwise, the live deployment preflight rejects the Preview switch before contacting Cloudflare. Do not remove the other preflight checks.
3. Add a root file named `wrangler.preview-migrations.jsonc`. It must refer to the **same test DB** as `previews.d1_databases`. Example:

   ```jsonc
   {
     "d1_databases": [
       { "binding": "PREVIEW_DB", "database_name": "qp-preview", "database_id": "<PREVIEW_D1_UUID>", "migrations_dir": "db/migrations" }
     ]
   }
   ```

   Apply these migrations from an authorized shell before the first Preview, then rerun for reviewed schema changes:

   ```sh
   pnpm exec wrangler d1 migrations apply PREVIEW_DB --remote --config wrangler.preview-migrations.jsonc
   ```

   Do not automatically run arbitrary PR migrations against a shared DB. If a PR needs incompatible or destructive changes, use a dedicated test DB and match both config files. Turn off self-registration in the Preview DB through Admin Settings, too; the same database setting overrides the env default.
4. Set a **different** `JWT_PRIVATE_KEY_CURRENT` in the Worker's **Settings → Variables & Secrets → Previews Base**, or via `pnpm exec wrangler preview base-config secret put JWT_PRIVATE_KEY_CURRENT --env workers-dev`. Do not import production secrets. A Preview in `staging` mode needs its own key even though it uses mock mail and does not need `MAIL_SENDERS`. To create the first test administrator, use `BOOTSTRAP_ADMIN` and a test `ADMIN_EMAIL` in Preview vars and a **Preview-only** `ADMIN_DEFAULT_PASSWORD` secret; remove the bootstrap flag and secret after initialization. Base secret changes apply to new Previews, not existing ones; rotate or delete old Preview secrets separately.
5. Push the reviewed Preview config and redeploy the Worker so its `workers.dev` Preview host is enabled. In **Settings → Build → Branch control**, enable **Preview Builds** and set **Preview command** to `pnpm exec wrangler preview --env workers-dev`. If an existing Worker shows **Set up Worker Previews**, complete that setup before enabling. Do not put Cron Triggers or production routes inside `previews`; the existing scheduled jobs are not invoked by Previews.
6. Enable [Cloudflare Access for Previews only](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) and allow just your reviewers. Only build trusted repository branches. Do not run fork PR code with deployment tokens, use `pull_request_target` to run a fork's code, or expose production bindings to previews. Because the repo is public, assume a preview URL may be visible in the PR comment. Open an internal PR and look for the Cloudflare check/comment or the Worker's **Previews** tab. Expected branch URL pattern: `https://<preview-name>-qp-platform.<account-subdomain>.workers.dev`. Later pushes update the branch URL; deployment-specific URLs are separate. Remove stale previews in the dashboard when they are no longer needed.

## 6. Required file changes and post-deploy checks

| File in the pushed repo | What to change |
|---|---|
| `.github/workflow/ci.yml` and `.github/workflow/deploy-staging.yml` | Move to `.github/workflows/` and push if you want GitHub Actions recognized. Keep the current Next.js/pnpm workflow contents, not the old Go workflow from the feature branch. |
| `wrangler.json` | Replace live placeholders; keep `DB`, `FILES`, and `ASSETS`; add the dedicated Preview configuration and enable `preview_urls` for `workers-dev` if you want PR URLs. |
| `src/server/deploy.ts` | Accept the `workers-dev` Preview flag as shown in section 5. No change needed for a live-only rollout with Preview URLs disabled. |
| `wrangler.preview-migrations.jsonc` | Add only for PR previews. Pin it to the non-production DB, never the live UUID. |
| `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.dev.vars.example` | No changes needed for this plan. Keep pnpm and the lockfile; the vars example is local only. Do not hand-edit previously applied SQL migrations. |

Open the exact live URL shown in Cloudflare and check `/api/v1/health`: `status=ok`, `database=ok`, schema version at least the minimum, and `password_hashing=true`. Sign in with the live bootstrap admin, change the password, turn off self-registration as appropriate, redeploy without the bootstrap flag, and delete the temporary secret. Verify an email arrives and its link opens the live HTTPS host. On a PR URL, check the page and API separately and verify it never displays live records.

| Symptom | Check first |
|---|---|
| GitHub Actions tab has no workflows | `.github/workflows/` spelling on the pushed branch |
| `Configure a bare HTTPS PUBLIC_ORIGIN` or invalid D1 ID | `env.workers-dev` has the real hostname and UUID, with no trailing slash on the origin |
| Build token cannot apply migrations | Correct account and D1 write permission; distinguish the build token from Worker runtime secrets |
| No Preview URL in PR comment | Preview Builds enabled, `preview_urls=true`, a Preview host enabled, and the command uses `wrangler preview` |
| Preview homepage opens but API fails | Test `DB`/`FILES` bindings, schema migration status, and a Preview-specific JWT secret |
| Recovery messages not received | Gmail App Password and sender address, port 465, outbox status, and actual target mailbox; health alone does not test SMTP |

**Official references:** [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) · [Workers permissions](https://developers.cloudflare.com/workers/authorization/workers/) · [D1 setup](https://developers.cloudflare.com/d1/get-started/) · [D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/) · [Preview settings and secrets](https://developers.cloudflare.com/workers/previews/configuration/) · [Preview resources and migrations](https://developers.cloudflare.com/workers/previews/resources/#d1-migrations) · [Google App Passwords](https://support.google.com/accounts/answer/185833) · [Google Workspace SMTP settings](https://support.google.com/a/answer/176600)
