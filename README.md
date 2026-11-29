# Question Paper Generator and Online Test Platform

One Next.js App Router application, one root package, and one SQLite schema. Next.js and the API run on the same origin. Node.js uses SQLite locally; one Cloudflare Worker runs Next.js through OpenNext and uses D1 and R2.

## Run locally

Use **Node.js 22.18+** and **pnpm 10**. From the repository root: 

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Open <http://localhost:3000>. `pnpm setup:local` applies the SQL migrations and creates missing development accounts. The default credentials are in [`.dev.vars.example`](.dev.vars.example); they are only for local testing. Setup writes local configuration to `.dev.vars` and the teacher/student fixture to `config/seed.local.json`. It does not reset existing passwords. The administrator must change the initial password after the first login.

`pnpm dev` serves Next.js and `/api/v1` from one process on port 3000. Restart it after editing API code. To serve a production build, run `pnpm build`, then `pnpm start`, and open <http://localhost:8787>. Local mock email stays on the machine; view it at `/api/v1/dev/mailbox`.

To try the main workflow, import `data/samples/sample_question_bank_indian_history.xlsx`, create a paper, and open a test session. Teachers can share papers, sessions, and templates with other teachers or groups. Editing and grading are separate permissions. Paper and answer-key PDF and DOCX exports use the same render model.

Separate subjects, topics, and tags with semicolons. Use `Subject > Topic` for a subject-specific topic and `> Topic` for a shared one. A blank language is detected from the question and its answers; review uncertain results in the import preview. Negative marks default to zero. A paper-wide override replaces per-question deductions, and a session can override the paper. Unanswered questions are never penalized.

### Upgrading an existing installation

Back up SQLite and the logo directory first. If you already have `apps/api/.dev.vars` or `apps/api/.data/local.db`, leave them in place: the root commands use the old location when there is no root `.dev.vars`. To move them, stop the app, migrate the files together, and update any relative paths in the vars file. Keep the existing Ed25519 keys to preserve sessions. The API requires schema 8; migrations 0003 and 0004 still remove the retired practice-only tables and convert Manager accounts to Teacher, respectively.

## Package and deploy to Cloudflare

Use the [source-only ZIP instructions](architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md#package-a-source-zip) rather than zipping the entire working folder. Git ignore rules do not exclude files from ordinary ZIP tools.

Extract the ZIP into a new directory. No custom domain is required: `workers-dev` serves Next.js and the API from one URL. From WSL or Linux, install the locked dependencies, then follow the [Cloudflare setup steps](architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md#cloudflare-without-a-custom-domain) to replace the host and D1 placeholders and provision R2 and Worker secrets. Once configured:

```sh
pnpm cloudflare:deploy --env workers-dev --dry-run
pnpm cloudflare:deploy --env workers-dev
```

The deployment command builds with OpenNext, validates the target, checks for the required secrets, applies pending D1 migrations, and deploys. A source ZIP is not a prebuilt Worker: deploy it through Wrangler from the extracted directory, not as static files.

## Tests

```sh
pnpm test
pnpm build
pnpm audit
```

The API tests use disposable SQLite databases. To check the Worker locally, apply the migrations to the local `DB` binding and run `pnpm cloudflare:dev` as described in the [deployment guide](architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md#local-worker-and-d1).

The optional browser walkthrough uses Python Playwright, not a runtime dependency. From a disposable checkout, run setup, build, and start the app. In a separate virtual environment, install `playwright` and Chromium (`python -m pip install playwright` then `python -m playwright install chromium`), then run `python tests/e2e/walkthrough.py`. The walkthrough changes the administrator password and creates test data; never point it at a shared database.

## Repository layout

| Path | Contents |
|---|---|
| `src/app` | Next.js routes, layout, metadata, and shared providers |
| `src/web` | React screens and browser-side imports and exports |
| `src/server` | API, SQLite/D1 adapters, scheduled jobs, and operations CLI |
| `public` | Static assets such as the favicon and workbook template |
| `next.config.ts`, `open-next.config.ts`, `wrangler.json` | Next.js and Cloudflare configuration |
| `db/migrations` | One ordered migration history shared by local SQLite and D1 |
| `config/seed.local.json` | Generated local credentials; not shipped |
| `data/samples` and `tests/e2e` | Optional workbook fixtures, fixture generator, and browser walkthrough |
| `architecture` | [Architecture](architecture/README.md), deployment steps, decisions, and UI/UX docs |

Keep database files, local credentials, dependencies, and build outputs out of version control and release archives. Install from the included pnpm lockfile; there is no second package manager to configure.
