# Deploy the Yuva Brigade Question Bank from GitHub

**Goal:** A push to `main` deploys the Next.js app and API to one Cloudflare Worker. A pull request from a trusted branch gets a temporary URL backed by test data. Cloudflare stores the app secrets; GitHub stores the code. No ZIP, Pages project, database password, or separate API deployment is needed.

## 1. Your values and repository status

These values are already in the repository. Use them exactly as shown in the following steps.

| Item | Value |
|---|---|
| Cloudflare `workers.dev` subdomain | `sonupatel` |
| Worker name (`env.workers-dev.name`) | `qp-platform` |
| Live URL (`PUBLIC_ORIGIN`) | `https://qp-platform.sonupatel.workers.dev` |
| Live D1 database | `qp-workers-dev` → `ac65ae2e-9565-4c0c-bc59-4246a63d91fb` |
| Preview D1 database | `qp-preview` → `c53230af-1bbd-49f2-b231-8bdd4f481b69` |
| Live / Preview R2 bucket | `qp-files-workers-dev` / `qp-files-preview` |
| GitHub repository | `Sonupatel15/yuva-brigade-question-bank`, branch `main` |

The following deployment blockers were fixed in this repository. Push all of them. See [FILES_CHANGED.md](FILES_CHANGED.md) for the complete list.

| Problem | Effect before the fix | Fix |
|---|---|---|
| `PASSWORD_HASHING_ENABLED` was `"false"`, which the code rejected in production | The preflight check rejected the deployment, and production startup failed with `Production requires password hashing and SMTP` | Hashing is now **optional** in production. It stays `"false"` by choice; see [section 3.4](#34-turning-password-hashing-on-later) |
| `preview_urls: true`, but `deploy.ts` allowed only `false` | Every deployment failed in preflight | `deploy.ts` accepts `true` for `workers-dev` only |
| `wrangler.json` has only `workers-dev`, but `deploy.ts` required `staging` and `production` too | Every deployment failed with `expected object, received undefined` | Profiles are now optional; missing profiles give a clear error |
| Workflows were in `.github/workflow` (singular) | GitHub ignored them | Moved to `.github/workflows/` |
| CI deployed to production when `PRODUCTION_DEPLOY_ENABLED == 'false'` | Following the guide ("set it to false") would trigger a broken production deployment | Now deploys only when the variable is `'true'` |
| `wrangler.preview-migrations.jsonc` was missing | Preview DB could not be migrated | Added, pinned to `qp-preview` |
| No first administrator | Nobody could sign in on a blank DB | New `BOOTSTRAP_ADMINS` **Cloudflare secret**: a JSON list of admin accounts created at startup, each with its own `mustChangePassword`. The single-admin `BOOTSTRAP_ADMIN` secret still works. No code change or push is needed |
| Mail supported only "email = SMTP login" | Brevo, SendGrid, Resend, and Mailjet could not be used | `MAIL_SENDERS` entries accept an optional `username` |

**Recommended deployment owner:** Cloudflare **Workers Builds** connected to GitHub. Keep GitHub Actions only for checks; leave `PRODUCTION_DEPLOY_ENABLED` unset. Do not enable a second production deployer on `main`.

**No terminal for production.** Everything for production is done in the Cloudflare dashboard and by pushing to GitHub:

| What | Where it comes from |
|---|---|
| Code, non-secret settings (`wrangler.json` vars) | GitHub `main` → Workers Builds |
| Credentials and one-time settings | Cloudflare dashboard → `qp-platform` → **Settings → Variables and Secrets** (type **Secret**). The Worker reads them at runtime; they are never in Git |
| D1 migrations (live) | Applied automatically by the deploy command in every Workers Build |
| D1 migrations (Preview) | Applied automatically by the Preview command (`pnpm cloudflare:preview`) |
| Local development | `.dev.vars` on your PC (copy of `.dev.vars.example`), never committed |

The only command you run is on your own PC, to create the JWT signing key (section 3.2). It runs locally and does not connect to Cloudflare.

## 2. Create the Cloudflare resources

These resources already exist for your account (see section 1). Repeat this section only for a new account.

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/). Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) and confirm that the `workers.dev` subdomain is `sonupatel`. If you change the Worker name or subdomain, update both `env.workers-dev.name` and `PUBLIC_ORIGIN`. The preflight check requires `https://<name>.<subdomain>.workers.dev` with no trailing slash.
2. [D1 SQL Database](https://dash.cloudflare.com/?to=/:account/workers/d1) → **Create database**: `qp-workers-dev` (live) and `qp-preview` (pull requests). Use automatic location, or the `apac` hint if most users are in India. Copy each UUID into `wrangler.json`. Live and Preview must use different UUIDs. Do not upload `.data/local.db`.
3. [R2 Object Storage](https://dash.cloudflare.com/?to=/:account/r2/overview) → **Create bucket**: `qp-files-workers-dev` and `qp-files-preview`. Keep public access disabled. No R2 access keys are needed; the Worker uses the `FILES` binding.

Optional CLI equivalent, not needed if you use the dashboard:

```sh
pnpm exec wrangler d1 create qp-workers-dev
pnpm exec wrangler d1 create qp-preview
pnpm exec wrangler r2 bucket create qp-files-workers-dev
pnpm exec wrangler r2 bucket create qp-files-preview
```

## 3. Configure runtime variables and secrets

### 3.1 Variables (already in `wrangler.json`, `env.workers-dev.vars`)

Deployments use `wrangler.json` as the source of truth for these non-secret values. Change them in Git, not in the dashboard: a **Text** variable added or edited in the dashboard is overwritten or removed by the next deployment. Anything you want to manage in the dashboard must be added as type **Secret** (section 3.2); secrets are kept across deployments.

| Var | Value | Notes |
|---|---|---|
| `APP_ENV` | `production` | Requires HTTPS, secure cookies, and SMTP |
| `PUBLIC_ORIGIN` | `https://qp-platform.sonupatel.workers.dev` | Used in email links |
| `MIN_SCHEMA_VERSION` | `"8"` | Matches `db/migrations/0008_*` |
| `PASSWORD_HASHING_ENABLED` / `PASSWORD_SCHEME` / `PBKDF2_ITERATIONS` | `"false"` / `pbkdf2_sha256` / `"100000"` | Off for now; passwords are stored as plain text in D1 (`plain$...`). Must be exactly `"true"` or `"false"`. See section 3.4 |
| `SELF_REGISTRATION_ENABLED` | `"false"` | Also turn it off in **Admin → Settings**; migration `0002` saves `true` in the database, and the saved value takes precedence |
| `MAIL_MODE` / `SMTP_HOST` / `SMTP_PORT` | `smtp` / `smtp.gmail.com` / `"465"` | Change `SMTP_HOST` if you use another provider (section 3.3). Workers can use only port **465** |
| `TURNSTILE_SITE_KEY` | *(unset)* | Optional. Set it here or as a dashboard secret; `TURNSTILE_SECRET` must then also be set |

### 3.2 Secrets (Cloudflare only, never in Git)

Add every secret in the dashboard: **Workers & Pages → `qp-platform` → Settings → Variables and Secrets → Add**. Set **Type** to **Secret**, enter the **Variable name** exactly as shown, paste the value, and click **Deploy**. The Worker must exist first (section 4.1, step 1). Each save creates a new Worker version with the secret, and later Git deployments keep it.

| Secret name | When | Value |
|---|---|---|
| `JWT_PRIVATE_KEY_CURRENT` | Always | Signing key, format `kid:base64url-seed`. Create it once on your PC with `pnpm cli keys generate --out ../qp-live-jwt.key` (local only; it does not contact Cloudflare), open the file, and paste its single line. Keep it unchanged afterwards; changing it signs everyone out |
| `MAIL_SENDERS` | Always | JSON array of senders (section 3.3) |
| `BOOTSTRAP_ADMINS` | Recommended | JSON list of admin accounts to create (section 3.2.1). Each is created once if no active account has that email; existing accounts are never changed |
| `BOOTSTRAP_ADMIN` | Alternative single-admin setup | `true` creates one admin from `ADMIN_EMAIL`/`ADMIN_DEFAULT_PASSWORD` if no admin exists, with a forced password change. Not needed when you use `BOOTSTRAP_ADMINS` |
| `ADMIN_EMAIL` | Only with `BOOTSTRAP_ADMIN` | Admin sign-in email |
| `ADMIN_DEFAULT_PASSWORD` | Only with `BOOTSTRAP_ADMIN` | Temporary first password, 6–14 characters and not common. You must change it at first sign-in. **Not** a Google password |
| `TURNSTILE_SECRET` (+ `TURNSTILE_SITE_KEY`) | Optional | Only if you use Turnstile; set both |
| `JWT_PRIVATE_KEY_PREVIOUS` | Optional | Previous key during a planned rotation |

The Workers Builds deploy command checks that the required secret **names** exist in Cloudflare before it deploys. It cannot read their values. If one is missing, the build stops with `Add the Worker secret ... in Cloudflare`.

Delete `../qp-live-jwt.key` after you paste it, and keep a copy in a password manager. Never put secret values in `wrangler.json`, Workers Builds **build variables**, `.dev.vars.example`, or GitHub.

#### 3.2.1 Default admin accounts (`BOOTSTRAP_ADMINS`)

Add a secret named `BOOTSTRAP_ADMINS` and paste one line of JSON. Each entry has:

| Field | Required | Meaning |
|---|---|---|
| `email` | Yes | Sign-in email |
| `password` | Yes | Initial password |
| `fullName` | No | Display name (default `Administrator`) |
| `mustChangePassword` | No | `false` = sign in directly with no forced change; `true` (default) = must set a new password at first sign-in |

Format for two admins (replace the placeholders with your values in the dashboard only; never commit them):

```json
[{"email":"<admin-1-email>","password":"<admin-1-password>","fullName":"<Admin 1 name>","mustChangePassword":false},{"email":"<admin-2-email>","password":"<admin-2-password>","fullName":"Administrator","mustChangePassword":false}]
```

How it behaves:

- The accounts are created at Worker startup, after the D1 migrations, as `admin`, `active`, and email-verified. No email is sent.
- An account is created only if **no active account** with that email exists. Changing a password later in the app, or editing the secret, never overwrites an existing account. To reset a password, use **Admin → Users → Temp password**.
- While the secret exists, an admin account that is **deleted** in the app is re-created at the next Worker start. Delete the secret if you do not want that.
- Initial passwords are not checked against the app's password policy. A user who later changes the password must follow the policy: 6–14 characters and not a common password. Patterns such as `Name@123` are on the common-password list, are easy to guess, and are stored as plain text while hashing is off. Use a stronger initial password, or change it after the first sign-in.

**Where each credential lives:**

| Credential | Where it goes | Where it must **not** go |
|---|---|---|
| Sender mailbox App Passwords (16-letter app codes) | Cloudflare → `qp-platform` → Settings → Variables & Secrets → **Production** → secret `MAIL_SENDERS` (JSON, section 3.3) | Any repository file, GitHub secrets, Workers Builds build variables, chat or tickets |
| Sender mailbox **sign-in** passwords (the Google account passwords) | Only your organization's password manager. **The app never uses them**; do not put them in Cloudflare | Anywhere else |
| JWT key, default admin accounts (`BOOTSTRAP_ADMINS`), bootstrap flag | Cloudflare Worker secrets (table above) | Repository |
| Cloudflare API token for Workers Builds | Cloudflare → Settings → Build → API token | Repository |
| The same values for **local** development | `.dev.vars` on your PC (`MAIL_SENDERS='[...]'` in single quotes, `MAIL_MODE=smtp`). It is ignored by Git | Repository |

If an App Password or sign-in password has been shared in plain text (chat, email, documents), revoke it at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) while signed in as that sender, create a new one, and change the account sign-in password.

### 3.3 Mail: choose one SMTP option

The app sends invitation, email verification, and password reset emails over **SMTP with implicit TLS on port 465** (Cloudflare Workers cannot use 25 or 587 STARTTLS). `MAIL_SENDERS` format:

```json
[{ "email": "<from-address>", "username": "<smtp-login, optional>", "appPassword": "<smtp-password-or-key>", "displayName": "Yuva Brigade Question Bank" }]
```

`username` defaults to `email`. Set it only when the provider gives you a separate SMTP login. All senders use the same `SMTP_HOST`.

**Two or more senders (recommended):** list several mailboxes in the array. The app rotates between them (least-recently-used first), respects each sender's daily limit, and if one fails authentication it disables that sender and uses the others. For two Google Workspace senders on your organization domain, with `SMTP_HOST=smtp.gmail.com`:

```json
[
  { "email": "<sender-1>@<your-workspace-domain>", "appPassword": "<sender-1 16-letter app code, no spaces>", "displayName": "Yuva Brigade Question Bank" },
  { "email": "<sender-2>@<your-workspace-domain>", "appPassword": "<sender-2 16-letter app code, no spaces>", "displayName": "Yuva Brigade Question Bank" }
]
```

Google shows the app code in groups such as `abcd efgh ijkl mnop`; enter it as `abcdefghijklmnop`. Paste the whole array as the value of the `MAIL_SENDERS` secret in the dashboard secret field (section 3.2). The App Password name you chose in Google (for example `yuva-brigade-question-bank`) is only a label and is not used by the app.

#### Option A: Gmail App Password (default, free, about 500 emails/day)

1. Use a dedicated Gmail account, for example a new `yuvabrigade.noreply@gmail.com`, rather than your personal one.
2. Turn on **2-Step Verification** at [myaccount.google.com/security](https://myaccount.google.com/security) with a phone number or Google Authenticator. **App Passwords do not appear until 2-Step Verification is on.**
3. Open [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) directly; it is often hidden from the menu. Enter a name such as `qp-platform`, click **Create**, and copy the 16-letter code **without spaces**.
4. Store the secret: `[{"email":"yuvabrigade.noreply@gmail.com","appPassword":"abcdefghijklmnop","displayName":"Yuva Brigade Question Bank"}]`. Keep `SMTP_HOST=smtp.gmail.com`.

**If the page says *"The setting you are looking for is not available for your account"* (the permissions problem):**

| Cause | Fix |
|---|---|
| 2-Step Verification is off or was enabled only minutes ago | Turn it on, sign out and back in, then open the App Passwords link again |
| 2-Step Verification uses **only security keys/passkeys** | Add a phone number or Authenticator as a second step |
| Account is in **Advanced Protection** | App Passwords are blocked; use a different Gmail account or Option B |
| **Google Workspace / school / organization** account (`@yourorg.org`) | The Workspace admin must allow it: **Admin console → Security → Authentication → 2-step verification → Allow users to turn on 2-Step Verification**, and **Security → Less secure apps / App passwords** not blocked. If you are not the admin, use a personal Gmail account or Option B |
| Account is a child or supervised account (Family Link) | Use another account |

#### Option B: Use a transactional email provider (if Gmail is blocked)

Set `SMTP_HOST` in `wrangler.json` (commit and push) and the provider's credentials in `MAIL_SENDERS`. The `email` address must be a **verified sender** in that provider.

| Provider | `SMTP_HOST` | `username` | `appPassword` | Free tier and notes |
|---|---|---|---|---|
| **Brevo** (recommended alternative) | `smtp-relay.brevo.com` | The SMTP login shown in **Brevo → SMTP & API → SMTP** (looks like `xxxx@smtp-brevo.com`) | The **SMTP key** from the same page | Free 300 emails/day; verify a single sender email; no domain needed |
| **Mailjet** | `in-v3.mailjet.com` | API key | Secret key | Free 200 emails/day; verify the sender address |
| **Resend** | `smtp.resend.com` | `resend` | API key (`re_...`) | Free 100 emails/day; **requires a domain you own** (DNS verification) |
| **SendGrid** | `smtp.sendgrid.net` | `apikey` (literal) | API key (`SG...`) | Trial only; verify a single sender |
| **Zoho Mail** | `smtp.zoho.in` (India DC) or `smtp.zoho.com` | Omit (uses `email`) | Zoho app-specific password | SMTP requires a paid Mail Lite plan |

Example (Brevo):

```json
[{"email":"yuvabrigade.noreply@gmail.com","username":"8a1b2c001@smtp-brevo.com","appPassword":"xsmtpsib-...","displayName":"Yuva Brigade Question Bank"}]
```

Not usable: Outlook/Hotmail (port 587 only, basic auth disabled), Cloudflare Email Routing `send_email` (sends only to verified destination addresses, not to arbitrary users), and a Google API key or OAuth client (the code uses SMTP username/password).

#### Option C: Use the app without working email

`MAIL_SENDERS` must exist for deployment, but day-to-day use does not depend on email delivery. In **Admin → Users → Create user**, keep **"Set a temporary password instead of emailing an invitation"** checked (or use the **Temp password** button on an existing user) and share the password in person. Emailed invitations, email verification, and "Forgot password" will not reach users until a working sender is configured. Check **Admin → Email senders** (`/admin/mail-senders`) for each sender's status and last error.

### 3.4 Turning password hashing on later

Hashing is off by your choice (`PASSWORD_HASHING_ENABLED: "false"`), so passwords are stored in D1 as plain text (`plain$<password>`). Anyone with D1 access, a D1 export, or a database backup can read them. Keep D1 access limited to administrators until you enable hashing.

To enable it:

1. In `wrangler.json` → `env.workers-dev.vars`, set `"PASSWORD_HASHING_ENABLED": "true"` (keep `PASSWORD_SCHEME: "pbkdf2_sha256"`; it is the scheme suited to Workers CPU limits). Commit and push; Workers Builds deploys it.
2. Existing passwords keep working. Each user's plain password is converted to a hash automatically at their next successful sign-in. New and changed passwords are hashed immediately.
3. Accounts that never sign in again stay plain. For those, issue a new temporary password from **Admin → Users → Temp password**, or delete unused accounts. (`pnpm cli passwords migrate` works only on the local SQLite database, not on D1.)
4. `/api/v1/health` then reports `password_hashing=true`.

Do not switch it back to `"false"` after enabling it. Existing hashes keep working, but new passwords would be stored in plain text again.

## 4. Connect GitHub and automate live deploys

### 4.1 First deployment from the dashboard (one time, no terminal)

1. **Create the Worker:** [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) → **Create** → **Workers** → **Start with Hello World** → name it exactly `qp-platform` → **Deploy**. This creates a placeholder at `https://qp-platform.sonupatel.workers.dev`; the first build replaces it.
2. **Add the secrets** from section 3.2 to `qp-platform`: `JWT_PRIVATE_KEY_CURRENT`, `MAIL_SENDERS`, and `BOOTSTRAP_ADMINS` (default admin accounts).
3. **Create the build API token** (4.2) and **connect the repository** (4.3). Saving the build settings starts the first build. You can also start one with **Deployments → Builds → Retry build**, or by pushing to `main`.
4. The deploy command checks the config and secret names, applies the D1 migrations to `qp-workers-dev`, and deploys. Follow progress in **Deployments → Builds → View build**.

Building locally is not needed. If you do, use WSL, Linux, or macOS; OpenNext does not support native Windows builds. Do not run `pnpm setup:local` for Cloudflare.

### 4.2 Create the Workers Builds API token (permissions)

The token created automatically does not include **D1 Edit**, and `deploy.ts` needs that permission to apply migrations. Create a custom token:

1. Go to [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token** → **Create Custom Token** → **Get started**.
2. Name: `qp-platform-workers-builds`.
3. **Permissions** (click **+ Add more** for each row):

   | Scope | Permission | Level |
   |---|---|---|
   | Account | Workers Scripts | **Edit** |
   | Account | D1 | **Edit** |
   | Account | Account Settings | Read |
   | Account | Workers Tail | Read (optional; used for logs) |
   | User | User Details | Read |
   | User | Memberships | Read |

4. **Account Resources:** *Include → Specific account →* your account (not "All accounts").
5. **Zone Resources:** not needed for `workers.dev`. Add *Zone → Workers Routes → Edit* only later for a custom domain.
6. **Continue to summary → Create Token** and copy it once. Do not use the Global API Key.

If a permission is missing from the list, you are not an account **Super Administrator** or **Administrator**. Ask the account owner to create the token or to grant you that role under **Manage Account → Members**.

### 4.3 Connect the repository

1. **Workers & Pages → `qp-platform` → Settings → Build → Connect** → GitHub. Install the [Cloudflare Workers & Pages GitHub App](https://github.com/apps/cloudflare-workers-and-pages) with **Only select repositories → `Sonupatel15/yuva-brigade-question-bank`**. The repository owner (`Sonupatel15`) must approve the installation.
2. Build settings:

   | Field | Value |
   |---|---|
   | Production branch | `main` |
   | Root directory | *(blank)* |
   | Build command | `pnpm test && pnpm cloudflare:build` |
   | Deploy command | `node src/server/deploy.ts --env workers-dev` |
   | Build variables | `NODE_VERSION` = `22.22.0` (no secrets here) |
   | API token | The custom token from 4.2 |

   Do not use bare `wrangler deploy` (it skips migrations and checks) or `pnpm cloudflare:deploy` (it builds twice) as the deploy command.
3. **GitHub → Settings → Secrets and variables → Actions → Variables:** leave `PRODUCTION_DEPLOY_ENABLED` **unset**. CI then only runs tests and a dry run. The `production` and `deploy-staging` jobs target custom-domain profiles that are not configured, so do not enable them.

## 5. Turn on temporary pull request URLs

`wrangler.json` already has `preview_urls: true` and a `previews` block using `qp-preview` and `qp-files-preview`, `APP_ENV=staging`, and mock mail.

1. The Preview DB `qp-preview` is migrated automatically. The Preview command below applies `db/migrations` through `wrangler.preview-migrations.jsonc` before creating each Preview. Because a pull request's new migrations run against this **shared** test database, review migration files in PRs before Preview Builds run them. Never point that file at the live UUID.
2. Set a **different** JWT key for Previews in the dashboard: **`qp-platform` → Settings → Variables and Secrets → Previews Base → Add → Secret** `JWT_PRIVATE_KEY_CURRENT`. Generate a second key locally as in 3.2. Never reuse the live key. For a Preview admin, add `BOOTSTRAP_ADMIN` = `true`, `ADMIN_EMAIL`, and `ADMIN_DEFAULT_PASSWORD` as **Previews Base** secrets, then delete them after use.
3. **Settings → Build → Branch control:** enable **Preview Builds** and set **Preview command** to `pnpm cloudflare:preview`. If prompted, complete **Set up Worker Previews**.
4. Protect Previews with [Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) for reviewers only. Build only trusted branches, never fork PRs with deployment tokens. Preview URL: `https://<branch>-qp-platform.sonupatel.workers.dev`.

Previews use mock mail, so emails are not sent and email links point to `https://preview.example.test`.

## 6. Post-deploy checks and first sign-in

1. Open `https://qp-platform.sonupatel.workers.dev/api/v1/health`. Expected: `status=ok`, `database=ok`, `schemaVersion >= minSchemaVersion`, and `password_hashing=false` (until you enable it).
2. Sign in with an account from `BOOTSTRAP_ADMINS`. Accounts with `mustChangePassword: false` open the app directly. If you used the single-admin `BOOTSTRAP_ADMIN` path instead, sign in with `ADMIN_EMAIL`/`ADMIN_DEFAULT_PASSWORD` and set a new password.
3. **Admin → Settings:** turn off self-registration. Test mail: in **Admin → Users → Create user**, uncheck the temporary-password option to send an invitation to a test mailbox you own. Confirm that it arrives and the link opens `https://qp-platform.sonupatel.workers.dev`. If it does not arrive, check **Admin → Email senders** for the sender status, outbox counts, and last error.
4. If you used `BOOTSTRAP_ADMIN`, delete the `BOOTSTRAP_ADMIN`, `ADMIN_DEFAULT_PASSWORD`, and `ADMIN_EMAIL` secrets in the dashboard (**`qp-platform` → Settings → Variables and Secrets**). Keeping `BOOTSTRAP_ADMINS` is safe because it never overwrites accounts. Delete it if you do not want deleted admins to be re-created. No push or terminal command is needed.

| Symptom | Check first |
|---|---|
| `Production requires SMTP` (503) | `MAIL_MODE="smtp"` and a valid `MAIL_SENDERS` secret |
| `MAIL_SENDERS must be a JSON list ...` | The secret must be valid JSON in one line with `[` `]` and straight quotes |
| `Add the Worker secret ... in Cloudflare` during the build | Add the named secret to `qp-platform` under Production, not Previews, then **Retry build** |
| `Cannot read the secrets of Worker qp-platform` | Create the Worker first (4.1 step 1), and check that the build token is for the correct account |
| `BOOTSTRAP_ADMINS must be a JSON list ...` (503) | The secret must be one line of valid JSON with `[` `]`, straight quotes, and `email` and `password` in each entry |
| `BOOTSTRAP_ADMIN requires a valid ADMIN_EMAIL ...` | Add the `ADMIN_EMAIL` and `ADMIN_DEFAULT_PASSWORD` secrets, or delete the `BOOTSTRAP_ADMIN` secret |
| Build cannot apply migrations / `Authentication error [code: 10000]` | Token from 4.2 has **D1 Edit** on the correct account |
| Sender shows *SMTP authentication failed* and is disabled | Wrong App Password or `username`. Fix the `MAIL_SENDERS` secret, then re-enable the sender with **Enable** / **Clear error** in **Admin → Email senders** (it is not re-enabled automatically) |
| Mail queued but never delivered | `SMTP_HOST` matches the provider, port 465, sender verified at the provider, spam folder |
| No Actions in GitHub | Folder must be `.github/workflows/` |
| No Preview URL | Preview Builds enabled, Preview command is `pnpm cloudflare:preview` |

**References:** [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/) · [Preview settings](https://developers.cloudflare.com/workers/previews/configuration/) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) · [Workers TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) · [Google App Passwords](https://support.google.com/accounts/answer/185833) · [Brevo SMTP](https://help.brevo.com/hc/en-us/articles/7924908994450)
