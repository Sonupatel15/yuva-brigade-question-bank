# 02 – Architecture

## The big picture

One repository, one `package.json`, one Next.js application, one SQL schema. The browser UI and the JSON API are served from the **same origin**, so there is no CORS and cookies work without extra setup.

```
                 Browser (React, Next.js App Router)
                 ├─ screens:   src/web/features/*
                 ├─ exports:   PDF (pdfmake), DOCX (docx), ZIP (jszip)  ← built in the browser
                 └─ fetch /api/v1/*  (cookie auth + X-Requested-With header)
                               │
        ┌──────────────────────┴───────────────────────┐
        │ Local / self-hosted                          │ Cloudflare
        │ node src/server/node.ts                      │ cloudflare-worker.ts → src/server/worker.ts
        │  ├─ Next.js request handler                  │  ├─ OpenNext (Next.js)
        │  └─ Hono API  (src/server/app.ts)            │  └─ Hono API  (src/server/app.ts)
        │      ├─ SQLite  (node:sqlite, .data/local.db)│      ├─ D1   (binding DB)
        │      └─ files   (.data/files)                │      └─ R2   (binding FILES)
        └──────────────────────────────────────────────┴──────────────────────────────┘
```

The API code in `src/server/app.ts` is identical in both runtimes. Only the "ports" differ: `node-ports.ts` adapts SQLite and the file system, `worker-ports.ts` adapts D1 and R2. Both implement the `Store` and `Files` interfaces from `core.ts`.

## Source layout

| Path | Contents |
|---|---|
| `src/app/` | Next.js App Router entry: `layout.tsx`, `page.tsx`, and a catch-all `[...segments]/page.tsx` that hands every path to the client-side router. |
| `src/web/shell/` | `App.tsx` (route table with permissions), `Layout.tsx` (sidebar, top bar). |
| `src/web/lib/` | API client (`api.ts`, sends `X-Requested-With: qp-web`), auth context, router, hooks, formatting, shared TypeScript types (`types.ts`), languages and script detection. |
| `src/web/components/` | Shared UI: buttons, fields, dialogs, tabs, segmented controls, toasts, icons, QR codes. |
| `src/web/features/` | One folder per area: `questions`, `imports`, `papers`, `exports`, `sessions`, `student`, `admin`, `auth`, `dashboard`, `home`. |
| `src/web/styles.css` | All styles, built on design tokens (colours, spacing, radii) declared at the top. |
| `src/server/` | API. `app.ts` (routing, auth, errors), `core.ts` (shared types and helpers), `config.ts` (environment validation), `cli.ts`, `deploy.ts`, runtime entry points `node.ts` and `worker.ts`. |
| `src/server/identity/` | Users, sign-in, tokens (Ed25519 JWT), registration, password reset. |
| `src/server/question-bank/` | Questions, imports, taxonomy (subjects, topics, tags), validation. |
| `src/server/papers/` | Paper generation (`generator.ts`), papers and sets (`index.ts`), templates and blueprints (`templates.ts`). |
| `src/server/sessions/` | Online tests: rooms, attempts, grading. |
| `src/shared/` | Code used by **both** server and browser so the two always agree: paper layout, design options, branding, **labels and languages** (`paper-labels.ts`), **set limits and codes** (`paper-sets.ts`). |
| `db/migrations/` | Ordered SQL migrations shared by SQLite and D1. |
| `public/` | Static files: favicon, Yuva Brigade artwork, question-bank Excel template. |
| `tests/` | Fixtures (sample banks) and the optional Playwright walkthrough. |

## How a request is served

1. The browser calls `/api/v1/...` with the `qp_at` access-token cookie and the `X-Requested-With: qp-web` header (requests without it are rejected as a CSRF guard).
2. `app.ts` matches the route registered by a feature module (`registerPapers`, `registerBank`, ...). Each route declares who may call it: `public`, `staff`, `must-change`, and so on.
3. The handler receives a `Context` with the actor (user and role), the database (`c.db`), file storage (`c.files`), settings, the clock, and an audit helper. Inputs are validated with **zod** schemas.
4. Writes are grouped into `c.db.batch(...)` (one transaction). Edits that can race use `c.db.guarded(...)` with a `version` column (optimistic locking): if someone else saved first, the API answers `409 version_conflict`.
5. Every change adds an `audit_logs` row.
6. Errors are `ApiError`s with an HTTP status, a machine-readable `code` and, for validation, a list of `{ field, message }`. The UI shows field errors next to the field.

Scheduled jobs (`jobs sweep` every 30 minutes, `jobs daily`) open and close online sessions, grade pending attempts and clean up. On Cloudflare they run from the cron triggers in `wrangler.json`; locally run `pnpm cli jobs sweep`.

## Data model (main tables)

| Table | Holds |
|---|---|
| `users`, `refresh_tokens`, `auth_tokens` | Accounts and sign-in state. Roles: admin, setter (teacher), student. |
| `questions`, `question_versions`, `question_subjects/topics/tags`, `subjects`, `topics`, `tags` | The question bank with full version history and classification. |
| `import_batches` | Excel/CSV imports and their undo information. |
| `templates`, `personal_template_defaults` | Paper templates: branding, design, instructions, **labels and language**, **page-break rule** (all in `settings_json`). |
| `blueprints` | Saved wizard settings. |
| `papers` | One generated paper: details (`details_json`), generation settings (`config_json`), seed, status (draft → kept → finalised), totals. |
| `paper_items` | A snapshot of each question in the paper, so later bank edits do not change printed papers. |
| `paper_sets` | One row per set: `set_code` (A, B, … Z, AA …) and `order_json` (question order and option order for that set). |
| `exports` | A log of downloads. |
| `rooms`, `attempts` | Online test sessions and student attempts. |
| `staff_shares`, `teacher_groups`, `teacher_group_members` | Sharing papers, sessions and templates with other teachers. |
| `audit_logs`, `app_meta`, `counters` | Audit trail, settings (including `schema_version`), ID counters. |

## Migrations

- Files in `db/migrations/` named `NNNN_description.sql` run once, in name order. Applied names are recorded in the `d1_migrations` table (the same table Wrangler uses for D1, so both runtimes share one history).
- Locally: `pnpm db:migrate` (also part of `pnpm setup:local`). On Cloudflare: `pnpm cloudflare:deploy` applies pending D1 migrations before deploying.
- `0001_initial_schema_v9.sql` is the fresh-install baseline (schema version 9). `0002_question_inclusion.sql` adds must-include priorities. `0003_paper_sets_unlimited_codes.sql` rebuilds `paper_sets` so set codes are no longer limited to A–E.
- SQLite cannot change a `CHECK` constraint in place, so `0003` creates a new table, copies the rows, drops the old table and renames the new one. Nothing else references `paper_sets`.
- Never edit an applied migration; add a new one.

## Testing

- `src/server/**/*.test.ts` use Node's test runner and a throwaway SQLite database with all migrations applied, then call the API over HTTP-shaped requests. `papers.test.ts` covers generation, templates, sets, rendering and exports bookkeeping; `sets.test.ts` covers set codes, the set limit, distinct set orders and label resolution.
- `src/web/**/*.test.ts` use Vitest for browser-side logic (imports parsing, access rules).
- CI (`.github/workflows/ci.yml`) runs `pnpm install --frozen-lockfile`, an advisory `pnpm audit`, `pnpm test`, `pnpm cloudflare:build` and a dry-run deploy check on every push and pull request. Pushes to `main` deploy to production only when the repository variable `PRODUCTION_DEPLOY_ENABLED` is `true`.

## Security notes

- Passwords are stored as plaintext by design of this release; keep database files and backups private.
- Secrets (`JWT_PRIVATE_KEY_*`, `MAIL_SENDERS`, `TURNSTILE_SECRET`, `BOOTSTRAP_*`) belong in `.dev.vars` locally and in Cloudflare Worker secrets when deployed, never in committed files.
