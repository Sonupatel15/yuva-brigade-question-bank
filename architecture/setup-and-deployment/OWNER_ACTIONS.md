# Owner actions checklist

Status values: NOT_STARTED, WAITING_FOR_OWNER, CONFIGURED, VERIFIED. `qpctl doctor --env <env>` re-checks
what it can and writes `config/setup-status.json`. Never paste passwords or keys into chat, code or docs.

| # | Action | Status |
|---|---|---|
| 1 | Install Go 1.27+, Node 22+, pnpm; run the README quick start locally | WAITING_FOR_OWNER |
| 2 | Decide the domain name (open question 1) | WAITING_FOR_OWNER |
| 3 | Cloudflare account; API token with: Workers Scripts Edit, D1 Edit, Workers R2 Storage Edit, Account Settings Read, (Zone) Workers Routes Edit, User Details Read | WAITING_FOR_OWNER |
| 4 | GitHub environment secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | WAITING_FOR_OWNER |
| 5 | `npx wrangler d1 create qp-staging` -> paste id into `apps/api/wrangler.toml` | NOT_STARTED |
| 6 | Enable R2, create `qp-files-staging` | NOT_STARTED |
| 7 | Turnstile widget for the staging hostname -> site key in wrangler.toml, secret as Worker secret | NOT_STARTED |
| 8 | **M0 spike**: `cd apps/api && npx wrangler dev --env staging`; confirm the Wasm build, D1, login, 100-row import chunk and paper generation stay within CPU limits; record Free/Paid decision in ADR-0001 | NOT_STARTED |
| 9 | `npx wrangler d1 migrations apply qp-staging --remote --env staging` | NOT_STARTED |
| 10 | Secrets: `go run ./cmd/qpctl keys generate --out jwt.key` then `npx wrangler secret put JWT_PRIVATE_KEY_CURRENT --env staging < jwt.key` and delete the file; also `ADMIN_DEFAULT_PASSWORD`, `TURNSTILE_SECRET`, `MAIL_SENDERS` | NOT_STARTED |
| 11 | Google Workspace: 2-Step Verification + **app password** per sender mailbox (account passwords will not work; change the passwords that were shared earlier) | WAITING_FOR_OWNER |
| 12 | Deploy API then web (`npx wrangler deploy --env staging` in apps/api, then apps/web after `pnpm build:web`); add routes | NOT_STARTED |
| 13 | Create `apps/api/.staging.vars` with ADMIN_EMAIL and ADMIN_DEFAULT_PASSWORD; `go run ./cmd/qpctl bootstrap-admin --env staging`; `go run ./cmd/qpctl mail test --env staging --to <you>` | NOT_STARTED |
| 14 | Smoke test on staging: login, change password, logo, import sample, generate, export, short session | NOT_STARTED |
| 15 | Before real students: `PASSWORD_HASHING_ENABLED=true`, redeploy, `qpctl passwords migrate --env <env>` | WAITING_FOR_OWNER |
| 16 | Production: repeat 5-14 with `qp-prod` after staging passes (not authorised by the spec until then) | NOT_STARTED |

Open questions from the spec still waiting for answers: domain; setter subject scoping; who the managers are;
app passwords vs SMTP relay; max password length 14 vs 64; draft retention (default 14 days, now editable in Settings).
