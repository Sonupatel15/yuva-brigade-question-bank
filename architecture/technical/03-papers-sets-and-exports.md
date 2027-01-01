# 03 – Papers, sets, labels and exports

This page follows a question paper from the wizard to the downloaded files, and explains the features added in this release: any number of sets, label text and languages, page-break rules, answer lines to the end of the page, the set number, and the two-folder ZIP.

## 1. Generating a paper

`POST /api/v1/papers` (or `/papers/generate`) with a body validated by `generateSchema` in `src/server/papers/generator.ts`:

| Field | Meaning |
|---|---|
| `mode` | `random` (pick by count and filters) or `manual` (pinned questions only). |
| `mcqCount`, `descCount`, filters, `include` | How many questions of each kind and where they come from. |
| `sets` | **1 to 100** (`maxPaperSets` in `src/shared/paper-sets.ts`). Further limited by the number of questions, see below. Multiple-set papers allow up to 500 (section 10). |
| `multiSet` | Optional: turns on multiple-set generation (section 10). |
| `shuffleQuestions`, `shuffleOptions` | Whether sets B, C, … change question order and option order. Set A always keeps the original order. |
| `templateId` | Template whose settings are used when rendering. |
| `details` | Printed details: title, class, subject, date, duration, instructions, `pageSize`, `questionOrder`, `answerLayout`, and the new `labelLanguage`, `questionBreak`, `optionLayout`, `showSetNumber`. Empty values fall back to the template. |
| `inclusion` | Optional must-include priority: `{ enabled, percent }`, or with `separate: true` its own `mcqPercent` and `descriptivePercent` (section 12). |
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
  - Off (default): `answerFooterReserve` keeps the artwork's space free at the bottom when the template has footer artwork, so lines stop above the logo/flag. The space comes from `footerArtworkReserve(pageWidth, margin)` in `paper-branding.ts`: the artwork is drawn as wide as the content at its aspect ratio, `footerInset` (14 pt) above the page edge, so the reserve grows with the page size (about 124 pt on A4, never less than 90 pt).
  - New papers start with this option **on** in the wizard, so lines run over the footer artwork unless it is switched off.
- *Set the answer space by*: **Questions per sheet** (`perPage` 1–4) or **Lines per question** (`perPage` 0, `linesPerQuestion`). *Include answer lines* off leaves blank space of the same height (`answerSpace`) in either mode.
- **`newPage`** — *Start descriptive questions on a new page*. Missing means the mode's default (`descriptiveStartsOnNewPage`): per sheet starts a new page, lines per question follows the MCQs. Per sheet with `newPage: false`: the first group follows the MCQs with `linesPerQuestion` lines each, and later groups start new sheets.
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

## 10. Multiple sets with controlled similarity

A second way to generate, alongside the standard one. Open it with the layers icon next to **New paper** (`/papers/new-sets`). It is the same wizard (template, page size, language, marking, answer space, scope, manual or mixed picks, shuffling), with these differences:

- The MCQ and descriptive counts (or the picked questions) form a **pool**, stored as the paper's items.
- **Questions per set** (MCQ and descriptive) and **maximum similarity** (0–100%) are set in *Composition → Multiple sets*. Up to **500** sets (`maxMultiSets`).
- Each set's `order_json` lists only its own questions, plus `similarity` (largest share it has with any other set, in percent) and `totalMarks`.

The request body gains an optional `multiSet: { mcqPerSet, descriptivePerSet, maxSimilarity, printSetSerial, printSimilarity }`. Without it, generation works exactly as before (1 to 100 sets, every set has the same questions).

**Similarity.** For *k* questions per set and limit *p*%, any two sets may share at most `allowedCommon(k, p) = min(k - 1, floor(k × p / 100))` questions. Shared means the same question in both sets **in any position**: question 1 in Set A and question 15 in Set B are the same question. At 100%, sets only need to differ by one question.

**Feasibility.** `src/shared/paper-combinations.ts` runs in the browser and on the server:

- `planCombinations(plan, n)` builds sets with a deterministic greedy planner (several fixed variants, first one that reaches *n* wins). It works on pool positions only, so the wizard and the server get the same answer. Asking for *n* sets gives the first *n* sets of a longer run, so any number up to the maximum shown in the wizard will generate.
- `maxCombinationSets(plan)` is the number of sets the planner can build (up to 500). The wizard blocks *Next*/*Generate* above it, and the server rejects more with `422` on field `sets` (`combinationLimitExplanation`), before a paper ID is used. The limit is never raised automatically.
- `combinationUpperBound(plan)` is a proven upper limit (Johnson bound, a counting bound on shared pairs, and the number of distinct combinations). No arrangement can exceed it. The planner's maximum may be lower for tight pools, because finding the true optimum is a hard combinatorial problem. Messages show both when they differ.

Example: pool of 60 MCQs, 20 per set, 30% (at most 6 shared): the planner builds 7 sets, and no arrangement can give more than 21. With a pool of 100, it builds 189.

**On the server** (`buildCombinationEntries` in `papers/index.ts`): positions from the planner are mapped to pool questions through a seeded random relabelling (overlaps stay the same). Set A keeps the paper order; with *Shuffle question order*, other sets get their own order. Option shuffling works as for standard sets. The same function runs:

- after edits to the pool (add, remove, replace);
- on duplicate and revision;
- on `PATCH /papers/:id` with `multiSet` (change per-set counts, limit or print options);
- on `PATCH /papers/:id` with `reshuffle: true` (new combinations, saved as version "Reshuffled question combinations").

An edit that makes the sets impossible is refused with the same message.

**Printing.** The render model's `paper.totalMarks` is the set's own total. Optional `setInfo` lines are added to the header metadata in the preview, PDF and DOCX:

| Option | Label key | Default text (en) |
|---|---|---|
| `printSetSerial` | `setSerial` | Set no. {number} of {total} |
| `printSimilarity` | `similarity` | Max. similarity between sets: {limit}% (`{percent}` gives this set's actual largest share) |

The set code ("Set B") still uses `details.showSetNumber`. Both labels have Kannada and Hindi text and can be changed in the template like any other label.

**Online sessions.** Before joining, a session shows the set's question count and marks. An attempt's `max_score` is its set's `totalMarks`.

## 11. MCQ option layout

`optionLayout` in template settings (default `vertical`), overridable per paper in `details.optionLayout` (wizard and *Edit details*):

| Value | Label in the UI | Effect |
|---|---|---|
| `vertical` | One option per line | As before. |
| `grid` | 2 x 2 grid | Two options per row. |
| `compact` | Compact: short options side by side | Per question: all options on one row when they are short (years, single words), else two per row, else one per line. |

The server works out the count (`optionColumns` in `paper-layout.ts`, from the option text length, font size, page size and margins) and puts it on each MCQ in the render model as `optionColumns`. The preview, PDF and DOCX print that many options per row, in reading order (A B / C D). Render models without it fall back to the template layout.

## 11a. Marks after each question

`details.showMarks` (wizard and *Edit details*: *Show marks after each question on the question paper*) overrides the template's `showMarks` on question papers; answer keys keep the template setting. The PDF prints the marks at the right margin, level with the last line of the question (DOCX: right-aligned tab stop; preview: flex column).

## 12. Must-include shares per section

With *Prioritise must-include questions* on, one share applies to both sections. *Keep separate shares for MCQs and descriptive questions* (off by default) shows an MCQ share and a descriptive share instead. The wizard sends `inclusion: { enabled, percent, separate: true, mcqPercent, descriptivePercent }`; `inclusionPercent(inclusion, section)` in `generator.ts` picks the share for each section. The same wizard serves standard and multiple-set papers.

## 13. Candidate fields in the paper language

Standard candidate fields are translated by `resolveCandidateField`. In Kannada they print as ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು (Name), ಶಾಲೆಯ ಹೆಸರು (School Name), ತರಗತಿ (Class), ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್) (Roll No) and ಪೋಷಕರ ಮೊಬೈಲ್ ನಂಬರ್ (Parent's Mobile No). The Yuva Brigade template uses all five; **migration `0005_yuva_candidate_fields.sql`** adds them to an existing Yuva Brigade template that still has the original fields (Name, Roll No). In the "lines" candidate style, the PDF and DOCX print two fields per row with a ruled blank after each; a field alone on the last row uses the whole width so its label stays on one line.

## 14. Tests that cover this

- `src/server/papers/combinations.test.ts`: similarity limit on every pair, per-set counts, distinct sets, deterministic maximum, prefix property, and the upper bound checked against an exhaustive search on small pools.
- `src/server/papers/multiset.test.ts` (HTTP and SQLite):
  - 8 sets of 5 questions from a pool of 16, with at most 2 shared between any two sets;
  - per-set marks and printed lines;
  - refusal above the maximum;
  - 150 sets allowed only in multiple-set mode;
  - reshuffle and limit edits;
  - session totals.
- `src/server/papers/sets.test.ts`: set codes and ordering, factorial limit and wording, `setOrders` gives distinct orders, label resolution (custom text, per-label language, placeholders).
- `src/server/papers/papers.test.ts`: 6 sets A–F with distinct orders from 3 MCQs; 7 sets rejected with the explanation; Kannada labels and section titles in the render model; set number off by default; `fillPage` gives more lines; the footer reserve clears the artwork; compact option layout; separate must-include shares; Yuva Brigade candidate fields.
