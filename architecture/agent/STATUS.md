# Implementation status (truthful report, 26 Nov 2026)

Legend: **VERIFIED** = built and tested in the build environment. **WRITTEN** = code complete but not
executed. **PENDING** = not done.

## Verified

| Area | Evidence |
|---|---|
| Schema 0001 + 0002, rollbacks | Applied to empty SQLite; rollback of 0002, re-apply, full rollback of 0001 |
| Domain rules: roles/permission map, MCQ grading incl. negative + partial, deadline = min(start+limit, close), lazy room transitions, 31-char room codes | `go test ./internal/domain` |
| Duplicate detection (spec 13): normalisation, numbering prefixes, order-independent option hash, full-width + Indic composition folding | `go test ./internal/dedup` |
| Excel row validation (spec 3.4): correct-answer formats `2`, `1,3`, `Option 2`, option text; gaps; marks; difficulty | `go test ./internal/excel` |
| Generator (spec 14): largest-remainder (40 @ L3 = 4/8/16/8/4), borrow order right-then-left, shortfall, pinned (mixed), seeded reproducibility, least-used first | `go test ./internal/generator` |
| Argon2id matches libargon2 reference vectors (incl. multi-lane, m=19456); PBKDF2; plain; flag compatibility both ways; rehash on login | `go test ./internal/auth` |
| EdDSA JWT with kid, key rotation (previous key accepted), expiry, tamper rejection | `go test ./internal/auth` |
| HTTP integration (`internal/httpapi/*_test.go`): forced password change; manager limits (no admin creation, no deletes, no settings); student/anonymous blocked; CSRF header; import + in-file/bank duplicates + answer conflict + same-file warning; optimistic-locking conflict; versions; recycle bin; availability; mixed paper; shortfall 422; setter isolation (404); render model never leaks answers into the question paper; key numbering matches; replace/keep; session create/open; late joiner gets remaining time; guest resume key; no answer leakage to students; cross-attempt 404; Close now auto-submits; grading; results; My tests; audit; health | `go test ./internal/httpapi` |
| Sample workbooks: 120 rows import as new, 7 untagged, **all 13 rows of the duplicates workbook match "Expected Result"**, Appendix B step 12 paper (40 MCQ + 5 descriptive, level 3) with level-5 shortage borrowed from level 4, test-data reset (100 + 20) | `TestSampleWorkbooks` |
| Auth flows: register -> unverified -> email verify; refresh rotation + reuse detection revokes family; forgot/reset single-use; lockout after 10 failures, unlock after 15 min | `TestAuthFlows` |
| qpctl: setup local, migrate, seed, doctor (writes setup-status.json) | run locally |
| Browser walkthrough (Chromium, `tests/e2e/walkthrough.py`): admin login + forced change; import both workbooks through the UI (preview counts 4/5/1/0/3); filters; editor; 5-step wizard (mixed 40+5, 2 sets); preview, answer key, side by side; reorder/replace/edit; DOCX paper + key opened as valid Word XML; ZIP with 4 files; print view; session create/open; guest on phone (resume key, answers, reload resumes, submit, result); student login on tablet; Close now auto-submits; grading; results Excel export | screenshots in `architecture/ui-ux/screenshots` |
| Responsive: no horizontal overflow at 360 px and 390 px on 20 screens; screenshots at 390/820/1440 | walkthrough + check |
| QR code encoder | decoded by OpenCV for versions 1, 3, 8 |

## Written, not executed here

| Item | Why | What to do |
|---|---|---|
| `cmd/worker` (Workers/Wasm entry, D1 batch, R2, sockets, cron) | The build environment could not download `github.com/syumai/workers` | Milestone M0 (ADR-0001): `go mod tidy`, `npx wrangler dev` in `apps/api`, fix any API-signature differences, measure CPU per request |
| Real SMTP delivery (`internal/mail/smtp.go`) | No credentials/network | `qpctl mail test --env local --to you@...` with `MAIL_MODE=smtp` and an app password |
| Turnstile verification | Needs a site key | Create widget, set keys |
| `qpctl` against remote D1 (wrangler driver) | Needs a Cloudflare account | `qpctl bootstrap-admin --env staging` after deploying |
| PostgreSQL adapter | SQL is portable (parameter rebinding implemented) but no PG driver/test was run; `db/migrations-postgres` not written | Add `pgx`, port DDL (JSON -> JSONB) |
| `pnpm build` with real `tsc` | Packages could not be installed here; the code was type-checked against minimal React type stubs (0 real errors) and bundled with Bun | Run `pnpm install && pnpm build:web`; fix anything strict React types flag |

## Known gaps vs. the specification (honest list)

- Near-duplicate (trigram) warnings in the UI (13.4, "enhancement"): similarity function exists, not wired to screens.
- OpenAPI contract file (`packages/api-contract`) and generated TS client: types are hand-written in `apps/web/src/lib/types.ts`.
- Daily SQL backup export to R2 in CI (15.1): use `npx wrangler d1 export` in a scheduled workflow.
- Inline drag-and-drop works on desktop; phones use the up/down buttons (as specified).
- `qpctl import` targets SQLite only.
