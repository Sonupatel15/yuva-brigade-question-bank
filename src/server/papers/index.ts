import { z } from "zod";
import {
  ApiError, bool, clampLimit, conflict, forbidden, id, invalid, json, notFound, num, parse, stmt, str,
  type Context, type Router, type Row, type SqlValue, type Statement,
} from "../core.ts";
import { getQuestion, questionsByIds, updateQuestion, validateQuestionInput, type QuestionView } from "../question-bank/index.ts";
import { sharedWhere, staffAccess, type StaffAccess } from "../sharing.ts";
import {
  answerLayoutSchema, answerLinesSchema, classificationMatch, compare, detailsSchema, distribute, flag, generateSchema, groupTypes, identity,
  insufficientQuestions, int, isMCQ, levels, newSeed, normaliseGenerate, paperCandidates, PaperRandom, pageSizeSchema,
  round2, sectionOf, selectWithInclusion, text, texts, type GenerateInput, type PaperDetails, type Section,
} from "./generator.ts";
import { isAdmin, loadTemplate, personalTemplateId, registerTemplates, templateFromRow } from "./templates.ts";
import { paperBranding } from "../../shared/paper-branding.ts";
import { formatOptionLabel, lineSpacingFactor, marginPoints } from "../../shared/paper-design.ts";
import { answerFooterReserve, answerLayoutFrom, fillAnswerLines, isPageSize, type AnswerLayout } from "../../shared/paper-layout.ts";
import { fillLabel, isLabelLanguage, resolveLabels, sectionLetter } from "../../shared/paper-labels.ts";
import { compareSetCodes, maxDistinctSets, nthPermutation, setCode, setLimitExplanation } from "../../shared/paper-sets.ts";

type Option = { text: string; correct: boolean };
export interface PaperItem {
  id: string;
  questionId: string;
  questionVersionNo: number;
  section: Section;
  position: number;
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
  isPinned: boolean;
  isEdited: boolean;
  answerLines: number;
  scoringMode?: string;
}

type RoomRef = { id: string; code: string; title: string; status: string };
export interface PaperView extends StaffAccess {
  id: string;
  publicId: string;
  title: string;
  details: PaperDetails;
  templateId: string;
  answerLines?: number;
  answerLayout?: AnswerLayout;
  pageSize?: string;
  selectionMode: string;
  config?: Partial<GenerateInput>;
  seed: number;
  status: string;
  revision: number;
  parentPaperId?: string;
  totalMarks: number;
  negativeMarkOverride?: number;
  mcqCount: number;
  descriptiveCount: number;
  level?: number;
  generationNotes: string[];
  keptAt?: string;
  finalisedAt?: string;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  updatedAt: string;
  version: number;
  items?: PaperItem[];
  sets: string[];
  rooms: RoomRef[];
  exportCount: number;
}

type SetOrder = { mcq: string[]; descriptive: string[]; options: Record<string, number[]> };
const emptySet = (): SetOrder => ({ mcq: [], descriptive: [], options: {} });
const emptyAccess: StaffAccess = { canShare: false, canEdit: false, canGrade: false };
const optStr = (value: string | undefined) => value?.trim() || null;
const time = (c: Context) => c.now().toISOString();
const paperSelect = "SELECT p.*, u.full_name AS created_by_name FROM papers p LEFT JOIN users u ON u.id = p.created_by";
const paperDeduction = `CASE WHEN pi.section = 'mcq' AND json_extract(p.config_json, '$.negativeMarkMode') = 'percentage'
  THEN ROUND(pi.marks * json_extract(p.config_json, '$.negativeMarkOverride') / 100.0, 2) ELSE pi.negative_mark END`;

function paperFromRow(row: Row, access: StaffAccess = emptyAccess): PaperView {
  const config = json<Partial<GenerateInput> | undefined>(row, "config_json", undefined);
  return {
    ...access, id: str(row, "id"), publicId: str(row, "public_id"), title: str(row, "title"),
    details: { ...detailsSchema.parse({}), ...json<Partial<PaperDetails>>(row, "details_json", {}) },
    templateId: str(row, "template_id"), answerLines: config?.answerLines,
    answerLayout: config?.answerLayout ? answerLayoutFrom(config) : undefined, pageSize: config?.pageSize, selectionMode: str(row, "selection_mode"), config, seed: num(row, "seed"),
    status: str(row, "status"), revision: num(row, "revision"), parentPaperId: str(row, "parent_paper_id") || undefined,
    totalMarks: num(row, "total_marks"), negativeMarkOverride: row.negative_mark_override == null ? undefined : num(row, "negative_mark_override"),
    mcqCount: num(row, "mcq_count"), descriptiveCount: num(row, "descriptive_count"),
    level: config?.difficultyMode === "custom" ? undefined : config?.level || undefined,
    generationNotes: json<string[]>(row, "generation_notes", []),
    keptAt: str(row, "kept_at") || undefined, finalisedAt: str(row, "finalised_at") || undefined,
    createdAt: str(row, "created_at"), createdBy: str(row, "created_by"),
    createdByName: str(row, "created_by_name") || undefined, updatedAt: str(row, "updated_at"),
    version: num(row, "version"), sets: [], rooms: [], exportCount: 0,
  };
}

function itemFromRow(row: Row): PaperItem {
  const options = json<Option[] | null>(row, "options_json", null);
  return {
    id: str(row, "id"), questionId: str(row, "question_id"), questionVersionNo: num(row, "question_version_no"),
    section: str(row, "section") === "mcq" ? "mcq" : "descriptive",
    position: num(row, "position"), type: str(row, "type"), stem: str(row, "stem"), language: str(row, "language"),
    options: options?.length ? options : undefined, modelAnswer: str(row, "model_answer") || undefined,
    explanation: str(row, "explanation") || undefined, notes: str(row, "notes") || undefined,
    marks: num(row, "marks"), negativeMark: num(row, "effective_deduction"), difficulty: num(row, "difficulty"),
    isPinned: bool(row, "is_pinned"), isEdited: bool(row, "is_edited"), answerLines: num(row, "answer_lines"),
    scoringMode: str(row, "q_scoring") || undefined,
  };
}

function sortItems(items: PaperItem[]) {
  return items.sort((a, b) => a.section === b.section ? a.position - b.position : a.section === "mcq" ? -1 : 1);
}

function totals(items: PaperItem[]) {
  let marks = 0, mcq = 0, desc = 0;
  for (const item of items) {
    marks += item.marks;
    if (item.section === "mcq") mcq++;
    else desc++;
  }
  return [round2(marks), mcq, desc] as const;
}

async function nextPublicId(c: Context) {
  const row = await c.db.one("UPDATE counters SET value = value + 1 WHERE name = 'paper_public_id' RETURNING value");
  if (!row) throw new Error("counter paper_public_id missing");
  return `QP-${c.now().getUTCFullYear()}-${String(num(row, "value")).padStart(6, "0")}`;
}

type PaperMarking = Pick<Partial<GenerateInput>, "marksOverride" | "negativeMarkMode" | "negativeMarkOverride">;

function paperMarking(paper: PaperView): PaperMarking {
  return { ...paper.config, negativeMarkOverride: paper.negativeMarkOverride };
}

function checkItemDeduction(item: Pick<PaperItem, "negativeMark" | "marks" | "stem">, field: string) {
  if (item.negativeMark > item.marks) {
    const question = item.stem.length > 80 ? `${item.stem.slice(0, 77)}...` : item.stem;
    throw invalid(field, `The ${item.negativeMark}-mark deduction for "${question}" exceeds its ${item.marks} available marks. Reduce the deduction or increase the question's marks.`);
  }
}

function snapshotItem(question: QuestionView, position: number, pinned: boolean, lines: number, marking: PaperMarking, fixedMarks?: number): PaperItem {
  const section = sectionOf(question.type);
  const item: PaperItem = {
    id: id(), questionId: question.id, questionVersionNo: question.version,
    section, position, type: question.type, stem: question.stem, language: question.language,
    options: question.options, modelAnswer: question.modelAnswer, explanation: question.explanation,
    notes: question.notes, marks: fixedMarks ?? (marking.marksOverride?.[section] || question.marks),
    negativeMark: section === "mcq" && marking.negativeMarkMode !== "percentage" ? marking.negativeMarkOverride ?? question.negativeMark : 0,
    difficulty: question.difficulty, isPinned: pinned, isEdited: false, answerLines: section === "mcq" ? 0 : lines,
  };
  checkItemDeduction(item, "negativeMarkOverride");
  return item;
}

function insertItem(c: Context, paperId: string, item: PaperItem): Statement {
  const now = time(c);
  return stmt(`INSERT INTO paper_items(id, paper_id, question_id, question_version_no, section, position, type, stem, options_json,
    model_answer, explanation, notes, marks, difficulty, is_pinned, is_edited, answer_lines, created_at, updated_at, negative_mark, language)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  item.id, paperId, item.questionId, item.questionVersionNo, item.section, item.position, item.type, item.stem,
  isMCQ(item.type) ? JSON.stringify(item.options ?? null) : null, optStr(item.modelAnswer), optStr(item.explanation), optStr(item.notes),
  item.marks, item.difficulty, item.isPinned, item.isEdited, item.answerLines, now, now, item.negativeMark, item.language);
}

/** Above this many possible question orders, random shuffles practically never repeat; below it we enumerate. */
const enumerableOrders = 5040;

/**
 * Question orders for every set. Set A keeps the paper order. When questions are shuffled, every set gets a
 * question order no other set has, as long as mcq! x descriptive! allows it (option order is not counted).
 */
export function setOrders(seed: number, salt: number, sets: number, shuffle: boolean, mcqCount: number, descCount: number) {
  const orders: Array<{ mcq: number[]; descriptive: number[] }> = [];
  const seen = new Set<string>();
  const key = (order: { mcq: number[]; descriptive: number[] }) => `${order.mcq.join(",")}|${order.descriptive.join(",")}`;
  const total = maxDistinctSets(mcqCount, descCount, Number.MAX_SAFE_INTEGER);
  const mcqOrders = maxDistinctSets(mcqCount, 0, Number.MAX_SAFE_INTEGER);
  let spare: number[] | undefined;
  for (let index = 0; index < sets; index++) {
    const rng = new PaperRandom(BigInt(seed) + BigInt(index * 7919 + salt));
    let order = { mcq: identity(mcqCount), descriptive: identity(descCount) };
    if (index && shuffle) {
      order = { mcq: rng.shuffle(identity(mcqCount)), descriptive: rng.shuffle(identity(descCount)) };
      for (let attempt = 0; seen.has(key(order)) && attempt < 64; attempt++) {
        order = { mcq: rng.shuffle(order.mcq), descriptive: rng.shuffle(order.descriptive) };
      }
      if (seen.has(key(order)) && total <= enumerableOrders && seen.size < total) {
        // Few orders are possible: pick a random unused one from the full list.
        spare ??= rng.shuffle(identity(total));
        const next = spare.find((k) => !seen.has(key({ mcq: nthPermutation(mcqCount, k % mcqOrders), descriptive: nthPermutation(descCount, Math.floor(k / mcqOrders)) })));
        if (next !== undefined) order = { mcq: nthPermutation(mcqCount, next % mcqOrders), descriptive: nthPermutation(descCount, Math.floor(next / mcqOrders)) };
      }
    }
    seen.add(key(order));
    orders.push(order);
  }
  return orders;
}

function setStatements(c: Context, paperId: string, seed: number, salt: number, config: Partial<GenerateInput> | undefined, items: PaperItem[]) {
  const { sets = 1, shuffleQuestions = true, shuffleOptions = false } = config ?? {};
  const mcq = items.filter((item) => item.section === "mcq");
  const desc = items.filter((item) => item.section === "descriptive");
  const orders = setOrders(seed, salt, sets, shuffleQuestions, mcq.length, desc.length);
  return orders.map((positions, index) => {
    const order = emptySet();
    const rng = new PaperRandom(BigInt(seed) + BigInt(index * 7919 + salt) + 1n);
    for (const item of positions.mcq.map((i) => mcq[i]!)) {
      order.mcq.push(item.id);
      const options = identity(item.options?.length ?? 0);
      order.options[item.id] = index && shuffleOptions ? rng.shuffle(options) : options;
    }
    order.descriptive = positions.descriptive.map((i) => desc[i]!.id);
    return stmt(`INSERT INTO paper_sets(id, paper_id, set_code, order_json, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(paper_id, set_code) DO UPDATE SET order_json = excluded.order_json`,
    id(), paperId, setCode(index), JSON.stringify(order), time(c));
  });
}

async function generatePaper(c: Context, input: GenerateInput) {
  const config = normaliseGenerate(input);
  const template = templateFromRow(await loadTemplate(c, config.templateId || await personalTemplateId(c)));
  config.templateId = template.id;
  const settings = await c.settings();
  config.seed ||= newSeed();
  const rng = new PaperRandom(config.seed);
  const pinnedIds = config.pinnedQuestionIds ?? [];
  const pinned = await questionsByIds(c, pinnedIds);
  const seen = new Set<string>();
  const chosen: Record<Section, QuestionView[]> = { mcq: [], descriptive: [] };
  for (const key of pinnedIds) {
    const q = pinned.get(key);
    if (!q) throw invalid("pinnedQuestionIds", "A selected question no longer exists or was deleted");
    if (config.filters.languages?.length && !config.filters.languages.includes(q.language)) {
      throw invalid("pinnedQuestionIds", "A selected question does not match the language filter");
    }
    if (seen.has(key)) continue;
    seen.add(key);
    chosen[sectionOf(q.type)].push(q);
  }
  const notes: string[] = [];
  if (config.selectionMode !== "manual") {
    if (chosen.mcq.length > config.mcqCount || chosen.descriptive.length > config.descriptiveCount) {
      throw invalid("pinnedQuestionIds", "More questions are pinned than the requested counts");
    }
    const shortfalls = [];
    const picks: Record<Section, string[]> = { mcq: [], descriptive: [] };
    for (const [section, label, count] of [
      ["mcq", "MCQs", config.mcqCount], ["descriptive", "descriptive questions", config.descriptiveCount],
    ] as const) {
      if (!count) continue;
      const targets = config.difficultyMode === "custom"
        ? levels.map((d) => config.custom[section]?.[d] ?? 0)
        : distribute(count, settings.difficultyTable[config.level] ?? []);
      const anchors = levels.map((d) => chosen[section].filter((q) => q.difficulty === d).length);
      const candidates = await paperCandidates(c, section, config.filters, config.excludeUsedWithinDays, seen);
      const pinnedMust = chosen[section].filter((q) => q.inclusion === "must_include").length;
      const result = selectWithInclusion(label, count, targets, anchors, candidates, rng, config.inclusion, pinnedMust);
      if ("shortfall" in result) shortfalls.push(result.shortfall);
      else {
        picks[section] = result.picked;
        notes.push(...result.notes);
      }
    }
    if (shortfalls.length) throw insufficientQuestions(shortfalls);
    const picked = await questionsByIds(c, [...picks.mcq, ...picks.descriptive]);
    for (const section of ["mcq", "descriptive"] as const) {
      for (const key of picks[section]) {
        const q = picked.get(key);
        if (!q) throw conflict("The question bank changed during generation; try again");
        chosen[section].push(q);
      }
    }
  }
  const items = (["mcq", "descriptive"] as const).flatMap((section) => {
    const questions = chosen[section];
    if (config.order === "random") rng.shuffle(questions);
    else if (config.order !== "as_picked") {
      questions.sort((a, b) => a.difficulty - b.difficulty ||
        compare(a.topicName?.toLowerCase() ?? "~", b.topicName?.toLowerCase() ?? "~"));
    }
    if (config.answerLayout) config.answerLines = config.answerLayout.lines ? config.answerLayout.linesPerQuestion : 0;
    return questions.map((q, index) => snapshotItem(q, index + 1, seen.has(q.id), config.answerLines, config));
  });
  if (!items.length) throw invalid("mcqCount", "The paper needs at least one question");
  const [, mcqTotal, descTotal] = totals(items);
  if (config.sets > maxDistinctSets(mcqTotal, descTotal)) {
    throw invalid("sets", `Too many sets: ${setLimitExplanation(mcqTotal, descTotal)} Reduce the number of sets or add questions.`);
  }
  const key = id();
  const publicId = await nextPublicId(c);
  const now = time(c);
  const [total, mcq, descriptive] = totals(items);
  await c.db.batch(stmt(`INSERT INTO papers(id, public_id, title, details_json, template_id, selection_mode, config_json, seed, status,
    total_marks, mcq_count, descriptive_count, generation_notes, created_at, created_by, updated_at, updated_by, negative_mark_override)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, key, publicId, config.details.title || config.details.examName || publicId,
  JSON.stringify(config.details), config.templateId, config.selectionMode, JSON.stringify(config), config.seed,
  total, mcq, descriptive, JSON.stringify(notes), now, c.actor.userId, now, c.actor.userId,
  config.negativeMarkMode === "percentage" ? null : config.negativeMarkOverride ?? null),
  ...items.map((item) => insertItem(c, key, item)),
  ...setStatements(c, key, config.seed, 1, config, items),
  c.audit("papers.generate", "paper", key, undefined, { publicId, mode: config.selectionMode, mcq, descriptive, seed: config.seed }));
  return getPaper(c, key);
}

export async function loadPaper(c: Context, key: string): Promise<PaperView> {
  const row = await c.db.one(`${paperSelect} WHERE p.id = ? AND p.deleted_at IS NULL`, key);
  if (!row) throw notFound("Paper");
  const access = await staffAccess(c, "papers", key, str(row, "created_by"));
  if (!access) throw notFound("Paper");
  return paperFromRow(row, access);
}

export async function loadPaperForEdit(c: Context, key: string): Promise<PaperView> {
  const paper = await loadPaper(c, key);
  if (!paper.canEdit) throw forbidden("You do not have edit access to this paper");
  return paper;
}

export async function paperItems(c: Context, paperId: string): Promise<PaperItem[]> {
  const rows = await c.db.query(`SELECT pi.*, q.scoring_mode AS q_scoring, ${paperDeduction} AS effective_deduction
    FROM paper_items pi JOIN papers p ON p.id = pi.paper_id LEFT JOIN questions q ON q.id = pi.question_id
    WHERE pi.paper_id = ? AND pi.deleted_at IS NULL ORDER BY pi.section DESC, pi.position`, paperId);
  return sortItems(rows.map(itemFromRow));
}

export async function paperHasDeductions(c: Context, paperId: string): Promise<boolean> {
  return !!await c.db.one(`SELECT 1 FROM paper_items pi JOIN papers p ON p.id = pi.paper_id
    WHERE pi.paper_id = ? AND pi.section = 'mcq' AND pi.deleted_at IS NULL AND (${paperDeduction}) > 0 LIMIT 1`, paperId);
}

function visibleRooms(c: Context) {
  if (isAdmin(c)) return { sql: "", args: [] as SqlValue[] };
  const shared = sharedWhere("rooms", "r.id", c.actor);
  return { sql: ` AND (r.created_by = ? OR ${shared.sql})`, args: [c.actor.userId, ...shared.args] };
}

async function attachRooms(c: Context, papers: PaperView[]) {
  const byId = new Map(papers.map((paper) => [paper.id, paper]));
  const keys = [...byId.keys()];
  const visibility = visibleRooms(c);
  for (let from = 0; from < keys.length; from += 86) {
    const chunk = keys.slice(from, from + 86);
    const rows = await c.db.query(`SELECT r.id, r.paper_id, r.code, r.title, r.status FROM rooms r
      WHERE r.deleted_at IS NULL AND r.paper_id IN (${chunk.map(() => "?").join(",")})${visibility.sql}
      ORDER BY r.created_at DESC`, ...chunk, ...visibility.args);
    for (const row of rows) {
      byId.get(str(row, "paper_id"))?.rooms.push({
        id: str(row, "id"), code: str(row, "code"), title: str(row, "title"), status: str(row, "status"),
      });
    }
  }
}

async function getPaper(c: Context, key: string): Promise<PaperView> {
  const paper = await loadPaper(c, key);
  const [items, sets, count] = await Promise.all([
    paperItems(c, key),
    c.db.query("SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY length(set_code), set_code", key),
    c.db.one("SELECT COUNT(*) AS n FROM exports WHERE paper_id = ?", key),
    attachRooms(c, [paper]),
  ]);
  if (items.length) paper.items = items;
  paper.sets = sets.map((row) => str(row, "set_code")).sort(compareSetCodes);
  paper.exportCount = count ? num(count, "n") : 0;
  return paper;
}

const queryInt = (value: string) => {
  const n = Number(value);
  return /^[+-]?\d+$/.test(value) && Number.isSafeInteger(n) ? n : 0;
};

async function listPapers(c: Context) {
  const where = ["p.deleted_at IS NULL"];
  const args: SqlValue[] = [];
  if (!isAdmin(c)) {
    const shared = sharedWhere("papers", "p.id", c.actor);
    where.push(`(p.created_by = ? OR ${shared.sql})`);
    args.push(c.actor.userId, ...shared.args);
  }
  const add = (condition: string, value: string) => {
    if (value) {
      where.push(condition);
      args.push(value);
    }
  };
  add("p.created_by = ?", c.q("createdBy"));
  add("p.status = ?", c.q("status"));
  const q = c.q("q").trim();
  if (q) {
    where.push("(p.public_id LIKE ? OR p.title LIKE ?)");
    args.push(`%${q}%`, `%${q}%`);
  }
  add("p.created_at >= ?", c.q("from"));
  const to = c.q("to");
  if (to) add("p.created_at <= ?", `${to}T23:59:59.999Z`);
  const hasSession = c.q("hasSession");
  if (hasSession === "yes" || hasSession === "no") {
    const visibility = visibleRooms(c);
    where.push(`${hasSession === "no" ? "NOT " : ""}EXISTS (SELECT 1 FROM rooms r
      WHERE r.paper_id = p.id AND r.deleted_at IS NULL${visibility.sql})`);
    args.push(...visibility.args);
  }
  add(`EXISTS (SELECT 1 FROM paper_items pi JOIN question_subjects x ON x.question_id = pi.question_id
    WHERE pi.paper_id = p.id AND pi.deleted_at IS NULL AND x.subject_id = ?)`, c.q("subject"));
  const languages = c.q("language");
  if (languages) add(`EXISTS (SELECT 1 FROM paper_items pi WHERE pi.paper_id = p.id AND pi.deleted_at IS NULL
    AND pi.language IN (SELECT value FROM json_each(?)))`, JSON.stringify(languages.split(",")));
  const cond = where.join(" AND ");
  const limit = clampLimit(queryInt(c.q("limit")));
  const offset = queryInt(c.q("cursor"));
  const [count, rows] = await Promise.all([
    c.db.one(`SELECT COUNT(*) AS n FROM papers p WHERE ${cond}`, ...args),
    c.db.query(`${paperSelect} WHERE ${cond} ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`, ...args, limit + 1, offset),
  ]);
  const items = await Promise.all(rows.slice(0, limit).map(async (row) => {
    const access = await staffAccess(c, "papers", str(row, "id"), str(row, "created_by"));
    return { ...paperFromRow(row, access), config: undefined };
  }));
  await attachRooms(c, items);
  return { items, total: count ? num(count, "n") : 0, nextCursor: rows.length > limit ? String(offset + limit) : undefined };
}

function incrementUsage(c: Context, paperId: string): Statement {
  return stmt(`UPDATE questions SET usage_count = usage_count + 1, last_used_at = ? WHERE id IN
    (SELECT question_id FROM paper_items WHERE paper_id = ? AND deleted_at IS NULL)`, time(c), paperId);
}

async function keepPaper(c: Context, key: string) {
  const paper = await loadPaperForEdit(c, key);
  if (paper.status === "draft") {
    const now = time(c);
    await c.db.guarded(stmt(`UPDATE papers SET status = 'kept', kept_at = ?, updated_at = ?, updated_by = ?,
      version = version + 1 WHERE id = ? AND status = 'draft' AND deleted_at IS NULL`, now, now, c.actor.userId, key),
    incrementUsage(c, key), c.audit("papers.keep", "paper", key));
  }
  return getPaper(c, key);
}

export function finalisePaperStatements(c: Context, paper: Pick<PaperView, "id" | "status">): [Statement, ...Statement[]] {
  const now = time(c);
  return [stmt(`UPDATE papers SET status = 'finalised', finalised_at = ?, finalised_by = ?, kept_at = COALESCE(kept_at, ?),
    updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND status = ? AND deleted_at IS NULL`,
  now, c.actor.userId, now, now, c.actor.userId, paper.id, paper.status),
  ...(paper.status === "draft" ? [incrementUsage(c, paper.id)] : []),
  c.audit("papers.finalise", "paper", paper.id)];
}

export async function finalisePaper(c: Context, key: string): Promise<PaperView> {
  while (true) {
    const paper = await loadPaperForEdit(c, key);
    if (paper.status === "finalised" || await c.db.guarded(...finalisePaperStatements(c, paper))) return getPaper(c, key);
  }
}

async function deletePaper(c: Context, key: string) {
  const paper = await loadPaper(c, key);
  if (!paper.canShare) throw forbidden("Only the owner or an administrator can delete this paper");
  const active = await c.db.one(`SELECT COUNT(*) AS n FROM rooms WHERE paper_id = ? AND deleted_at IS NULL
    AND status IN ('draft','scheduled','open')`, key);
  if (active && num(active, "n")) throw conflict("Close or delete the online sessions of this paper first");
  await c.db.batch(stmt("UPDATE papers SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?", time(c), c.actor.userId, key),
    c.audit("papers.delete", "paper", key, { publicId: paper.publicId }));
}

async function editablePaper(c: Context, key: string) {
  const paper = await loadPaperForEdit(c, key);
  if (paper.status === "finalised") throw conflict("This paper is finalised. Create a new revision to edit it.");
  return { paper, items: await paperItems(c, key) };
}

function afterItemsChanged(c: Context, paper: PaperView, items: PaperItem[], details: unknown): Statement[] {
  sortItems(items);
  const positions: Record<Section, number> = { mcq: 0, descriptive: 0 };
  const updates: Statement[] = [];
  for (const item of items) {
    const position = ++positions[item.section];
    if (item.position !== position) {
      updates.push(stmt("UPDATE paper_items SET position = ?, updated_at = ? WHERE id = ?", position, time(c), item.id));
    }
  }
  const [total, mcq, desc] = totals(items);
  return [...updates, stmt(`UPDATE papers SET total_marks = ?, mcq_count = ?, descriptive_count = ?, updated_at = ?,
    updated_by = ?, version = version + 1 WHERE id = ?`, total, mcq, desc, time(c), c.actor.userId, paper.id),
  ...setStatements(c, paper.id, paper.seed, paper.version + 1, paper.config, items),
  c.audit("papers.edit", "paper", paper.id, undefined, details)];
}

const itemPatch = z.object({
  stem: z.string().nullish(), language: z.string().nullish(),
  options: z.array(z.object({ text, correct: flag })).nullish(),
  modelAnswer: z.string().nullish(), explanation: z.string().nullish(), notes: z.string().nullish(),
  marks: z.number().nullish(), answerLines: answerLinesSchema.nullish(), alsoUpdateBank: flag,
});

async function updateItem(c: Context, paperId: string, key: string, input: z.output<typeof itemPatch>) {
  const { paper, items } = await editablePaper(c, paperId);
  const item = items.find((item) => item.id === key);
  if (!item) throw notFound("Item");
  if (input.stem != null) item.stem = input.stem.trim();
  if (input.options != null && isMCQ(item.type)) item.options = input.options;
  if (input.modelAnswer != null) item.modelAnswer = input.modelAnswer;
  if (input.explanation != null) item.explanation = input.explanation;
  if (input.notes != null) item.notes = input.notes;
  if (input.marks != null) item.marks = input.marks;
  if (input.answerLines != null) {
    if (item.section !== "descriptive" || paper.config?.answerLines !== undefined) {
      throw invalid("answerLines", "Set answer lines for all descriptive questions in Paper details");
    }
    item.answerLines = input.answerLines;
  }
  if (input.language != null) item.language = input.language;
  const fields = {
    type: item.type, stem: item.stem, language: item.language, options: item.options, modelAnswer: item.modelAnswer,
    explanation: item.explanation, notes: item.notes, marks: item.marks, difficulty: item.difficulty,
  };
  const valid = await validateQuestionInput(fields);
  if (item.marks === 0) throw invalid("marks", "Marks must be greater than 0");
  if (input.marks != null && paper.config?.negativeMarkMode !== "percentage") checkItemDeduction(item, "marks");
  item.type = valid.type;
  item.language = valid.language;
  if (input.alsoUpdateBank) {
    const current = await getQuestion(c, item.questionId, true);
    const updated = await updateQuestion(c, item.questionId, {
      ...fields, type: current.type, language: item.language, difficulty: current.difficulty,
      version: current.version, status: current.status, scoringMode: current.scoringMode, source: current.source,
      negativeMark: current.negativeMark, subject: current.subjects.join("; "), topic: current.topics.join("; "),
      tags: current.tags.map((tag) => tag.name),
    }, false);
    item.questionVersionNo = updated.version;
  }
  await c.db.batch(stmt(`UPDATE paper_items SET stem = ?, type = ?, options_json = ?, model_answer = ?, explanation = ?, notes = ?, marks = ?,
    answer_lines = ?, is_edited = 1, question_version_no = ?, updated_at = ?, language = ? WHERE id = ?`,
  item.stem, item.type, isMCQ(item.type) ? JSON.stringify(item.options ?? null) : null,
  optStr(item.modelAnswer), optStr(item.explanation), optStr(item.notes), item.marks, item.answerLines,
  item.questionVersionNo, time(c), item.language, key), ...afterItemsChanged(c, paper, items, { item: key }));
  return getPaper(c, paperId);
}

async function addItems(c: Context, paperId: string, keys: string[]) {
  const { paper, items } = await editablePaper(c, paperId);
  const seen = new Set(items.map((item) => item.questionId));
  const questions = await questionsByIds(c, keys);
  let lines = paper.answerLines;
  if (lines === undefined) {
    try {
      lines = templateFromRow(await loadTemplate(c, paper.templateId)).settings.answerLines;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      lines = 4;
    }
  }
  const additions: Statement[] = [];
  for (const key of keys) {
    const q = questions.get(key);
    if (!q || seen.has(key)) continue;
    seen.add(key);
    const item = snapshotItem(q, 10000 + additions.length, true, lines, paperMarking(paper));
    items.push(item);
    additions.push(insertItem(c, paperId, item));
  }
  if (!additions.length) throw invalid("questionIds", "The selected questions are already in the paper or no longer exist");
  await c.db.batch(...additions, ...afterItemsChanged(c, paper, items, { added: additions.length }));
  return getPaper(c, paperId);
}

async function removeItem(c: Context, paperId: string, key: string) {
  const { paper, items } = await editablePaper(c, paperId);
  const remaining = items.filter((item) => item.id !== key);
  if (remaining.length === items.length) throw notFound("Item");
  if (!remaining.length) throw conflict("A paper needs at least one question");
  await c.db.batch(stmt("UPDATE paper_items SET deleted_at = ?, deleted_by = ? WHERE id = ?", time(c), c.actor.userId, key),
    ...afterItemsChanged(c, paper, remaining, { removed: key }));
  return getPaper(c, paperId);
}

async function reorderPaper(c: Context, paperId: string, section: string, keys: string[]) {
  const { paper, items } = await editablePaper(c, paperId);
  const positions = new Map(keys.map((key, i) => [key, i + 1]));
  const selected = items.filter((item) => item.section === section);
  if (selected.length !== keys.length || selected.some((item) => !positions.has(item.id))) {
    throw invalid("itemIds", "Send every item of the section exactly once");
  }
  const updates = selected.map((item) => {
    item.position = positions.get(item.id)!;
    return stmt("UPDATE paper_items SET position = ?, updated_at = ? WHERE id = ?", item.position, time(c), item.id);
  });
  await c.db.batch(...updates, ...afterItemsChanged(c, paper, items, { reordered: section }));
  return getPaper(c, paperId);
}

async function replaceItem(c: Context, paperId: string, key: string, mode: string, questionId: string) {
  const { paper, items } = await editablePaper(c, paperId);
  const old = items.find((item) => item.id === key);
  if (!old) throw notFound("Item");
  const seen = new Set(items.map((item) => item.questionId));
  let replacement: QuestionView | undefined;
  if (mode === "pick") {
    if (seen.has(questionId)) throw conflict("That question is already in the paper");
    replacement = (await questionsByIds(c, [questionId])).get(questionId);
    if (!replacement || sectionOf(replacement.type) !== old.section) throw invalid("questionId", "Pick an active question of the same type");
  } else {
    const types = groupTypes(old.section);
    const base = `SELECT q.id FROM questions q WHERE q.deleted_at IS NULL AND q.status = 'active' AND q.difficulty = ?
      AND q.type IN (${types.map(() => "?").join(",")})`;
    const extract = (rows: Row[]) => rows.map((row) => str(row, "id")).filter((key) => !seen.has(key));
    let candidates = extract(await c.db.query(`${base} AND ${classificationMatch("topic",
      " IN (SELECT topic_id FROM question_topics WHERE question_id = ?)")}`, old.difficulty, ...types, old.questionId));
    if (!candidates.length) candidates = extract(await c.db.query(base, old.difficulty, ...types));
    if (!candidates.length) {
      throw insufficientQuestions({ message: `No other active question of this type at difficulty ${old.difficulty}` });
    }
    candidates.sort(compare);
    const choice = candidates[new PaperRandom(newSeed()).index(candidates.length)]!;
    replacement = (await questionsByIds(c, [choice])).get(choice);
    if (!replacement) throw conflict("The question bank changed during replacement; try again");
  }
  const item = snapshotItem(replacement, old.position, mode === "pick", old.answerLines, paperMarking(paper), old.marks);
  item.answerLines = old.answerLines;
  items[items.indexOf(old)] = item;
  await c.db.batch(stmt("UPDATE paper_items SET deleted_at = ?, deleted_by = ? WHERE id = ?", time(c), c.actor.userId, key),
    insertItem(c, paperId, item), ...afterItemsChanged(c, paper, items, { replaced: key, with: item.questionId }));
  return getPaper(c, paperId);
}

async function copyPaper(c: Context, key: string, revise: boolean) {
  const paper = revise ? await loadPaperForEdit(c, key) : await loadPaper(c, key);
  const items = await paperItems(c, key);
  let publicId: string;
  let revision = 1;
  let title = paper.details.title;
  if (revise) {
    if (paper.status !== "finalised") throw conflict("Only finalised papers need a revision; edit this paper directly");
    const root = paper.publicId.split("-R", 1)[0]!;
    const row = await c.db.one("SELECT MAX(revision) AS m FROM papers WHERE public_id = ? OR public_id LIKE ?", root, `${root}-R%`);
    revision = (row ? num(row, "m") : 0) + 1;
    publicId = `${root}-R${revision}`;
  } else {
    publicId = await nextPublicId(c);
    if (title) title += " (copy)";
  }
  const newId = id();
  const now = time(c);
  const actor = c.actor.userId;
  for (const item of items) item.id = id();
  await c.db.batch(stmt(`INSERT INTO papers(id, public_id, title, details_json, template_id, selection_mode, config_json, seed, status, revision,
    parent_paper_id, total_marks, mcq_count, descriptive_count, generation_notes, created_at, created_by, updated_at, updated_by, negative_mark_override)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  newId, publicId, title || paper.details.examName || publicId, JSON.stringify({ ...paper.details, title }), paper.templateId, paper.selectionMode,
  JSON.stringify(paper.config ?? {}), paper.seed, revision, paper.id, paper.totalMarks, paper.mcqCount,
  paper.descriptiveCount, JSON.stringify(paper.generationNotes), now, actor, now, actor, paper.negativeMarkOverride ?? null),
  ...items.map((item) => insertItem(c, newId, paper.config?.negativeMarkMode === "percentage" ? { ...item, negativeMark: 0 } : item)),
  ...setStatements(c, newId, paper.seed, 1, paper.config, items),
  c.audit(revise ? "papers.revise" : "papers.duplicate", "paper", newId, { from: paper.publicId }, { publicId }));
  return getPaper(c, newId);
}

async function updateDetails(c: Context, paperId: string, { details, templateId: template, answerLines: lines, answerLayout, pageSize }: z.output<typeof detailsInput>) {
  const answerLines = answerLayout ? (answerLayout.lines ? answerLayout.linesPerQuestion : 0) : lines;
  const { paper } = await editablePaper(c, paperId);
  details.title = details.title.trim();
  details.examName = details.examName.trim();
  const title = details.title || details.examName || paper.publicId;
  const templateId = template || paper.templateId;
  await loadTemplate(c, templateId);
  const now = time(c);
  const layout = answerLines === undefined ? [] : [
    stmt("UPDATE paper_items SET answer_lines = ?, updated_at = ? WHERE paper_id = ? AND section = 'descriptive' AND deleted_at IS NULL",
      answerLines, now, paperId),
  ];
  const updated = await c.db.guarded(stmt(`UPDATE papers SET title = ?, details_json = ?, template_id = ?, updated_at = ?, updated_by = ?,
    config_json = CASE WHEN ? IS NULL THEN config_json ELSE json_set(COALESCE(config_json, '{}'), '$.answerLines', ?) END,
    version = version + 1 WHERE id = ? AND version = ? AND deleted_at IS NULL`,
  title, JSON.stringify(details), templateId, now, c.actor.userId, answerLines ?? null, answerLines ?? null, paperId, paper.version),
  ...layout,
  ...(answerLayout ? [stmt("UPDATE papers SET config_json = json_set(COALESCE(config_json, '{}'), '$.answerLayout', json(?)) WHERE id = ?",
    JSON.stringify(answerLayout), paperId)] : []),
  ...(pageSize !== undefined ? [stmt(`UPDATE papers SET config_json = CASE WHEN ? = '' THEN json_remove(COALESCE(config_json, '{}'), '$.pageSize')
    ELSE json_set(COALESCE(config_json, '{}'), '$.pageSize', ?) END WHERE id = ?`, pageSize, pageSize, paperId)] : []),
  c.audit("papers.edit", "paper", paperId, paper.details, { ...details, answerLines, answerLayout, pageSize }));
  if (!updated) throw conflict("This paper changed while you were editing it. Reload and try again.");
  return getPaper(c, paperId);
}

type RenderAnswer = { labels?: string[]; text: string; explanation?: string; notes?: string };
type RenderItem = {
  number: number; text: string; marks: number; negativeMark?: number; multi?: boolean;
  options?: { label: string; text: string }[]; answerLines?: number; answerSpace?: number; pageBreakBefore?: boolean; answer?: RenderAnswer;
};

async function renderPaper(c: Context, paperId: string, setCode: string, kind: string) {
  if (kind !== "question_paper" && kind !== "answer_key") throw invalid("kind", "kind must be question_paper or answer_key");
  const paper = await loadPaper(c, paperId);
  const set = await c.db.one("SELECT order_json FROM paper_sets WHERE paper_id = ? AND set_code = ?", paperId, setCode);
  if (!set) throw notFound("Set");
  const order = json<SetOrder>(set, "order_json", emptySet());
  const items = new Map((await paperItems(c, paperId)).map((item) => [item.id, item]));
  const template = templateFromRow(await loadTemplate(c, paper.templateId));
  const settings = template.settings;
  const design = settings.design;
  const pageSize = isPageSize(paper.config?.pageSize) ? paper.config.pageSize : settings.pageSize;
  // Papers made before answer layouts existed keep their per-question line counts.
  const layout = paper.config?.answerLayout ? answerLayoutFrom(paper.config) : undefined;
  const margin = marginPoints(design.margins);
  const paperLanguage = isLabelLanguage(paper.details.labelLanguage) ? paper.details.labelLanguage : settings.labelLanguage;
  const labels = resolveLabels(settings, paperLanguage);
  const showSetNumber = paper.details.showSetNumber ?? settings.display.set === true;
  let number = 0;
  const section = (section: Section, title: string, instructions: string, keys: string[]) => {
    const rendered: RenderItem[] = [];
    for (const key of keys) {
      const item = items.get(key);
      if (!item) continue;
      const r: RenderItem = {
        number: ++number, text: item.stem, marks: item.marks, negativeMark: item.negativeMark || undefined,
        multi: item.type === "mcq_multi" || undefined,
      };
      let answer: RenderAnswer;
      if (item.section === "mcq") {
        const options = item.options ?? [];
        let positions = order.options?.[key];
        if (positions?.length !== options.length || positions?.some((i) => !options[i])) positions = identity(options.length);
        const labels: string[] = [];
        const texts: string[] = [];
        r.options = positions?.length ? positions.map((original, i) => {
          const label = formatOptionLabel(i, design.optionLabels);
          const option = options[original]!;
          if (option.correct && kind === "answer_key") {
            labels.push(label);
            texts.push(`${label}. ${option.text}`);
          }
          return { label, text: option.text };
        }) : undefined;
        answer = { labels: labels.length ? labels : undefined, text: texts.join("; ") };
      } else {
        if (kind === "question_paper") {
          if (!layout) r.answerLines = (paper.config?.answerLines ?? item.answerLines) || undefined;
          else if (layout.perPage === 0) {
            if (layout.lines) r.answerLines = layout.linesPerQuestion;
            else r.answerSpace = layout.linesPerQuestion;
          } else {
            const index = rendered.length;
            r.pageBreakBefore = index % layout.perPage === 0 || undefined;
            // The first sheet of the section also holds its heading and instructions.
            const firstSheet = index < layout.perPage;
            const count = fillAnswerLines({
              pageSize, fontSize: settings.fontSize, margin, lineSpacing: lineSpacingFactor(design.lineSpacing), perPage: layout.perPage,
              stemChars: item.stem.length + 12, headingLines: firstSheet ? 2 + Math.ceil(instructions.length / 90) / layout.perPage : 0,
              footerReserve: answerFooterReserve(!!(template.footerArtworkUrl || settings.letterhead === "yuva-brigade"), layout.fillPage),
              fill: layout.fillPage ? 0.95 : 0.9,
            });
            if (layout.lines) r.answerLines = count;
            else r.answerSpace = count;
          }
        }
        answer = { text: item.modelAnswer ?? "" };
      }
      if (kind === "answer_key") {
        if (settings.showExplanationsInKey) answer.explanation = item.explanation;
        if (settings.showNotesInKey) answer.notes = item.notes;
        r.answer = answer;
      }
      rendered.push(r);
    }
    if (!rendered.length) return [];
    const showInstructions = section === "mcq" ? settings.display.mcqInstructions !== false : settings.display.descriptiveInstructions !== false;
    if (showInstructions && rendered.some((item) => (item.negativeMark ?? 0) > 0)) {
      instructions = `${instructions}\n${labels.negativeMarking}`.trim();
    }
    return [{ key: section, title, instructions: showInstructions ? instructions.trim() : "", totalMarks: round2(rendered.reduce((n, r) => n + r.marks, 0)), items: rendered }];
  };
  return {
    kind, setCode, publicId: paper.publicId,
    template: {
      ...paperBranding(template), institution: settings.institution, address: settings.address,
      headerLines: settings.headerLines, instructions: settings.instructions, footer: paper.details.footerText || settings.footer,
      pageNumbers: settings.pageNumbers, pageSize, fontSize: settings.fontSize, design,
      optionLayout: settings.optionLayout, showMarks: settings.showMarks, candidateFields: settings.candidateFields,
      display: { ...settings.display, set: showSetNumber }, labels, labelLanguage: paperLanguage,
      questionBreak: paper.details.questionBreak ?? settings.questionBreak,
    },
    paper: {
      title: paper.details.title, exam: paper.details.examName, class: paper.details.className, subject: paper.details.subject,
      date: paper.details.date, durationMinutes: paper.details.durationMinutes, totalMarks: paper.totalMarks,
      instructions: paper.details.instructions,
    },
    sections: [
      ...section("mcq", fillLabel(labels.mcqSection, { letter: sectionLetter(0, "mcqSection", settings, paperLanguage) }),
        settings.sectionAInstructions, order.mcq ?? []),
      ...section("descriptive", fillLabel(labels.descriptiveSection, {
        letter: sectionLetter(order.mcq?.length ? 1 : 0, "descriptiveSection", settings, paperLanguage),
      }), settings.sectionBInstructions, order.descriptive ?? []),
    ],
  };
}

const exportInput = z.object({ setCode: text, kind: text, format: text });
async function recordExport(c: Context, paperId: string, input: z.output<typeof exportInput>) {
  await loadPaper(c, paperId);
  if (!["question_paper", "answer_key", "bundle"].includes(input.kind)) throw invalid("kind", "Unknown export kind");
  if (!["docx", "pdf", "zip"].includes(input.format)) throw invalid("format", "Unknown export format");
  input.setCode ||= "A";
  await c.db.batch(stmt("INSERT INTO exports(id, paper_id, set_code, kind, format, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id(), paperId, input.setCode, input.kind, input.format, time(c), c.actor.userId),
  c.audit("papers.export", "paper", paperId, undefined, input));
}

const detailsInput = z.object({
  details: detailsSchema, templateId: text, answerLines: answerLinesSchema.optional(),
  answerLayout: answerLayoutSchema.optional(), pageSize: z.union([pageSizeSchema, z.literal("")]).optional(),
});
const questionIdsInput = z.object({ questionIds: texts });
const orderInput = z.object({ section: text, itemIds: texts });
const replaceInput = z.object({ mode: text, questionId: text });

export function registerPapers(router: Router) {
  const path = "/api/v1/papers";
  const paper = `${path}/:id`;
  const item = `${paper}/items/:itemId`;
  const generate = async (c: Context) => generatePaper(c, parse(generateSchema, (await c.body()) ?? {}));
  router.route("GET", path, "staff", listPapers);
  router.route("POST", path, "staff", generate);
  router.route("POST", `${path}/generate`, "staff", generate);
  router.route("GET", paper, "staff", (c) => getPaper(c, c.param("id")));
  router.route("PATCH", paper, "staff", async (c) => {
    const input = parse(detailsInput, (await c.body()) ?? {});
    return updateDetails(c, c.param("id"), input);
  });
  router.route("DELETE", paper, "staff", (c) => deletePaper(c, c.param("id")));
  router.route("POST", `${paper}/keep`, "staff", (c) => keepPaper(c, c.param("id")));
  router.route("POST", `${paper}/finalise`, "staff", (c) => finalisePaper(c, c.param("id")));
  router.route("POST", `${paper}/duplicate`, "staff", (c) => copyPaper(c, c.param("id"), false));
  router.route("POST", `${paper}/revise`, "staff", (c) => copyPaper(c, c.param("id"), true));
  router.route("POST", `${paper}/items`, "staff", async (c) =>
    addItems(c, c.param("id"), parse(questionIdsInput, (await c.body()) ?? {}).questionIds ?? []));
  router.route("PATCH", item, "staff", async (c) => updateItem(c, c.param("id"), c.param("itemId"), parse(itemPatch, (await c.body()) ?? {})));
  router.route("DELETE", item, "staff", (c) => removeItem(c, c.param("id"), c.param("itemId")));
  router.route("POST", `${item}/replace`, "staff", async (c) => {
    const input = parse(replaceInput, (await c.body()) ?? {});
    return replaceItem(c, c.param("id"), c.param("itemId"), input.mode, input.questionId);
  });
  router.route("PUT", `${paper}/order`, "staff", async (c) => {
    const input = parse(orderInput, (await c.body()) ?? {});
    return reorderPaper(c, c.param("id"), input.section, input.itemIds ?? []);
  });
  router.route("GET", `${paper}/render-model`, "staff", (c) =>
    renderPaper(c, c.param("id"), c.q("set").toUpperCase() || "A", c.q("kind")));
  router.route("POST", `${paper}/exports`, "staff", async (c) => recordExport(c, c.param("id"), parse(exportInput, (await c.body()) ?? {})));
  registerTemplates(router);
}
