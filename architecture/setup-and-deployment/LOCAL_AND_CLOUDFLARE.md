# Local and Cloudflare commands

## Local (bash)
```bash
cd apps/api
go mod tidy
go run ./cmd/qpctl setup local && go run ./cmd/qpctl migrate --env local && go run ./cmd/qpctl seed --env local
go run ./cmd/server                       # :8787
pnpm install && pnpm dev:web              # :5173 (from repo root)
```

## Local (Windows PowerShell)
```powershell
cd apps\api
go mod tidy
go run .\cmd\qpctl setup local; go run .\cmd\qpctl migrate --env local; go run .\cmd\qpctl seed --env local
go run .\cmd\server
# new window, repo root:
pnpm install; pnpm dev:web
```

Reset the local database: stop the server, delete `apps/api/.data`, run migrate + seed again.

## Useful qpctl commands
| Command | Purpose |
|---|---|
| `qpctl keys generate --write .dev.vars` | rotate the local JWT key (old key kept as PREVIOUS) |
| `qpctl keys generate --out jwt.key` | key file for `wrangler secret put ... < jwt.key` |
| `qpctl test-data reset --env local` | reload the 120 practice rows |
| `qpctl jobs sweep / daily --env local` | run the cron jobs once |
| `qpctl export --env local --out ./export` | JSON Lines export with manifest and checksums |
| `qpctl doctor --env staging` | configuration checklist |

## Cloudflare (staging)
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
On Workers, SMTP uses port 465 (implicit TLS) until M0 confirms STARTTLS over sockets.

## Rollback
1. Code: `npx wrangler rollback --env production`.
2. Schema (additive migration): `npx wrangler d1 execute qp-prod --remote --file ../../db/rollbacks/NNNN_*.down.sql`.
3. Data: `npx wrangler d1 time-travel restore qp-prod --timestamp=<recorded>` (last resort).
