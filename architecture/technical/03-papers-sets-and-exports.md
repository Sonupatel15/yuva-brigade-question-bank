# 03 – Papers, sets, labels and exports

This page follows a question paper from the wizard to the downloaded files, and explains the features added in this release: any number of sets, label text and languages, page-break rules, answer lines to the end of the page, the set number, and the two-folder ZIP.

## 1. Generating a paper

`POST /api/v1/papers` (or `/papers/generate`) with a body validated by `generateSchema` in `src/server/papers/generator.ts`:

| Field | Meaning |
|---|---|
| `mode` | `random` (pick by count and filters) or `manual` (pinned questions only). |
| `mcqCount`, `descCount`, filters, `include` | How many questions of each kind and where they come from. |
| `sets` | **1 to 100** (`maxPaperSets` in `src/shared/paper-sets.ts`). Further limited by the number of questions, see below. |
| `shuffleQuestions`, `shuffleOptions` | Whether sets B, C, … change question order and option order. Set A always keeps the original order. |
| `templateId` | Template whose settings are used when rendering. |
| `details` | Printed details: title, class, subject, date, duration, instructions, `pageSize`, `questionOrder`, `answerLayout`, and the new `labelLanguage`, `questionBreak`, `showSetNumber`. Empty values fall back to the template. |
| `seed` | Optional, makes the paper reproducible. |

`generatePaper` (`src/server/papers/index.ts`) picks the questions, snapshots them into `paper_items`, then calls `setStatements` to write one `paper_sets` row per set.

## 2. How many sets are possible

Two sets are only useful if their **question order** differs. Option order is shuffled as well when asked, but it is not counted, so the limit is predictable.

MCQs always come first and descriptive questions second; each section is shuffled within itself. So for *m* MCQs and *d* descriptive questions:

```
distinct sets = m! × d!        (capped at 100)
```

| MCQs | Descriptive | Orders | Max sets |
|---|---|---|---|
| 1 | 0 | 1 | 1 |
| 3 | 0 | 6 | 6 |
| 3 | 2 | 6 × 2 = 12 | 12 |
| 4 | 1 | 24 | 24 |
| 5 | 0 | 120 | 100 (cap) |

Code: `factorialCapped`, `maxDistinctSets(m, d, cap)` and `setLimitExplanation(m, d)` in `src/shared/paper-sets.ts`. The same functions run in:

- **the wizard** (`PaperWizard.tsx`): the "Number of sets" field shows the range and the maximum, and blocks *Next*/*Generate* with a message such as *"At most 6 sets. 3 MCQs (3! = 6 orders) x 0 descriptive (0! = 1 order) allow 6 distinct sets."* In random mode the planned counts are used; in manual mode the pinned questions are counted.
- **the server** (`generatePaper`): rejects too many sets with `422` on field `sets`, using the real counts after selection.

### Building distinct orders — `setOrders(seed, salt, sets, shuffle, m, d)`

1. Set A (index 0) uses the original order.
2. Each further set shuffles both sections with its own deterministic random generator (`PaperRandom`, seeded from the paper seed and the set index).
3. If the result equals an earlier set, it reshuffles (up to 64 tries).
4. When few orders exist (*m! × d!* ≤ 5040), it falls back to listing all orders (`nthPermutation`) and takes a random unused one, so every set is guaranteed different.
5. Option order (if `shuffleOptions`) is shuffled per set with a separate generator, so it never changes the question order.

The result is stored in `paper_sets.order_json` (`{ mcq: [itemIds], descriptive: [itemIds], options: { itemId: [indexes] } }`).

### Set codes

`setCode(i)` gives `A … Z, AA, AB, …` (spreadsheet style); `compareSetCodes` sorts by length first so `Z` comes before `AA`. SQL queries order by `length(set_code), set_code` (papers, attempts, rooms).

**Migration `0003_paper_sets_unlimited_codes.sql`** replaces the old `CHECK (set_code IN ('A','B','C','D','E'))` with `length(set_code) BETWEEN 1 AND 3 AND set_code NOT GLOB '*[^A-Z]*'`. Run `pnpm db:migrate` after copying the files.

## 3. The render model

`GET /api/v1/papers/:id/render-model?set=B&kind=question_paper|answer_key` returns everything a renderer needs, already resolved on the server (`renderPaper`):

- questions of that set in order, with option order applied, marks and answers (answer key only);
- `template`: design, branding, instructions, `display` flags, **`labels`** (final text for every label), `labelLanguage`, **`questionBreak`**;
- answer space: lines per question worked out from `answerLayout` and the page size (`fillAnswerLines`).

The browser never repeats this logic; the preview, PDF and DOCX all read the same model through `paperDisplay.ts`.

## 4. Labels and languages

Every fixed word on the paper is a **label** with a key (`src/shared/paper-labels.ts`):

`generalInstructions, class, subject, date, time, minutes, maximumMarks, marks, set, mcqSection, descriptiveSection, answerKey, answer, explanation, note, multipleCorrect, ifWrong, negativeMarking, page, examinerUse, question, maximum, awarded, total`

Built-in text exists for **English (`en`), Kannada (`kn`) and Hindi (`hi`)**. Some labels take placeholders: `{letter}` (section letter: A/B, ಎ/ಬಿ, क/ख), `{page}` and `{pages}`.

Resolution order for each label (`resolveLabels(settings, paperLanguage)`):

1. **Custom text** typed in the template (`settings.labels[key]`), if not empty;
2. otherwise the built-in text in the **label's own language** (`settings.labelLanguages[key]`), if one is chosen;
3. otherwise the built-in text in the **paper language**.

The paper language is `details.labelLanguage` (chosen per paper in the wizard or the *Edit details* dialog) or, when empty, the template's `labelLanguage` (default `en`).

Example: paper language Kannada, but the *Class* label set to English → every heading prints in Kannada except "Class".

Where to edit: **Admin → Templates → Headings, labels and language**. Each row shows the label, a language choice ("Default" = paper language) and a text box (placeholder shows the current built-in text). *Reset all labels* clears the custom text and languages.

Template free text (general instructions, section instructions) is printed as typed; translate it in the template if needed.

## 5. Page-break rule — "Questions near the end of a page"

`questionBreak` in template settings (default `keep`), overridable per paper in `details.questionBreak`:

| Value | Label in the UI | Effect |
|---|---|---|
| `keep` | Keep each question with its options on one page | Preview: `break-inside: avoid`. PDF: each question is an `unbreakable` stack. DOCX: `keepLines`/`keepNext` on its paragraphs and `cantSplit` on table rows. |
| `allow` | Allow a question to continue on the next page | No restriction; saves paper. Preview adds `.q-allow-break`. |

A question taller than a full page is always allowed to break.

For descriptive questions with long answer space, only the first lines are kept with the question; the rest may flow to the next page, so a single question never leaves a page mostly empty.

## 6. Answer lines to the end of the page

`answerLayout` (wizard *Answer space* and *Edit details*):

- `perPage` mode spreads descriptive questions across sheets; lines fill the rest of each sheet.
- New **`fillPage`** checkbox: *"Extend answer lines to the end of the page (over the footer logo or flag)"*. Only for per-sheet answer space.
  - Off (default): `answerFooterReserve` keeps about 90 pt free at the bottom when the template has footer artwork, so lines stop above the logo/flag.
  - On: only 24 pt is reserved (page number) and lines are computed with a 0.95 fill factor, so they run down over the artwork.

## 7. Set number on papers

`display.set` — *"Show set number (question paper and answer key)"* — is **off by default** (`paperDisplayOffByDefault` in `paper-layout.ts`). Turn it on:

- per template (Templates → Shown on the paper), or
- per paper (`details.showSetNumber`, wizard *Sets* block or *Edit details*), which overrides the template.

When on, the paper header shows the set (e.g. "Set B", label `set`), and the answer key shows it next to the paper ID.

## 8. Downloads

All files are made **in the browser** (`src/web/features/exports/`):

| File | Builder |
|---|---|
| `pdf.ts` | pdfmake. Fonts (Noto Serif, Noto Serif Kannada/Devanagari, ...) are loaded on demand from `public/`. Footer page numbers use the `page` label. |
| `docx.ts` | `docx` library. Page numbers use Word PAGE/NUMPAGES fields mixed with the `page` label text. |
| `PaperPreview.tsx` | On-screen and print preview (`/papers/:id/print`). |

On the paper page (`PaperDetail.tsx`) the download bar has: set picker (buttons up to 8 sets, a drop-down above), *Question paper* PDF/DOCX, *Answer key* PDF/DOCX, and **All N sets (ZIP)**.

The ZIP dialog lets you choose **PDF**, **DOCX** or **both** and shows the folder layout before downloading. `buildZip(paperId, sets, format, onProgress)` produces:

```
<Exam>_AllSets_PDF.zip                 (_DOCX.zip, or no suffix for "both")
├── Question Papers/
│   ├── <Exam>_<Subject>_SetA_QuestionPaper.pdf
│   └── <Exam>_<Subject>_SetB_QuestionPaper.pdf ...
└── Answer Keys/
    ├── <Exam>_<Subject>_SetA_AnswerKey.pdf
    └── <Exam>_<Subject>_SetB_AnswerKey.pdf ...
```

(`<Exam>` is the exam name, or the title, or the paper ID; see `exportFileName` in `docx.ts`. With *both*, each folder holds the PDF and the DOCX of every set.) Each download is recorded with `POST /api/v1/papers/:id/exports`.

## 9. Paper API summary

| Method and path | Purpose |
|---|---|
| `GET /api/v1/papers` | List papers. |
| `POST /api/v1/papers` | Generate a paper. |
| `GET / PATCH / DELETE /api/v1/papers/:id` | Read, edit details, delete. |
| `POST /api/v1/papers/:id/keep`, `/finalise`, `/duplicate`, `/revise` | Lifecycle. |
| `POST /api/v1/papers/:id/items`, `PATCH`/`DELETE .../items/:itemId`, `POST .../items/:itemId/replace` | Edit questions. |
| `PUT /api/v1/papers/:id/order` | Reorder a section. |
| `GET /api/v1/papers/:id/render-model?set=&kind=` | Render model for one set. |
| `POST /api/v1/papers/:id/exports` | Record a download. |
| `/api/v1/templates…` | Template CRUD (`registerTemplates` in `templates.ts`). |

## 10. Tests that cover this

- `src/server/papers/sets.test.ts`: set codes and ordering, factorial limit and wording, `setOrders` gives distinct orders, label resolution (custom text, per-label language, placeholders).
- `src/server/papers/papers.test.ts`: 6 sets A–F with distinct orders from 3 MCQs; 7 sets rejected with the explanation; Kannada labels and section titles in the render model; set number off by default; `fillPage` gives more lines.
