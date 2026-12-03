# Release the Yuva Brigade Question Bank to Cloudflare

This repository deploys one Cloudflare Worker. OpenNext serves the Next.js application and the same Worker handles `/api/v1` using D1 and R2. Deploy to **Workers**, not Pages or a static-site upload.

There are two Cloudflare targets: **`dev`** for pull-request previews, and **`production`** for the live Worker **`qp-platform`** at <https://qp-platform.sonupatel.workers.dev>. `qp-workers-dev` is the existing production **database name**, not an environment. PR previews use a separate D1 database, R2 bucket, and signing key.

## Prepare the Cloudflare account

1. Select the intended Cloudflare account. Enable its `workers.dev` subdomain and R2. Reuse the existing `qp-platform` Worker if it belongs to that account; otherwise create a starter Worker named `qp-platform` so runtime secrets can be added before the first app deployment.
2. Verify the existing resources below in that account. Reuse databases already initialized with the repository's current baseline. On a first installation, apply the baseline to an empty database. It cannot upgrade a database created by the earlier migration chain; back up that data and confirm the intended cutover before changing any database binding.

   | Use | D1 database | R2 bucket |
   |---|---|---|
   | Production | `qp-workers-dev` | `qp-files-workers-dev` |
   | Dev (pull-request previews) | `qp-preview` | `qp-files-preview` |

3. Keep the existing names, database IDs, R2 buckets, and production origin in [`wrangler.json`](../../wrangler.json) for this account. `env.dev` and `env.production.previews` must match; [`wrangler.preview-migrations.jsonc`](../../wrangler.preview-migrations.jsonc) must target the same dev D1 database. The deploy script validates all three before remote migrations.
4. Keep the binding names `DB`, `FILES`, and `ASSETS` and the shared [`db/migrations`](../../db/migrations) directory. The [baseline](../../db/migrations/0001_initial_schema_v9.sql) creates schema **9** and the default settings in one migration; it does not upgrade older databases. Preserve the `/api` and `/api/*` Worker-first asset routes. Production requires `APP_ENV=production`, HTTPS with secure cookies, and `MAIL_MODE=smtp` with `SMTP_PORT=465`.

## Configure runtime secrets and account security

Use **Workers & Pages → qp-platform → Settings → Variables and Secrets → Production**. Keep the existing production secrets there. Add private values as **Secret**, not as plain text, build variables, or repository entries. Use [`.prod.vars.example`](../../.prod.vars.example) for the account and sender lists. Paste the raw JSON array for each list—no variable name, `=`, or enclosing single quotes. Fill the blank secret fields in the dashboard before deploying.

| Secret | When to set it |
|---|---|
| `JWT_PRIVATE_KEY_CURRENT` | Required. Preserve the existing key when updating a live installation. For a new Worker, run `pnpm cli keys generate --out jwt.key` after installing dependencies. Paste the key value, then remove the private file securely. |
| `JWT_PRIVATE_KEY_PREVIOUS` | Optional. Retain the previous key while rotating the current key if existing tokens still need to verify. |
| `MAIL_SENDERS` | Required. A JSON array with `email`, `appPassword`, and `displayName` for each sender. If `username` is omitted, the sender email is the SMTP login. The Worker uses the SMTP host and port configured in `wrangler.json`. |
| `BOOTSTRAP_USERS` | Optional, for initial account creation. A JSON array with `role` (`admin`, `teacher`, or `student`), `email`, `fullName`, and a non-blank temporary `password` per account. |
| `TURNSTILE_SECRET` | Optional. Configure it only together with `TURNSTILE_SITE_KEY`, using a widget for the deployment hostname. |

Use newly issued Gmail app passwords, not account passwords. Revoke any app password that has been shared. Verify delivery to a controlled inbox after deployment; checking the secret name does not test SMTP authentication.

On the first API request after deployment, `BOOTSTRAP_USERS` creates missing accounts without changing or restoring existing ones. Blank passwords, malformed entries, and duplicate emails are skipped with a Worker log warning; a malformed list is ignored. Common and repeated temporary passwords are accepted, but distinct, hard-to-guess ones are recommended. Everyone created by this secret must choose a new password that meets the normal policy at first sign-in. This secret takes precedence over the legacy `BOOTSTRAP_ADMINS` and `BOOTSTRAP_ADMIN` settings. After checking that the accounts exist, remove any legacy bootstrap secrets you no longer use, then delete `BOOTSTRAP_USERS` to avoid retaining temporary passwords. Do not copy local demo accounts into Cloudflare.

There is no application limit on the number of entries, and `[]` is valid. Add entries to the existing list or replace it with just the new accounts; omitting an email does not delete the account. If the list exceeds [Cloudflare's 5 KB per-secret limit](https://developers.cloudflare.com/workers/platform/limits/#environment-variables), save a smaller group, open `/api/v1/health` to trigger bootstrap, verify the accounts, then repeat with the next group.

Passwords are stored as plaintext. Anyone with access to D1, its exports, or recovery copies can read them. Restrict access to those resources. Production defaults to allowing student self-registration. An administrator can override that default under **Settings → Allow student self-registration**; a saved database setting takes precedence over `SELF_REGISTRATION_ENABLED`.

## Deploy

Use **one** production deploy path. Back up D1 and R2 before a production change. The deploy script applies remote migrations before publishing; a code rollback will not undo migrations.

### Deploy manually with Wrangler

Use Linux, macOS, or WSL with the checkout on the Linux filesystem for OpenNext. From the repository root, use Node.js 26 LTS as pinned in [`.nvmrc`](../../.nvmrc) and pnpm 12 as pinned in [`package.json`](../../package.json):

```sh
pnpm install --frozen-lockfile
pnpm exec wrangler login
pnpm exec wrangler whoami
node src/server/deploy.ts --env production --check-only
pnpm cloudflare:deploy --env production --dry-run
pnpm cloudflare:deploy --env production
```

Use `CLOUDFLARE_ACCOUNT_ID` and a scoped `CLOUDFLARE_API_TOKEN` in place of interactive login in noninteractive shells. Confirm the account and hostname before the last command. `--check-only` validates the local profile and prints its origin. `--dry-run` builds and checks the bundle without deploying or applying remote migrations. The live command checks the required Worker secret names, applies pending D1 migrations, and deploys. Do not replace it with a bare `wrangler deploy`.

### Deploy from GitHub with Workers Builds

After provisioning resources and runtime secrets, open the existing `qp-platform` Worker, then **Settings → Build → Connect**. Authorize the intended GitHub repository and use these [Workers Builds settings](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/):

| Setting | Value |
|---|---|
| Production branch | `main` |
| Root directory | Leave blank (repository root) |
| Build command | `pnpm test && pnpm cloudflare:build` |
| Deploy command | `node src/server/deploy.ts --env production` |
| Build variables | No overrides needed. Remove stale `NODE_VERSION` and `PNPM_VERSION` overrides; Workers Builds reads [`.nvmrc`](../../.nvmrc) and [`package.json`](../../package.json). Leave automatic dependency installation enabled. |
| API token | Use a token scoped to the intended account with Workers deploy and D1 write access for migrations; verify access to the configured R2 bindings. The default generated Workers Builds token does not list D1 access. |

Use [`.prod.vars.example`](../../.prod.vars.example) as the checklist for Builds, Production, and Previews Base. Push the prepared configuration to `main` and review the build and deploy logs. If Workers Builds rejects the Worker name, confirm that it is connected to `qp-platform` and that the deploy command selects `production` rather than the top-level local profile. Use the manual Wrangler path if the integration still blocks the release.

Keep GitHub Actions' `PRODUCTION_DEPLOY_ENABLED` unset when using Workers Builds for production. The [CI workflow](../../.github/workflows/ci.yml) validates the `dev` bundle without credentials on pull requests and pushes. Dependency audit findings are advisory and remain visible in the logs; install, test, and build failures still block CI. The separate production job uses the `production` GitHub environment and only runs on a push to `main` when explicitly enabled.

## Enable dev previews for pull requests

1. In `qp-platform` settings, use **Variables and Secrets → Previews Base** to set the existing dev `JWT_PRIVATE_KEY_CURRENT` (or generate a separate key if missing). Do not copy the production signing key, SMTP credentials, or data. If dev needs a sign-in account, use the existing dev accounts or add a temporary dev-only `BOOTSTRAP_ADMINS` secret. Base secret changes affect new previews; review existing previews separately.
2. Enable **Preview Builds** for trusted branches and use `pnpm cloudflare:preview` as the preview command. The command checks the preview signing key, applies pending migrations only to `qp-preview`, then publishes a branch preview. Wrangler targets the parent Worker with `--env production`, but the `previews` block supplies the **dev** settings and bindings; it does not deploy the production Worker.
3. Review migration changes before publishing because dev previews share the dev database and bucket. Do not give untrusted PR code a deployment token with access to the production account; the separate GitHub PR check needs no deployment token.
4. Open the reported preview URL and check `/api/v1/health`. It should report `environment: "dev"`, `status: "ok"`, and `database: "ok"`. Dev uses its own HTTPS request hostname and log-only mail; it does not send email or expose the local mailbox endpoint.

To publish a trusted branch preview manually after `wrangler login`, run `pnpm cloudflare:deploy --env dev`. Add `--dry-run` to bundle without publishing or migrating.

## Verify the release and know how to recover

- Open `/` and `/api/v1/health` on the configured production origin. Health should report `status: "ok"`, `environment: "production"`, `database: "ok"`, and `schemaVersion` at or above `minSchemaVersion`.
- If public student signup is intended, confirm `/api/v1/config` returns `selfRegistrationEnabled: true` and the login page shows **Create a student account**.
- Confirm administrator sign-in, change temporary credentials, and remove bootstrap secrets. Verify a real email flow using a controlled test inbox. With test records, import a workbook using the [question-bank template](../../public/templates/question_bank_template.xlsx), create a paper, and exercise a test session. Verify R2-backed logo upload if your installation uses it.
- If health fails, check the selected account, D1 binding and schema, Worker secrets, and deploy/runtime logs before retrying. A Worker version rollback restores code, not D1 or R2. Roll back only to a version compatible with the current bindings and schema; restore data separately using the recovery point or backup if needed.

For SQLite development, local Worker testing, or source packaging, see [Local and Cloudflare setup](LOCAL_AND_CLOUDFLARE.md).
