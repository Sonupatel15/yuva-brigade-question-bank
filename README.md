# Question Paper Generator and Online Test Platform

One Next.js App Router application, one root package, and one SQLite schema. Next.js and the API run on the same origin. Node.js uses SQLite locally; one Cloudflare Worker runs Next.js through OpenNext and uses D1 and R2.

## Run locally

Use **Node.js 26 LTS** (pinned in [`.nvmrc`](./.nvmrc)) and **pnpm 12** (pinned in [`package.json`](./package.json)). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm dev
```

Open <http://localhost:3000>. `pnpm setup:local` applies the SQL migrations and creates missing development accounts. The default credentials are in [`.dev.vars.example`](.dev.vars.example); they are only for local testing. Setup writes local configuration to `.dev.vars` and the teacher/student fixture to `config/seed.local.json`. It does not reset existing passwords. The administrator must change the initial password after the first login.

Run `pnpm setup:local --sample-data` to also load the [English sample bank](tests/fixtures/sample_bank.json) and [Kannada sample bank](tests/fixtures/sample_bank_kn.json) into your local SQLite question bank. Run it before `pnpm dev` or against an existing local setup. Running it again skips matching questions rather than overwriting them. Without the flag, setup does not load sample questions.

`pnpm dev` serves Next.js and `/api/v1` from one process on port 3000. Restart it after editing API code. To serve a production build, run `pnpm build`, then `pnpm start`, and open <http://localhost:8787>. Local mock email stays on the machine; view it at `/api/v1/dev/mailbox`.

To try the main workflow, enter questions in the [workbook template](public/templates/question_bank_template.xlsx), import it, create a paper, and open a test session. Teachers can share papers, sessions, and templates with other teachers or groups. Editing and grading are separate permissions. Paper and answer-key PDF and DOCX exports use the same render model.

Select **Yuva Brigade** when creating a paper to use the original two-logo letterhead and footer artwork, or keep **Default** for an unbranded paper. Administrators can replace or remove either logo under **Templates and branding**. Restarting the app does not undo those edits. The bundled artwork does not require R2 uploads.

Under **Templates and branding → Logos and artwork**, each logo and the India flag can be shown, hidden, replaced, or moved. To put an image behind the questions on every page, choose **Page watermark**. Drag it in the preview, or use the position sliders or arrow keys, then set its size and opacity and save the template. The India flag can also remain in its original **Footer background** position.

A paper can be generated without a title; the library still identifies it by its paper ID if there is no exam name. Under **Templates and branding**, use the instruction and paper-field checkboxes to control what appears in preview and exports. **Minimal Question Paper** starts with those fields hidden. Upload a footer image there to replace the Yuva Brigade artwork or add artwork to another template. In printed and exported papers, the image sits behind the lower part of the page, leaving only a narrow band for footer text and optional page numbers.

New papers omit writing lines by default so students can use separate answer sheets. In **Composition**, turn on **Include answer lines for descriptive questions** and choose 1–30 lines per question. Edit that setting later in **Paper details**. Set **Footer text** in **Paper details** to override the template’s footer; on Yuva Brigade, the text is printed over the wave artwork.

Separate subjects, topics, and tags with semicolons. Use `Subject > Topic` for a subject-specific topic and `> Topic` for a shared one. A blank language is detected from the question and its answers; review uncertain results in the import preview. Blank marks default to **1 per MCQ** and **5 per descriptive question**.

An MCQ-only upload needs `Question`, two to six option columns (`Option 1`, `Option 2`, etc. or `Option A`, `Option B`, etc.), and `Correct Answer` (also accepted as `Correct Option`). You can omit the descriptive sheet, subject, topic, and other metadata. If neither template sheet is present, Excel workbooks can have one matching MCQ sheet with any name. Blank difficulty defaults to **3**. Use one option per Excel cell; commas inside a cell are kept as text. For CSV, enclose fields containing commas in double quotes. For multiple correct options, use positions such as `A,C` (write `"A,C"` in CSV).

### Paper sets, marking, and sharing

- New papers start with zero descriptive questions. For multiple sets, choose independently whether to shuffle the question order or the answer options in sets after A. The questions stay the same, and each set has its own answer key.
- Enter any number of sets under **Composition → Sets**. The maximum is the number of different question orders, MCQs! × descriptive! (MCQs always come first; option order is not counted), capped at 100. Sets are named A–Z, then AA, AB, and so on, and every set gets its own question order. The set number is hidden on papers and keys unless you turn on **Show the set number**.
- **All sets (ZIP)** downloads PDF, DOCX, or both, in two folders: `Question Papers/` and `Answer Keys/`.
- **Multiple sets with different questions:** the layers icon next to **New paper** opens the same wizard in multiple-set mode. The chosen questions form a pool; every set (up to 500) gets its own combination of them, and no two sets share more than the maximum similarity you set, whatever the question numbers. The wizard shows how many sets the pool allows and refuses more. You can print the set number out of the total and the similarity limit on each paper, and **Reshuffle sets** on the paper page draws new combinations.
- Under **Templates and branding → Headings, labels and language**, choose English, Kannada, or Hindi for printed words such as *General instructions*, *Class* and *Maximum marks*, switch single labels to another language, or type your own wording. A paper can choose its own language.
- Choose whether a question near the end of a page is kept together with its options (moved to the next page) or may continue on the next page. For one-per-sheet descriptive layouts, **Extend answer lines to the end of the page** runs the lines over the footer logo or flag.
- More detail: [technical documentation](architecture/technical/README.md).
- Use the original marks or set fixed marks per MCQ and descriptive question. Negative marking is off by default. When enabled, choose a fixed deduction, a percentage of each MCQ’s marks, or the deductions from the question bank. A fixed deduction cannot exceed the marks for any selected question. Unanswered questions lose no marks; online sessions use the paper’s deductions unless you override them.
- Generating a paper or creating an online session opens **Share access** by default. Nothing is shared until you choose teachers or groups and save their permissions.

### Guest test results

Guests receive a private resume key when they join. Save it with the session code: enter that code on **Join a test**, then use **Resume or view results** (or **View test results** after the session closes). Guests see the same score and question-by-question details as signed-in students, subject to the teacher's release settings. An attempt ID or a link alone does not grant access.

### Starting with a fresh database

This release requires a fresh database (schema 9). Migration `0003_paper_sets_unlimited_codes.sql` then lifts the old A–E limit on set codes; `pnpm db:migrate` (local) and the deploy script (D1) apply it. Back up existing data and start in a clean checkout or point `DATABASE_URL` and `FILES_DIR` at new locations before running setup. Do not reuse a database created by an earlier release. Passwords are stored as plaintext; database files and backups must be kept private.

## Package and deploy to Cloudflare

Use the [source-only ZIP instructions](architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md#package-a-source-zip) rather than zipping the entire working folder. Git ignore rules do not exclude files from ordinary ZIP tools.

Extract the ZIP into a new directory. No custom domain is required: the `production` profile serves Next.js and the API from one `workers.dev` URL. From WSL or Linux, install the locked dependencies, then follow the [Cloudflare setup steps](architecture/setup-and-deployment/LOCAL_AND_CLOUDFLARE.md#cloudflare-without-a-custom-domain) to provision a fresh D1 database, R2, and Worker secrets. Once configured:

```sh
pnpm cloudflare:deploy --env production --dry-run
pnpm cloudflare:deploy --env production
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
