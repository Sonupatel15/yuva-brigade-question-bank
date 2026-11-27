# Implementation log (append-only)

| Date | Change | Migration | Notes |
|---|---|---|---|
| 2026-11-26 | Initial implementation of spec v1.2: Go API (auth, users, taxonomy, questions, versions, recycle bin, bulk, test data, imports with dedup, papers auto/manual/mixed, sets, editor, render model, templates/logos, blueprints, rooms, attempts, grading, results, settings, mail rotation, audit, cron jobs), qpctl, React app (all screens in 18.1), samples | 0001, 0002 | See agent/STATUS.md for verification evidence |
| 2026-11-26 | Fix: anonymous visitors on public pages were redirected to login after the startup /me check | - | Found by the browser walkthrough |
| 2026-11-26 | Fix: phone layouts overflowed on filters, settings table, key-value lists | - | Verified no overflow at 360/390 px |
