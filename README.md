# Question Paper Generator and Online Test Platform

Implementation of *Question_Paper_Platform_Specification_v1.2* (single source of truth).
Go API + React/TypeScript web app + D1/SQLite schema. Use the [deployment guide](architecture/DEPLOYMENT_GUIDE.html#release) to validate the Cloudflare plan and run staging checks before launch.

**Start here:** `architecture/agent/STATUS.md` (what is done, verified and pending) and
`architecture/setup-and-deployment/OWNER_ACTIONS.md` (what you need to do).
See the [deployment guide](architecture/DEPLOYMENT_GUIDE.html), [system architecture](architecture/SYSTEM_ARCHITECTURE.html), and [enhancements awaiting approval](architecture/PROPOSED_ENHANCEMENTS.md).

## Quick start (local, about 5 minutes)

Requirements: Go 1.27+, Node.js 22+, pnpm 10, and [Task](https://taskfile.dev/docs/installation) (`winget install Task.Task` on Windows). Run from the repository root:

```text
task setup     # install dependencies, apply local migrations, seed development accounts
task dev       # API :8787 and Vite :5173
```

Open <http://localhost:5173>. Use `task api` and `task web` in separate terminals if you want separate logs.

From the landing page, select **Admin & staff login** and log in as `sonu.patel@jtdfoundation.org` with `ADMIN_DEFAULT_PASSWORD` from `apps/api/.dev.vars`
(you must change it at first login). For local testing, open the git-ignored `config/seed.local.json`
and use the `email` and generated `password` from a `student` or `setter` entry after seeding.
Select **Student** or **Teacher** on the login screen. Fresh local setups generate two
student and two teacher credentials using the `example.test` domain. Seeding does not reset
existing passwords. Never deploy or share the local seed file.
Emails are mocked locally (`MAIL_MODE=log`); open `http://localhost:8787/api/v1/dev/mailbox` to read them.

Then: **Excel import** -> upload `data/samples/sample_question_bank_indian_history.xlsx` -> **Question papers** -> New paper.

To serve a production web build locally, run `task build`, then from `apps/api` run `go run ./cmd/server -web ../web/dist` and open <http://localhost:8787>.

The public landing page includes role-based login and a session-code entry point. Event dates and an official agenda are not published until supplied.

Run migrations before starting this version. Existing Manager accounts become Teachers; their accounts and owned work are retained, and they must sign in again.

If a local frontend is still connected to the older schema-5 API, existing staff can continue managing their papers and sessions. Apply the migrations and restart the API before using teacher sharing and personal defaults.

Administrators can use **Users → Invite user** to create active student, teacher, and administrator accounts with a temporary password. Share the password separately; the user must change it at first sign-in. Email-link and CSV invitations remain pending until accepted. Use the pencil action to change another user's status.

Use **Users → Teacher groups** to manage group membership. Owners and administrators can use **Share access** on papers, sessions, and templates to grant access to individual teachers or groups. Editing and session grading are separate permissions; administrators retain full access. Teachers can create templates and choose **Set as my default**; only administrators can change the platform default or edit administrator-created templates.

**Templates and branding** lists saved paper layouts and the question-bank Excel template separately. New questions default to **Detect automatically**. Excel imports detect the language when the optional column is blank. Detection runs on the server without an external service and uses the stem first, with answers as fallback for language-neutral stems. Explicit choices, including **Unspecified**, are respected. Review unclear results in the editor or import preview; correct the workbook and upload it again if needed. Existing questions and saved paper snapshots are not relabelled. The bank, paper builder, and saved-paper library support multi-select language filters. Paper and answer-key PDF buttons download files directly using the same render model as DOCX. For Kannada text in DOCX, install Noto Sans Kannada on the computer opening the file.

In the question form and Excel template, separate subjects, topics, and tags with semicolons.
Write `Subject > Topic` to link a topic to a subject, or `> Topic` to make it shared. An unqualified topic
is linked to the sole listed subject if there is one, otherwise it is shared.
The optional MCQ **Negative Marks** column accepts a nonnegative deduction (default zero).
Papers save each MCQ deduction at creation. A paper-wide override replaces those amounts, and
an online session may override them again. Explicit zero turns deductions off; unanswered questions
never lose marks. Existing sessions keep their original session-wide setting.

**Upgrades:** Back up the database before applying `0003_remove_test_data.sql`. It permanently removes the two standalone Test Data tables; regular question-bank records (including previously promoted questions), papers, sessions and attempts remain in place. The optional Excel import samples are not loaded by the setup commands.

## Repository layout

| Path | Contents |
|---|---|
| `Taskfile.yml` | Cross-platform local setup, development, build, and test commands |
| `apps/api` | Go backend: `cmd/server` (native), `cmd/worker` (Cloudflare Workers, Wasm), `cmd/qpctl` (CLI); `internal/` domain, service, generator, dedup, excel, auth, mail, store, httpapi |
| `apps/web` | React 19 + TypeScript SPA (Vite), browser-built exports, and the downloadable Excel import template in `public/templates` |
| `db/migrations` | Ordered schema and reference-data migrations used by local SQLite and Cloudflare D1 |
| `data/samples` | 120-question sample bank, duplicates test workbook, and fixture generator |
| `config` | `seed.example.json` (committed); `seed.local.json`, `setup-status.json` (git-ignored, generated) |
| `architecture` | decisions (ADRs), status, implementation log, UI/UX, setup and deployment guides |
| `tests/e2e` | Playwright browser walkthrough (phone, tablet, laptop) |

## Tests

```text
task test       # Go unit and HTTP integration tests, web unit tests, TypeScript checks
task build      # production web bundle and native binaries
```

For browser testing, use a **fresh, disposable local setup** (a separate checkout is simplest). The walkthrough changes the administrator password, imports sample data, and deletes records it creates. Do not point it at a shared or existing database. Install Python and Playwright in a virtual environment (`python -m pip install playwright`, then `python -m playwright install chromium`), run `task setup` and `task build`, start the built web app with the native API as above, and run `task e2e` from the repository root in another terminal. It defaults to `http://localhost:8787`.

No domain purchase is required: the [standalone Cloudflare setup](architecture/DEPLOYMENT_GUIDE.html#workers-dev) puts the site and API on one `workers.dev` HTTPS URL. The existing custom-domain staging and production workflows remain separate. Use isolated D1/R2 and Worker secrets for each deployment; none seed test users. Deployed profiles enable password hashing; local defaults are unchanged. Verify real Worker SMTP delivery and capacity with non-production data before launch. The [deployment guide](architecture/DEPLOYMENT_GUIDE.html#release) lists the release checks.
