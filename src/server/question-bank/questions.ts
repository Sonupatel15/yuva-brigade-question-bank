import { z } from "zod";
import { ApiError, bool, clampLimit, duplicate, id, invalid, isUniqueViolation, json, notFound, num, stmt, str } from "../core.ts";
import type { Context, Router, Row, SqlValue, Statement } from "../core.ts";
import { nullableStr, nullableText, TaxResolver } from "./taxonomy.ts";
import { decode, flag, integer, isMCQ, number, parseFloatCell, parseInclusion, questionSchema, strings, text, trimSpace, validateBankInput } from "./validation.ts";
import type { Option, QuestionInput, ValidQuestion } from "./validation.ts";

type TagRef = { id: string; name: string };
export interface QuestionView {
  id: string;
  type: string;
  stem: string;
  language: string;
  options?: Option[];
  modelAnswer?: string;
  explanation?: string;
  notes?: string;
  marks: number;
  negativeMark: number;
  difficulty: number;
  subjectId: string | null;
  subjectName: string | null;
  topicId: string | null;
  topicName: string | null;
  subjects: string[];
  topics: string[];
  tags: TagRef[];
  untagged: boolean;
  status: string;
  scoringMode: string;
  inclusion: string;
  source?: string;
  usageCount: number;
  lastUsedAt?: string;
  importBatchId?: string;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  updatedAt: string;
  deletedAt?: string;
  deletedBy?: string;
  version: number;
  usedInPapers?: number;
}

type Page<T> = { items: T[]; nextCursor?: string; total?: number };
type Classifications = { subjects: string[]; topics: string[]; tags: string[] };
type Kind = "subject" | "topic" | "tag";
const BANK = "/api/v1/questions";
const kinds = ["subject", "topic", "tag"] as const;
const questionSelect = `SELECT q.*, s.name AS subject_name, t.name AS topic_name, u.full_name AS created_by_name,
  (SELECT json_group_array(s2.name ORDER BY lower(s2.name)) FROM question_subjects x JOIN subjects s2 ON s2.id = x.subject_id WHERE x.question_id = q.id) AS subjects_json,
  (SELECT json_group_array(COALESCE(s2.name || ' ', '') || '> ' || t2.name ORDER BY lower(t2.name), t2.id)
   FROM question_topics x JOIN topics t2 ON t2.id = x.topic_id LEFT JOIN subjects s2 ON s2.id = t2.subject_id WHERE x.question_id = q.id) AS topics_json
  FROM questions q LEFT JOIN subjects s ON s.id = q.subject_id LEFT JOIN topics t ON t.id = q.topic_id LEFT JOIN users u ON u.id = q.created_by`;

const untagged = (alias: string) => `(${alias}.subject_id IS NULL AND ${alias}.topic_id IS NULL AND ${alias}.has_tags = 0)`;
const classificationMatch = (kind: Kind, condition: string, alias = "q") => {
  const link = `${alias}_classification`;
  return `EXISTS (SELECT 1 FROM question_${kind}s ${link} WHERE ${link}.question_id = ${alias}.id AND ${link}.${kind}_id${condition})`;
};
const inJson = " IN (SELECT value FROM json_each(?))";
export const placeholders = (size: number) => Array<string>(size).fill("?").join(",");
export function* chunks<T>(values: T[], size = 90): Iterable<T[]> {
  for (let i = 0; i < values.length; i += size) yield values.slice(i, i + size);
}
export const readInt = (value: string): number => {
  if (!/^[+-]?\d+$/.test(value)) return 0;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
};
const query = (c: Context, key: string): string => trimSpace(c.q(key));
const csv = (s: string) => s ? s.split(",") : [];

function questionFromRow(r: Row): QuestionView {
  const subjectId = nullableStr(r, "subject_id"), topicId = nullableStr(r, "topic_id");
  const options = json<Option[] | null>(r, "options_json", null);
  return {
    id: str(r, "id"), type: str(r, "type"), stem: str(r, "stem"), language: str(r, "language"),
    options: options?.length ? options : undefined, modelAnswer: str(r, "model_answer") || undefined,
    explanation: str(r, "explanation") || undefined, notes: str(r, "notes") || undefined,
    marks: num(r, "marks"), negativeMark: num(r, "negative_mark"), difficulty: num(r, "difficulty"),
    subjectId, subjectName: nullableStr(r, "subject_name"), topicId, topicName: nullableStr(r, "topic_name"),
    subjects: json<string[]>(r, "subjects_json", []), topics: json<string[]>(r, "topics_json", []), tags: [],
    untagged: subjectId === null && topicId === null && !bool(r, "has_tags"),
    status: str(r, "status"), scoringMode: str(r, "scoring_mode"), inclusion: str(r, "inclusion") || "optional", source: str(r, "source") || undefined,
    usageCount: num(r, "usage_count"), lastUsedAt: nullableStr(r, "last_used_at") ?? undefined,
    importBatchId: nullableStr(r, "import_batch_id") ?? undefined,
    createdAt: str(r, "created_at"), createdBy: str(r, "created_by"), createdByName: str(r, "created_by_name") || undefined,
    updatedAt: str(r, "updated_at"), deletedAt: nullableStr(r, "deleted_at") ?? undefined,
    deletedBy: nullableStr(r, "deleted_by") ?? undefined, version: num(r, "version"),
  };
}

async function attachTags(c: Context, qs: QuestionView[]): Promise<void> {
  const byID = new Map(qs.map((q) => [q.id, q]));
  for (const ids of chunks([...byID.keys()])) {
    const rows = await c.db.query(`SELECT qt.question_id, tg.id, tg.name FROM question_tags qt JOIN tags tg ON tg.id = qt.tag_id
      WHERE qt.question_id IN (${placeholders(ids.length)}) ORDER BY lower(tg.name)`, ...ids);
    for (const r of rows) byID.get(str(r, "question_id"))?.tags.push({ id: str(r, "id"), name: str(r, "name") });
  }
}

export async function questionsByIds(c: Context, ids: string[]): Promise<Map<string, QuestionView>> {
  const result = new Map<string, QuestionView>();
  for (const batch of chunks(ids)) {
    const rows = await c.db.query(`${questionSelect} WHERE q.deleted_at IS NULL AND q.id IN (${placeholders(batch.length)})`, ...batch);
    for (const r of rows) result.set(str(r, "id"), questionFromRow(r));
  }
  return result;
}

export function page<T>(rows: Row[], limit: number, offset: number, convert: (r: Row) => T): Page<T> {
  return { items: rows.slice(0, limit).map(convert), nextCursor: rows.length > limit ? String(offset + limit) : undefined };
}

async function listQuestions(c: Context, deleted: boolean): Promise<Page<QuestionView>> {
  const where: string[] = [deleted ? "q.deleted_at IS NOT NULL" : "q.deleted_at IS NULL"];
  const args: SqlValue[] = [];
  const add = (condition: string, ...values: SqlValue[]) => { where.push(condition); args.push(...values); };
  if (deleted && c.actor.role !== "admin") add("q.deleted_by = ?", c.actor.userId);
  const group = query(c, "type");
  if (group === "mcq") add("q.type IN ('mcq_single', 'mcq_multi')");
  if (group === "descriptive") add("q.type = 'descriptive'");
  const search = query(c, "q");
  if (search) add("(q.stem LIKE ? OR q.options_json LIKE ? OR q.model_answer LIKE ?)", ...Array<string>(3).fill(`%${search}%`));
  const languages = csv(query(c, "language"));
  if (languages.length) add(`q.language${inJson}`, JSON.stringify(languages));
  const difficulties = csv(query(c, "difficulty")).map((s) => readInt(trimSpace(s))).filter((n) => n >= 1 && n <= 5);
  if (difficulties.length) add(`q.difficulty${inJson}`, JSON.stringify(difficulties));
  const marks = parseFloatCell(query(c, "marks"));
  if (marks !== undefined) add("q.marks = ?", marks);
  for (const kind of kinds) {
    const requested = csv(query(c, kind));
    const regular = requested.filter((s) => s !== "other");
    const checks: string[] = [];
    if (regular.length) {
      checks.push(classificationMatch(kind, inJson));
      args.push(JSON.stringify(regular));
    }
    if (requested.includes("other")) checks.push(`NOT ${classificationMatch(kind, " IS NOT NULL")}`);
    if (checks.length) where.push(`(${checks.join(" OR ")})`);
  }
  if (/^(?:1|t|T|true|TRUE|True)$/.test(query(c, "untagged"))) add(untagged("q"));
  const inclusions = csv(query(c, "inclusion")).filter((value) => ["must_include", "preferred", "optional"].includes(value));
  if (inclusions.length) add(`q.inclusion${inJson}`, JSON.stringify(inclusions));
  const creator = query(c, "createdBy"), status = query(c, "status");
  if (creator) add("q.created_by = ?", creator);
  if (status) add("q.status = ?", status);
  const usage = query(c, "usage");
  if (usage === "used") add("q.usage_count > 0");
  if (usage === "unused") add("q.usage_count = 0");
  const from = query(c, "from"), to = query(c, "to");
  if (from) add("q.created_at >= ?", from);
  if (to) add("q.created_at <= ?", `${to}T23:59:59.999Z`);
  const exclude = csv(query(c, "exclude"));
  if (exclude.length) add("q.id NOT IN (SELECT value FROM json_each(?))", JSON.stringify(exclude));
  const sort = query(c, "sort");
  const order = sort === "oldest" ? "q.created_at ASC, q.id ASC"
    : sort === "difficulty" ? "q.difficulty ASC, q.created_at DESC, q.id"
    : sort === "usage" ? "q.usage_count ASC, q.created_at DESC, q.id"
    : "q.created_at DESC, q.id DESC";
  const limit = clampLimit(readInt(query(c, "limit"))), offset = readInt(query(c, "cursor"));
  const condition = where.join(" AND ");
  const [rows, count] = await Promise.all([
    c.db.query(`${questionSelect} WHERE ${condition} ORDER BY ${order} LIMIT ? OFFSET ?`, ...args, limit + 1, offset),
    c.db.one(`SELECT COUNT(*) AS n FROM questions q WHERE ${condition}`, ...args),
  ]);
  const p = page(rows, limit, offset, questionFromRow);
  p.total = count ? num(count, "n") : 0;
  await attachTags(c, p.items);
  return p;
}

async function loadQuestion(c: Context, qid: string, deleted?: boolean): Promise<{ q: QuestionView; hash: string }> {
  const state = deleted === undefined ? "" : deleted ? " AND q.deleted_at IS NOT NULL" : " AND q.deleted_at IS NULL";
  const row = await c.db.one(`${questionSelect} WHERE q.id = ?${state}`, qid);
  if (!row) throw notFound("Question");
  const q = questionFromRow(row);
  await attachTags(c, [q]);
  return { q, hash: str(row, "content_hash") };
}

export async function getQuestion(c: Context, qid: string, activeOnly = false): Promise<QuestionView> {
  const { q } = await loadQuestion(c, qid, activeOnly ? false : undefined);
  const row = await c.db.one(`SELECT COUNT(DISTINCT pi.paper_id) AS n FROM paper_items pi JOIN papers p ON p.id = pi.paper_id
    WHERE pi.question_id = ? AND pi.deleted_at IS NULL AND p.deleted_at IS NULL`, qid);
  q.usedInPapers = row ? num(row, "n") : 0;
  return q;
}

export const normStatus = (status: string) => status === "draft" ? "draft" : "active";
const normScoring = (scoring: string) => scoring === "partial" ? "partial" : "all_or_nothing";
const encOptions = (q: ValidQuestion) => isMCQ(q.type) ? JSON.stringify(q.options) : null;

function classificationStatements(qid: string, classes: Classifications): Statement[] {
  return kinds.flatMap((kind) => classes[`${kind}s`].map((value) =>
    stmt(`INSERT INTO question_${kind}s(question_id, ${kind}_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, qid, value),
  ));
}

export async function resolveClassifications(resolver: TaxResolver, q: ValidQuestion): Promise<Classifications> {
  return { ...await resolver.classifications(q.subject, q.topic), tags: await resolver.tags(q.tags) };
}

export function insertQuestionStatements(c: Context, qid: string, q: ValidQuestion, classes: Classifications,
  status: string, scoring: string, batchID: string | null, sourceRef: string): Statement[] {
  const now = c.now().toISOString();
  return [
    stmt(`INSERT INTO questions(id, type, stem, options_json, model_answer, explanation, notes, marks, difficulty,
      subject_id, topic_id, has_tags, status, scoring_mode, source, source_ref, content_hash, import_batch_id, created_at, created_by, updated_at, updated_by, negative_mark, language, inclusion)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    qid, q.type, q.stem, encOptions(q), nullableText(q.modelAnswer), nullableText(q.explanation), nullableText(q.notes), q.marks, q.difficulty,
    classes.subjects[0] ?? null, classes.topics[0] ?? null, classes.tags.length > 0, status, scoring, nullableText(q.source), nullableText(sourceRef),
    q.hash, batchID, now, c.actor.userId, now, c.actor.userId, q.negativeMark, q.language, q.inclusion),
    ...classificationStatements(qid, classes),
  ];
}

const activeByHash = (c: Context, hash: string, exceptID = "") =>
  c.db.one("SELECT id FROM questions WHERE content_hash = ? AND deleted_at IS NULL AND id <> ?", hash, exceptID);
const duplicateMessage = "This question already exists in the bank";
const versionConflict = (current?: QuestionView) => new ApiError(
  409, "version_conflict", "Someone else saved a newer version. Review both versions and save again.", current,
);

async function createQuestion(c: Context): Promise<QuestionView> {
  const inQ = decode(questionSchema, await c.body());
  const q = await validateBankInput(inQ);
  const match = await activeByHash(c, q.hash);
  if (match) throw duplicate(duplicateMessage, { existingId: str(match, "id") });
  const classes = await resolveClassifications(new TaxResolver(c), q);
  const qid = id();
  try {
    await c.db.batch(...insertQuestionStatements(c, qid, q, classes, normStatus(inQ.status), normScoring(inQ.scoringMode), null, ""),
      c.audit("questions.create", "question", qid, undefined, { type: q.type, stem: q.stem }));
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate(duplicateMessage);
    throw error;
  }
  return getQuestion(c, qid);
}

function snapshotOf(q: QuestionView): QuestionInput {
  return {
    type: q.type, stem: q.stem, language: q.language, options: q.options ?? null, modelAnswer: q.modelAnswer ?? "",
    explanation: q.explanation ?? "", notes: q.notes ?? "", marks: q.marks, negativeMark: q.negativeMark,
    difficulty: q.difficulty, subject: q.subjects.join("; "), topic: q.topics.join("; "),
    tags: q.tags.length ? q.tags.map((t) => t.name) : null, status: q.status, scoringMode: q.scoringMode, source: q.source ?? "", version: q.version,
    inclusion: q.inclusion,
  };
}

function mergePartial(q: QuestionView, values: QuestionInput): QuestionInput {
  const current = snapshotOf(q);
  return {
    ...current, stem: values.stem || current.stem, language: values.language || current.language,
    options: values.options ?? current.options, modelAnswer: values.modelAnswer || current.modelAnswer, marks: values.marks || current.marks,
    negativeMark: values.negativeMark ?? current.negativeMark, difficulty: values.difficulty || current.difficulty,
    tags: values.tags ?? current.tags, subject: values.subject || current.subject, topic: values.topic || current.topic,
    status: values.status || current.status, inclusion: values.inclusion || current.inclusion,
  };
}

export async function updateQuestion(c: Context, qid: string, input: unknown, partial: boolean): Promise<QuestionView> {
  let inQ = decode(questionSchema, input);
  const { q: cur, hash } = await loadQuestion(c, qid, false);
  if (inQ.version && inQ.version !== cur.version) throw versionConflict(cur);
  if (partial) inQ = mergePartial(cur, inQ);
  inQ.negativeMark ??= cur.negativeMark;
  if (!trimSpace(inQ.inclusion)) inQ.inclusion = cur.inclusion;
  if (!trimSpace(inQ.language)) inQ.language = cur.language;
  const q = await validateBankInput(inQ);
  if (q.hash !== hash) {
    const match = await activeByHash(c, q.hash, qid);
    if (match) throw duplicate(duplicateMessage, { existingId: str(match, "id") });
  }
  const classes = await resolveClassifications(new TaxResolver(c), q);
  const now = c.now().toISOString(), uid = c.actor.userId;
  const snapshot = snapshotOf(cur);
  try {
    const updated = await c.db.guarded(stmt(`UPDATE questions SET type = ?, stem = ?, options_json = ?, model_answer = ?, explanation = ?, notes = ?, marks = ?,
      difficulty = ?, subject_id = ?, topic_id = ?, has_tags = ?, status = ?, scoring_mode = ?, source = ?, content_hash = ?,
      updated_at = ?, updated_by = ?, negative_mark = ?, language = ?, inclusion = ?, version = version + 1 WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    q.type, q.stem, encOptions(q), nullableText(q.modelAnswer), nullableText(q.explanation), nullableText(q.notes), q.marks, q.difficulty,
    classes.subjects[0] ?? null, classes.topics[0] ?? null, classes.tags.length > 0, normStatus(inQ.status), normScoring(inQ.scoringMode),
    nullableText(q.source), q.hash, now, uid, q.negativeMark, q.language, q.inclusion, qid, cur.version),
    stmt(`INSERT INTO question_versions(id, question_id, version_no, snapshot_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(question_id, version_no) DO NOTHING`, id(), qid, cur.version, JSON.stringify(snapshot), now, uid),
    ...kinds.map((kind) => stmt(`DELETE FROM question_${kind}s WHERE question_id = ?`, qid)),
    ...classificationStatements(qid, classes),
    c.audit("questions.update", "question", qid, snapshot, inQ));
    if (!updated) {
      const latest = await loadQuestion(c, qid, false).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return undefined;
        throw error;
      });
      throw versionConflict(latest?.q);
    }
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate(duplicateMessage);
    throw error;
  }
  return getQuestion(c, qid);
}

async function deleteQuestion(c: Context): Promise<void> {
  const qid = c.param("id");
  const { q } = await loadQuestion(c, qid, false);
  await c.db.batch(
    stmt("UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ? AND deleted_at IS NULL", c.now().toISOString(), c.actor.userId, qid),
    c.audit("questions.delete", "question", qid, { stem: q.stem }),
  );
}

async function restoreQuestion(c: Context): Promise<QuestionView> {
  const qid = c.param("id");
  const { q, hash } = await loadQuestion(c, qid, true);
  if (c.actor.role !== "admin" && q.deletedBy !== c.actor.userId) throw new ApiError(403, "forbidden", "You can restore only questions you deleted");
  const match = await activeByHash(c, hash, qid);
  if (match) throw duplicate("An active duplicate was added after this question was deleted", { existingId: str(match, "id") });
  try {
    await c.db.batch(
      stmt("UPDATE questions SET deleted_at = NULL, deleted_by = NULL, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?",
        c.now().toISOString(), c.actor.userId, qid),
      c.audit("questions.restore", "question", qid),
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate("An active duplicate exists");
    throw error;
  }
  return getQuestion(c, qid);
}

async function questionVersions(c: Context) {
  const rows = await c.db.query(`SELECT v.*, u.full_name FROM question_versions v LEFT JOIN users u ON u.id = v.created_by
    WHERE v.question_id = ? ORDER BY v.version_no DESC`, c.param("id"));
  return rows.map((r) => ({
    versionNo: num(r, "version_no"), snapshot: decode(questionSchema, json(r, "snapshot_json", {})), createdAt: str(r, "created_at"),
    createdBy: nullableStr(r, "created_by"), createdByName: str(r, "full_name"),
  }));
}

async function restoreVersion(c: Context): Promise<QuestionView> {
  const qid = c.param("id"), version = readInt(c.param("n"));
  const row = await c.db.one("SELECT snapshot_json FROM question_versions WHERE question_id = ? AND version_no = ?", qid, version);
  if (!row) throw notFound("Version");
  const inQ = decode(questionSchema, json(row, "snapshot_json", {}));
  const { q } = await loadQuestion(c, qid, false);
  return updateQuestion(c, qid, { ...inQ, version: q.version, negativeMark: inQ.negativeMark ?? 0 }, false);
}

const bulkSchema = z.object({ ids: strings, action: text, subject: text, topic: text, tags: strings, difficulty: integer, marks: number, status: text, inclusion: text });
async function bulkQuestions(c: Context): Promise<{ updated: number }> {
  const input = decode(bulkSchema, await c.body());
  if (!input.ids.length || input.ids.length > 500) throw invalid("ids", "Select 1 to 500 questions");
  const now = c.now().toISOString(), uid = c.actor.userId;
  const resolver = new TaxResolver(c);
  const statements: Statement[] = [];
  for (const ids of chunks(input.ids, 80)) {
    const inSet = `IN (${placeholders(ids.length)})`;
    const update = (set: string, ...values: SqlValue[]) => statements.push(stmt(
      `UPDATE questions SET ${set}, updated_at = ?, updated_by = ?, version = version + 1 WHERE deleted_at IS NULL AND id ${inSet}`,
      ...values, now, uid, ...ids,
    ));
    const replace = (kind: Kind, value: string | null) => {
      statements.push(stmt(`DELETE FROM question_${kind}s WHERE question_id IN (SELECT id FROM questions WHERE deleted_at IS NULL AND id ${inSet})`, ...ids));
      if (value !== null) statements.push(stmt(`INSERT INTO question_${kind}s(question_id, ${kind}_id)
        SELECT id, ? FROM questions WHERE deleted_at IS NULL AND id ${inSet}`, value, ...ids));
    };
    switch (input.action) {
      case "set_subject": {
        const subjectId = await resolver.resolve("subject", input.subject);
        update("subject_id = ?", subjectId);
        replace("subject", subjectId);
        break;
      }
      case "set_topic": {
        const subjectId = await resolver.resolve("subject", input.subject);
        const topicId = await resolver.resolve("topic", input.topic, subjectId);
        if (subjectId !== null) {
          update("subject_id = ?, topic_id = ?", subjectId, topicId);
          replace("subject", subjectId);
        } else update("topic_id = ?", topicId);
        replace("topic", topicId);
        break;
      }
      case "add_tags":
      case "remove_tags": {
        const tagIds = await resolver.tags(input.tags);
        if (tagIds.length) {
          statements.push(input.action === "add_tags"
            ? stmt(`INSERT INTO question_tags(question_id, tag_id) SELECT q.id, t.value FROM questions q CROSS JOIN json_each(?) t
                WHERE q.deleted_at IS NULL AND q.id ${inSet} ON CONFLICT DO NOTHING`, JSON.stringify(tagIds), ...ids)
            : stmt(`DELETE FROM question_tags WHERE question_id ${inSet} AND tag_id${inJson}`, ...ids, JSON.stringify(tagIds)));
        }
        update("has_tags = CASE WHEN EXISTS (SELECT 1 FROM question_tags x WHERE x.question_id = questions.id) THEN 1 ELSE 0 END");
        break;
      }
      case "set_difficulty":
        if (input.difficulty < 1 || input.difficulty > 5) throw invalid("difficulty", "Must be 1 to 5");
        update("difficulty = ?", input.difficulty);
        break;
      case "set_marks":
        if (input.marks <= 0) throw invalid("marks", "Must be a positive number");
        update("marks = ?", Math.round(input.marks * 100) / 100);
        break;
      case "set_status":
        update("status = ?", normStatus(input.status));
        break;
      case "set_inclusion": {
        const inclusion = parseInclusion(input.inclusion);
        if (!inclusion) throw invalid("inclusion", "Choose must include, preferred or optional");
        update("inclusion = ?", inclusion);
        break;
      }
      case "delete":
        statements.push(stmt(`UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE deleted_at IS NULL AND id ${inSet}`, now, uid, ...ids));
        break;
      default:
        throw invalid("action", "Unknown bulk action");
    }
  }
  await c.db.batch(...statements, c.audit("questions.bulk", "question", "", undefined, input));
  return { updated: input.ids.length };
}

const filtersSchema = z.object({
  languages: strings, includeSubjectIds: strings, excludeSubjectIds: strings, includeTopicIds: strings, excludeTopicIds: strings,
  includeTagIds: strings, excludeTagIds: strings, includeUntagged: z.boolean().nullish().transform((v) => v ?? true),
  excludeUsedWithinDays: integer,
});
const availabilitySchema = z.object({ filters: filtersSchema.nullish(), excludeUsedWithinDays: integer });
const filterKinds = { subject: "Subject", topic: "Topic", tag: "Tag" } as const;

export function generationFilters(filters: unknown, alias: string, now: Date, excludeUsedWithinDays?: number): { sql: string; args: SqlValue[] } {
  if (!/^[a-zA-Z_]\w*$/.test(alias)) throw new Error("Invalid question table alias");
  const f = decode(filtersSchema, filters);
  const where = [`${alias}.deleted_at IS NULL`, `${alias}.status = 'active'`];
  const args: SqlValue[] = [];
  if (f.languages.length) {
    where.push(`${alias}.language${inJson}`);
    args.push(JSON.stringify(f.languages));
  }
  const notTagged = untagged(alias);
  const withIncludes = [`NOT ${notTagged}`];
  for (const kind of kinds) {
    const ids = f[`include${filterKinds[kind]}Ids`];
    if (ids.length) {
      withIncludes.push(classificationMatch(kind, inJson, alias));
      args.push(JSON.stringify(ids));
    }
  }
  const tagged = withIncludes.length === 1 ? withIncludes[0] : `(${withIncludes.join(" AND ")})`;
  where.push(f.includeUntagged ? `(${notTagged} OR ${tagged})` : tagged!);
  for (const kind of kinds) {
    const ids = f[`exclude${filterKinds[kind]}Ids`];
    if (ids.length) {
      where.push(`NOT ${classificationMatch(kind, inJson, alias)}`);
      args.push(JSON.stringify(ids));
    }
  }
  const days = excludeUsedWithinDays ?? f.excludeUsedWithinDays;
  if (days > 0) {
    const since = new Date(now.getTime() - days * 86_400_000);
    if (!Number.isNaN(since.getTime())) {
      where.push(`(${alias}.last_used_at IS NULL OR ${alias}.last_used_at < ?)`);
      args.push(since.toISOString());
    }
  }
  return { sql: where.join(" AND "), args };
}

async function availability(c: Context) {
  let filters: unknown;
  let days: number;
  if (c.request.method === "POST") {
    const input = decode(availabilitySchema, await c.body());
    filters = input.filters;
    days = input.excludeUsedWithinDays;
  } else {
    const raw = query(c, "filters");
    days = readInt(query(c, "excludeUsedWithinDays"));
    if (raw) {
      try {
        filters = filtersSchema.parse(JSON.parse(raw) ?? {});
      } catch {
        throw invalid("filters", "Invalid filters JSON");
      }
    }
  }
  const { sql, args } = generationFilters(filters, "q", c.now(), days);
  const rows = await c.db.query(`SELECT q.type, q.difficulty, q.inclusion, COUNT(*) AS n FROM questions q WHERE ${sql}
    GROUP BY q.type, q.difficulty, q.inclusion`, ...args);
  const counts = () => ({ must_include: 0, preferred: 0, optional: 0 });
  const result = { mcq: [0, 0, 0, 0, 0], descriptive: [0, 0, 0, 0, 0], inclusion: { mcq: counts(), descriptive: counts() } };
  for (const r of rows) {
    const index = num(r, "difficulty") - 1;
    if (index >= 0 && index < 5) {
      const key = isMCQ(str(r, "type")) ? "mcq" : "descriptive";
      result[key][index] = (result[key][index] ?? 0) + num(r, "n");
      const inclusion = parseInclusion(str(r, "inclusion")) ?? "optional";
      result.inclusion[key][inclusion] += num(r, "n");
    }
  }
  return result;
}

const patchSchema = questionSchema.extend({ partial: flag });
export function registerQuestions(router: Router): void {
  router.route("GET", BANK, "staff", (c) => listQuestions(c, false));
  router.route("GET", `${BANK}/deleted`, "staff", (c) => listQuestions(c, true));
  router.route("POST", BANK, "staff", createQuestion);
  router.route("GET", `${BANK}/availability`, "staff", availability);
  router.route("POST", `${BANK}/availability`, "staff", availability);
  router.route("POST", `${BANK}/bulk`, "staff", bulkQuestions);
  router.route("GET", `${BANK}/:id`, "staff", (c) => getQuestion(c, c.param("id")));
  router.route("PATCH", `${BANK}/:id`, "staff", async (c) => {
    const input = decode(patchSchema, await c.body());
    return updateQuestion(c, c.param("id"), input, input.partial);
  });
  router.route("DELETE", `${BANK}/:id`, "staff", deleteQuestion);
  router.route("POST", `${BANK}/:id/restore`, "staff", restoreQuestion);
  router.route("GET", `${BANK}/:id/versions`, "staff", questionVersions);
  router.route("POST", `${BANK}/:id/versions/:n/restore`, "staff", restoreVersion);
}
