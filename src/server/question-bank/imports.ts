import { createHash } from "node:crypto";
import { z } from "zod";
import { clampLimit, conflict, id, invalid, isUniqueViolation, json, notFound, num, stmt, str } from "../core.ts";
import type { Context, Router, Row } from "../core.ts";
import { chunks, insertQuestionStatements, page, placeholders, readInt, resolveClassifications } from "./questions.ts";
import { TaxResolver } from "./taxonomy.ts";
import {
  CHUNK_ROWS, correctKey, correctText, decode, descSchema, detectLanguage, flag, integer, isMCQ, lower, MAX_ROWS,
  mcqSchema, SHEETS, text, trimSpace, truncate, utf8Length, validateRow,
} from "./validation.ts";
import type { DescRow, MCQRow, Option, RowError, Sheet, ValidQuestion } from "./validation.ts";

type Status = "new" | "duplicate" | "duplicate_in_file" | "answer_conflict" | "deleted_match" | "invalid" | "inserted";
interface ImportRowResult {
  sheet: Sheet;
  row: number;
  slNo?: string;
  status: Status;
  stem?: string;
  language?: string;
  detectedLanguage?: boolean;
  languageReview?: string;
  h?: string;
  existingId?: string;
  inFileRow?: number;
  errors?: RowError[];
  conflict?: { existingAnswer: string; fileAnswer: string };
  questionId?: string;
}

interface ImportBatchView {
  id: string;
  fileName: string;
  fileSha256: string;
  status: string;
  totalRows: number;
  insertedRows: number;
  duplicateRows: number;
  invalidRows: number;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  rows?: ImportRowResult[];
  summary?: Partial<Record<Status, number>>;
}

const IMPORTS = "/api/v1/imports";
const importSelect = "SELECT b.*, u.full_name FROM import_batches b LEFT JOIN users u ON u.id = b.created_by";
const reportOf = (r: Row): ImportRowResult[] => json<{ rows?: ImportRowResult[] | null } | null>(r, "report_json", null)?.rows ?? [];
const importClosed = () => conflict("This import has already been committed or undone");
const keyOf = (item: { sheet: Sheet; row: number }) => `${item.sheet}:${item.row}`;

function countRows(rows: ImportRowResult[]): Partial<Record<Status, number>> {
  const counts: Partial<Record<Status, number>> = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return counts;
}

function duplicateRows(counts: Partial<Record<Status, number>>): number {
  return (counts.duplicate ?? 0) + (counts.duplicate_in_file ?? 0) + (counts.answer_conflict ?? 0) + (counts.deleted_match ?? 0);
}

function view(r: Row, withRows: boolean): ImportBatchView {
  const rows = reportOf(r);
  return {
    id: str(r, "id"), fileName: str(r, "file_name"), fileSha256: str(r, "file_sha256"), status: str(r, "status"),
    totalRows: num(r, "total_rows"), insertedRows: num(r, "inserted_rows"), duplicateRows: num(r, "duplicate_rows"),
    invalidRows: num(r, "invalid_rows"), createdAt: str(r, "created_at"), createdBy: str(r, "created_by"),
    createdByName: str(r, "full_name") || undefined, rows: withRows && rows.length ? rows : undefined,
    summary: rows.length ? countRows(rows) : undefined,
  };
}

async function loadBatch(c: Context, bid: string): Promise<Row> {
  const row = await c.db.one(`${importSelect} WHERE b.id = ? AND b.deleted_at IS NULL`, bid);
  if (!row) throw notFound("Import");
  return row;
}

const createSchema = z.object({ fileName: text, fileSha256: text, totalRows: integer });
async function createImport(c: Context, input: z.output<typeof createSchema>): Promise<{ batch: ImportBatchView; previousImports: ImportBatchView[] }> {
  if (!trimSpace(input.fileName) || utf8Length(input.fileSha256) !== 64) throw invalid("fileSha256", "File name and SHA-256 are required");
  if (input.totalRows < 0 || input.totalRows > MAX_ROWS) throw invalid("totalRows", "At most 5,000 rows per file");
  const sha = lower(input.fileSha256);
  const previous = await c.db.query(`${importSelect}
    WHERE b.file_sha256 = ? AND b.deleted_at IS NULL AND b.status = 'committed' ORDER BY b.created_at DESC LIMIT 5`, sha);
  const bid = id(), now = c.now().toISOString();
  await c.db.batch(
    stmt(`INSERT INTO import_batches(id, file_name, file_sha256, status, total_rows, report_json, created_at, created_by, updated_at)
      VALUES (?, ?, ?, 'validated', ?, '{"rows":[]}', ?, ?, ?)`, bid, truncate(input.fileName, 200), sha, input.totalRows, now, c.actor.userId, now),
    c.audit("imports.validate", "import_batch", bid, undefined, { file: input.fileName, rows: input.totalRows }),
  );
  return {
    batch: {
      id: bid, fileName: input.fileName, fileSha256: input.fileSha256, status: "validated", totalRows: input.totalRows,
      insertedRows: 0, duplicateRows: 0, invalidRows: 0, createdAt: now, createdBy: c.actor.userId,
    },
    previousImports: previous.map((r) => view(r, false)),
  };
}

const chunkSchema = z.object({
  mcq: z.array(mcqSchema).nullish().transform((v) => v ?? []),
  descriptive: z.array(descSchema).nullish().transform((v) => v ?? []),
  final: flag,
});
type ImportChunk = z.output<typeof chunkSchema>;
interface Validated {
  sheet: Sheet;
  row: number;
  slNo: string;
  stem: string;
  q?: ValidQuestion;
  errors: RowError[];
  detectedLanguage?: boolean;
  languageReview?: string;
}

async function readChunk(c: Context): Promise<ImportChunk> {
  const chunk = decode(chunkSchema, await c.body());
  if (chunk.mcq.length + chunk.descriptive.length > CHUNK_ROWS) throw invalid("rows", "Send at most 100 rows per request");
  return chunk;
}

async function validateChunk(chunk: ImportChunk): Promise<Validated[]> {
  const validate = async (sheet: Sheet, input: MCQRow | DescRow): Promise<Validated> => {
    const { q, errors } = await validateRow(sheet, input);
    const result: Validated = { sheet, row: input.row, slNo: trimSpace(input.slNo), stem: trimSpace(input.question), q, errors };
    if (q && !trimSpace(input.language)) {
      const [language, review] = detectLanguage(q);
      q.language = language;
      if (review) result.languageReview = review;
      else result.detectedLanguage = true;
    }
    return result;
  };
  return Promise.all([...chunk.mcq.map((row) => validate("mcq", row)), ...chunk.descriptive.map((row) => validate("descriptive", row))]);
}

async function existingByHash(c: Context, items: Validated[]): Promise<Map<string, Row>> {
  const hashes = [...new Set(items.flatMap(({ q }) => q ? [q.hash] : []))];
  const result = new Map<string, Row>();
  for (const h of chunks(hashes)) {
    const rows = await c.db.query(`SELECT id, content_hash, options_json, type, deleted_at FROM questions
      WHERE content_hash IN (${placeholders(h.length)}) ORDER BY (deleted_at IS NULL) ASC`, ...h);
    for (const r of rows) result.set(str(r, "content_hash"), r);
  }
  return result;
}

async function validateImportChunk(c: Context, bid: string, chunk: ImportChunk): Promise<ImportRowResult[]> {
  const b = await loadBatch(c, bid);
  if (str(b, "status") !== "validated") throw importClosed();
  const report = reportOf(b);
  if (report.length + chunk.mcq.length + chunk.descriptive.length > MAX_ROWS) throw invalid("rows", "At most 5,000 rows per file");
  const seen = new Map<string, number>();
  const done = new Set(report.map(keyOf));
  for (const r of report) if (r.h && r.status === "new" && !seen.has(r.h)) seen.set(r.h, r.row);
  const items = await validateChunk(chunk);
  const matches = await existingByHash(c, items);
  const results: ImportRowResult[] = [];
  for (const item of items) {
    if (done.has(keyOf(item))) continue;
    const { q, errors } = item;
    const result: ImportRowResult = {
      sheet: item.sheet, row: item.row, slNo: item.slNo || undefined, stem: truncate(item.stem, 160) || undefined, status: "invalid",
      language: q?.language || undefined, detectedLanguage: item.detectedLanguage, languageReview: item.languageReview,
    };
    if (!q) result.errors = errors;
    else {
      result.h = q.hash;
      const first = seen.get(q.hash);
      const match = matches.get(q.hash);
      if (first !== undefined) {
        result.status = "duplicate_in_file";
        result.inFileRow = first || undefined;
      } else if (match) {
        result.existingId = str(match, "id");
        result.status = str(match, "deleted_at") ? "deleted_match" : "duplicate";
        if (result.status === "duplicate" && isMCQ(q.type)) {
          const opts = json<Option[] | null>(match, "options_json", null) ?? [];
          if (correctKey(opts) !== correctKey(q.options)) {
            result.status = "answer_conflict";
            result.conflict = { existingAnswer: correctText(opts), fileAnswer: correctText(q.options) };
          }
        }
      } else {
        result.status = "new";
        seen.set(q.hash, item.row);
      }
    }
    results.push(result);
    report.push(result);
  }
  const counts = countRows(report);
  await c.db.exec("UPDATE import_batches SET report_json = ?, duplicate_rows = ?, invalid_rows = ?, updated_at = ?, updated_by = ? WHERE id = ?",
    JSON.stringify({ rows: report }), duplicateRows(counts), counts.invalid ?? 0, c.now().toISOString(), c.actor.userId, bid);
  return results;
}

async function commitImportChunk(c: Context, bid: string, chunk: ImportChunk): Promise<ImportBatchView> {
  const b = await loadBatch(c, bid);
  if (str(b, "status") !== "validated") throw importClosed();
  const report = reportOf(b);
  const index = new Map(report.map((r) => [keyOf(r), r]));
  const items = await validateChunk(chunk);
  const matches = await existingByHash(c, items);
  const resolver = new TaxResolver(c);
  for (const item of items) {
    const row = index.get(keyOf(item)), q = item.q;
    if (!q || !row || row.status !== "new" || row.h !== q.hash) continue;
    const match = matches.get(q.hash);
    if (match && !str(match, "deleted_at")) {
      row.status = "duplicate";
      row.existingId = str(match, "id");
      continue;
    }
    const classes = await resolveClassifications(resolver, q);
    const ref = `${str(b, "file_name")}#${SHEETS[item.sheet]}#${item.slNo ? `Sl No ${item.slNo}` : `row ${item.row}`}`;
    const qid = id();
    try {
      await c.db.batch(...insertQuestionStatements(c, qid, q, classes, "active", "all_or_nothing", bid, ref));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      row.status = "duplicate";
      continue;
    }
    row.status = "inserted";
    row.questionId = qid;
  }
  const counts = countRows(report);
  await c.db.batch(
    stmt(`UPDATE import_batches SET report_json = ?, status = ?, inserted_rows = ?, duplicate_rows = ?, invalid_rows = ?,
      updated_at = ?, updated_by = ? WHERE id = ?`, JSON.stringify({ rows: report }), chunk.final ? "committed" : "validated",
    counts.inserted ?? 0, duplicateRows(counts), counts.invalid ?? 0, c.now().toISOString(), c.actor.userId, bid),
    ...(chunk.final ? [c.audit("imports.commit", "import_batch", bid, undefined, counts)] : []),
  );
  return view(await loadBatch(c, bid), false);
}

export async function importSampleBank(c: Context, fileName: string, raw: string): Promise<ImportBatchView> {
  if (c.env.APP_ENV !== "local" && c.env.APP_ENV !== "test") throw new Error("Sample questions are for local testing only");
  const { mcq, descriptive } = decode(z.strictObject({ mcq: z.array(mcqSchema), descriptive: z.array(descSchema) }), JSON.parse(raw));
  const groups = [
    ...Array.from(chunks(mcq, CHUNK_ROWS), (mcq) => ({ mcq, descriptive: [], final: false })),
    ...Array.from(chunks(descriptive, CHUNK_ROWS), (descriptive) => ({ mcq: [], descriptive, final: false })),
  ];
  const { batch } = await createImport(c, {
    fileName, fileSha256: createHash("sha256").update(raw).digest("hex"), totalRows: mcq.length + descriptive.length,
  });
  for (const group of groups) {
    const invalidRow = (await validateImportChunk(c, batch.id, group)).find((row) => row.status === "invalid");
    if (invalidRow) throw new Error(`${fileName}: invalid ${invalidRow.sheet} row ${invalidRow.row}: ${JSON.stringify(invalidRow.errors)}`);
  }
  for (const group of groups) await commitImportChunk(c, batch.id, group);
  return commitImportChunk(c, batch.id, { mcq: [], descriptive: [], final: true });
}

async function listImports(c: Context) {
  const limit = clampLimit(readInt(trimSpace(c.q("limit")))), offset = readInt(trimSpace(c.q("cursor")));
  const rows = await c.db.query(`${importSelect} WHERE b.deleted_at IS NULL ORDER BY b.created_at DESC LIMIT ? OFFSET ?`, limit + 1, offset);
  return page(rows, limit, offset, (r) => view(r, false));
}

async function undoImport(c: Context): Promise<{ deleted: number; keptBecauseUsed: number }> {
  const bid = c.param("id"), b = await loadBatch(c, bid);
  if (str(b, "status") !== "committed") throw conflict("Only committed imports can be undone");
  const count = await c.db.one(`SELECT SUM(CASE WHEN EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = q.id) THEN 1 ELSE 0 END) AS used,
    COUNT(*) AS total FROM questions q WHERE q.import_batch_id = ? AND q.deleted_at IS NULL`, bid);
  const now = c.now().toISOString(), uid = c.actor.userId;
  await c.db.batch(
    stmt(`UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE import_batch_id = ? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = questions.id)`, now, uid, bid),
    stmt("UPDATE import_batches SET status = 'undone', updated_at = ?, updated_by = ? WHERE id = ?", now, uid, bid),
    c.audit("imports.undo", "import_batch", bid),
  );
  const used = count ? num(count, "used") : 0;
  return { deleted: (count ? num(count, "total") : 0) - used, keptBecauseUsed: used };
}

export function registerImports(router: Router): void {
  router.route("GET", IMPORTS, "staff", listImports);
  router.route("POST", IMPORTS, "staff", async (c) => createImport(c, decode(createSchema, await c.body())));
  router.route("GET", `${IMPORTS}/:id`, "staff", async (c) => view(await loadBatch(c, c.param("id")), true));
  router.route("POST", `${IMPORTS}/:id/rows`, "staff", async (c) => validateImportChunk(c, c.param("id"), await readChunk(c)));
  router.route("POST", `${IMPORTS}/:id/commit`, "staff", async (c) => commitImportChunk(c, c.param("id"), await readChunk(c)));
  router.route("POST", `${IMPORTS}/:id/undo`, "staff", undoImport);
}
