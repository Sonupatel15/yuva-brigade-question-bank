# Question Paper Generator and Online Test Platform

Implementation of *Question_Paper_Platform_Specification_v1.2* (single source of truth).
Go API + React/TypeScript web app + D1/SQLite schema, designed for the Cloudflare Workers Free plan.

**Start here:** `architecture/agent/STATUS.md` (what is done, verified and pending) and
`architecture/setup-and-deployment/OWNER_ACTIONS.md` (what you need to do).

## Quick start (local, about 5 minutes)

Requirements: Go 1.27+, Node.js 22+ with pnpm, Python 3 (only to regenerate samples).

```bash
cd apps/api
go mod tidy                                   # downloads modernc.org/sqlite (pure Go, no cgo)
go run ./cmd/qpctl setup local                # creates .dev.vars (JWT key, admin password) and config/seed.local.json
go run ./cmd/qpctl migrate --env local
go run ./cmd/qpctl seed --env local           # admin, manager, setters, students + 120 test-table rows
go run ./cmd/server                           # API on http://localhost:8787

# second terminal
cd ../..
pnpm install
pnpm dev:web                                  # http://localhost:5173 (proxies /api to :8787)
```

Log in as `sonu.patel@jtdfoundation.org` with `ADMIN_DEFAULT_PASSWORD` from `apps/api/.dev.vars`
(you must change it at first login). Other users and passwords are in `config/seed.local.json`.
Emails are mocked locally (`MAIL_MODE=log`); open `http://localhost:8787/api/v1/dev/mailbox` to read them.

Then: **Excel import** -> upload `data/samples/sample_question_bank_indian_history.xlsx` -> **Question papers** -> New paper.

Single binary instead of two processes: `pnpm build:web && cd apps/api && go run ./cmd/server -web ../web/dist`.

## Repository layout

| Path | Contents |
|---|---|
| `apps/api` | Go backend: `cmd/server` (native), `cmd/worker` (Cloudflare Workers, Wasm), `cmd/qpctl` (CLI); `internal/` domain, service, generator, dedup, excel, auth, mail, store, httpapi |
| `apps/web` | React 19 + TypeScript SPA (Vite), responsive; DOCX/PDF/ZIP/Excel built in the browser |
| `db/migrations` | `0001_initial_schema.sql` (Appendix A), `0002_reference_settings.sql`; rollbacks in `db/rollbacks` |
| `db/seeds` | `test_questions_seed.sql` |
| `data/samples` | Excel template, 120-question sample bank, duplicates test workbook, generator script |
| `config` | `seed.example.json` (committed); `seed.local.json`, `setup-status.json` (git-ignored, generated) |
| `architecture` | decisions (ADRs), status, implementation log, UI/UX, setup and deployment guides |
| `tests/e2e` | Playwright browser walkthrough (phone, tablet, laptop) |

## Tests

```bash
cd apps/api && go test ./...                 # unit + HTTP integration tests (all roles, import, papers, sessions)
pnpm typecheck                               # web
python tests/e2e/walkthrough.py              # browser walkthrough against a fresh local server
```
