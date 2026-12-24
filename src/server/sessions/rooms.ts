import { z } from "zod";
import {
  ApiError, bool, clampLimit, conflict, id, invalid, isUniqueViolation, json, notFound,
  num, parse, stmt, str,
} from "../core.ts";
import type { Context, Row, SqlValue, Statement } from "../core.ts";
import { finalisePaperStatements, loadPaperForEdit, paperItems } from "../papers/index.ts";
import type { PaperItem } from "../papers/index.ts";
import { sharedWhere, staffAccess } from "../sharing.ts";

const roomSelect = `SELECT r.*, p.public_id AS paper_public_id, p.title AS paper_title, u.full_name AS created_by_name
  FROM rooms r JOIN papers p ON p.id = r.paper_id LEFT JOIN users u ON u.id = r.created_by`;
const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const noAccess = { canShare: false, canEdit: false, canGrade: false };
const emptyCounts = { joined: 0, writing: 0, submitted: 0, graded: 0, awaitingGrading: 0, tabSwitches: 0 };
const roomInput = z.object({
  paperId: z.string().nullish(),
  title: z.string().nullish(),
  opensAt: z.string().nullish(),
  closesAt: z.string().nullish(),
  durationMinutes: z.number().int().nullish(),
  clearDuration: z.boolean().nullish(),
  accessMode: z.string().nullish(),
  setMode: z.string().nullish(),
  setCode: z.string().nullish(),
  maxAttempts: z.number().int().nullish(),
  shuffleQuestions: z.boolean().nullish(),
  shuffleOptions: z.boolean().nullish(),
  negativeMark: z.number().nullish(),
  useQuestionDeductions: z.boolean().nullish(),
  resultsVisibility: z.string().nullish(),
  showCorrectAnswers: z.boolean().nullish(),
  version: z.number().int().nullish(),
});

export const nowISO = (c: Context) => c.now().toISOString();
export const nStr = (r: Row, key: string) => r[key] == null ? null : str(r, key);
export const nNum = (r: Row, key: string) => r[key] == null ? null : num(r, key);
const optional = (s: string) => s || undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function truncateBytes(text: string, limit: number): string {
  const bytes = encoder.encode(text);
  return bytes.length > limit ? decoder.decode(bytes.subarray(0, limit)) : text;
}

export function readTime(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return null;
  const time = Date.parse(value.replace(",", "."));
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const lastDay = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return Number.isFinite(time) && day >= 1 && day <= lastDay && value.slice(11, 13) !== "24" ? time : null;
}

export const timeISO = (time: number | null): string | null => time === null ? null : new Date(time).toISOString();

export function attemptDeadline(start: number, duration: number | null, closes: number | null): number | null {
  const durationEnd = duration !== null && duration > 0 ? start + duration * 60_000 : null;
  if (closes === null) return durationEnd;
  return durationEnd === null ? closes : Math.min(durationEnd, closes);
}

const round2 = (n: number) => Math.sign(n) * Math.round(Math.abs(n) * 100) / 100;

export async function guardedSessionChange(c: Context, guard: Statement, ...rest: Statement[]): Promise<boolean> {
  // Keep the guard and its dependent writes in one SQLite/D1 batch, including when a guard misses.
  try {
    await c.db.batch(guard, stmt("SELECT CASE WHEN changes() <> 1 THEN json_extract('{}', 'qp_session_guard_miss') END"), ...rest);
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("qp_session_guard_miss")) return false;
    throw error;
  }
}

function optTime(field: string, value: string | null | undefined): number | null {
  if (!value?.trim()) return null;
  const time = readTime(value.trim());
  if (time === null) throw invalid(field, "Enter a valid date and time");
  return time;
}

function checkTimes(opens: number | null, closes: number | null, now: number, creating: boolean): void {
  if (opens !== null && closes !== null && closes <= opens) throw invalid("closesAt", "Closing time must be after the opening time");
  if (creating && closes !== null && closes <= now) throw invalid("closesAt", "Closing time must be in the future");
}

function checkDuration(duration: number | null): void {
  if (duration !== null && (duration < 1 || duration > 600)) throw invalid("durationMinutes", "Time limit must be 1 to 600 minutes");
}

function deduction(value: number): number {
  if (value < 0 || value > 100) throw invalid("negativeMark", "Deduction must be between 0 and 100");
  return round2(value);
}

function roomCode(): string {
  let code = "";
  const bytes = new Uint8Array(8);
  while (code.length < 6) {
    for (const byte of crypto.getRandomValues(bytes)) {
      if (byte < 256 - (256 % alphabet.length)) code += alphabet.charAt(byte % alphabet.length);
      if (code.length === 6) return code;
    }
  }
  return code;
}

function roomFields(r: Row) {
  return {
    id: str(r, "id"), paperId: str(r, "paper_id"), paperPublicId: str(r, "paper_public_id"), paperTitle: str(r, "paper_title"),
    code: str(r, "code"), title: str(r, "title"), status: str(r, "status"), opensAt: nStr(r, "opens_at"), closesAt: nStr(r, "closes_at"),
    durationMinutes: nNum(r, "duration_minutes"), openedAt: nStr(r, "opened_at"), closedAt: nStr(r, "closed_at"),
    accessMode: str(r, "access_mode"), setMode: str(r, "set_mode"), setCode: nStr(r, "set_code"), maxAttempts: num(r, "max_attempts"),
    shuffleQuestions: bool(r, "shuffle_questions"), shuffleOptions: bool(r, "shuffle_options"), negativeMark: num(r, "negative_mark"),
    useQuestionDeductions: bool(r, "use_question_deductions"), resultsVisibility: str(r, "results_visibility"),
    showCorrectAnswers: bool(r, "show_correct_answers"), createdAt: str(r, "created_at"), createdBy: str(r, "created_by"),
    createdByName: optional(str(r, "created_by_name")), version: num(r, "version"),
  };
}

function versionConflict(r: Row): ApiError {
  return new ApiError(409, "version_conflict", "Someone else saved a newer version. Review both versions and save again.",
    { ...roomFields(r), ...noAccess, counts: emptyCounts, serverTime: "" });
}

const autoSubmit = (roomId: string, at: string, now: string) => stmt(
  "UPDATE attempts SET status = 'auto_submitted', submitted_at = ?, updated_at = ? WHERE room_id = ? AND status = 'in_progress'",
  at, now, roomId,
);

export async function applyDue(c: Context, r: Row): Promise<Row> {
  const now = c.now(), status = str(r, "status"), roomId = str(r, "id");
  const opens = readTime(nStr(r, "opens_at")), closes = readTime(nStr(r, "closes_at"));
  const willClose = (status === "scheduled" || status === "open") && closes !== null && closes <= +now;
  const willOpen = status === "scheduled" && opens !== null && opens <= +now;
  if (willClose || willOpen) {
    const next = willClose ? "closed" : "open", effective = new Date((willClose ? closes : opens)!).toISOString();
    const nowStr = now.toISOString();
    const field = willClose ? "closed_at = ?" : "opened_at = COALESCE(opened_at, ?)";
    const audit = stmt(`INSERT INTO audit_logs(id, occurred_at, actor_role, action, entity_type, entity_id, after_json)
      VALUES (?, ?, 'system', ?, 'room', ?, ?)`, id(), nowStr, willClose ? "rooms.close" : "rooms.open", roomId, '{"by":"schedule"}');
    await guardedSessionChange(c, stmt(`UPDATE rooms SET status = ?, ${field}, updated_at = ?, version = version + 1
      WHERE id = ? AND status = ? AND version = ? AND deleted_at IS NULL`, next, effective, nowStr, roomId, status, num(r, "version")),
    ...(willClose ? [autoSubmit(roomId, effective, nowStr), audit] : [audit]));
    const updated = await c.db.one("SELECT * FROM rooms WHERE id = ?", roomId);
    if (updated) r = { ...r, ...updated };
  }
  await c.db.exec(`UPDATE attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ?
    WHERE room_id = ? AND status = 'in_progress' AND deadline_at IS NOT NULL AND deadline_at < ?`,
  now.toISOString(), roomId, new Date(+now - 30_000).toISOString());
  return r;
}

async function loadRoom(c: Context, roomId: string, action: "view" | "edit" | "delete" | "grade"): Promise<Row> {
  const row = await c.db.one(`${roomSelect} WHERE r.id = ? AND r.deleted_at IS NULL`, roomId);
  if (!row) throw notFound("Session");
  const access = await staffAccess(c, "rooms", roomId, str(row, "created_by"));
  if (!access) throw notFound("Session");
  if ((action === "edit" && !access.canEdit) || (action === "delete" && !access.canShare) || (action === "grade" && !access.canGrade)) {
    throw new ApiError(403, "forbidden", "You do not have permission for this session action");
  }
  return applyDue(c, row);
}

async function roomView(c: Context, row: Row) {
  const fields = roomFields(row), serverTime = nowISO(c);
  const rows = await c.db.query(`SELECT status, COUNT(*) AS n, SUM(tab_switch_count) AS tabs
    FROM attempts WHERE room_id = ? AND deleted_at IS NULL GROUP BY status`, fields.id);
  const counts = { ...emptyCounts };
  for (const r of rows) {
    const count = num(r, "n"), status = str(r, "status");
    counts.joined += count;
    counts.tabSwitches += num(r, "tabs");
    if (status === "in_progress") counts.writing += count;
    else counts.submitted += count;
    if (status === "graded") counts.graded += count;
  }
  // Attempts with no descriptive answer text are scored as graded on submit, so this counts only real grading work.
  counts.awaitingGrading = counts.submitted - counts.graded;
  const access = await staffAccess(c, "rooms", fields.id, fields.createdBy);
  return { ...fields, ...(access ?? noAccess), counts, serverTime };
}

export async function getRoom(c: Context, roomId = c.param("id")) {
  const row = await loadRoom(c, roomId, "view");
  // Score auto-submitted attempts first so "awaiting grading" excludes attempts with nothing to grade.
  await gradePending(c, roomId, 25);
  const room = await roomView(c, row);
  if (!room.canEdit) return room;
  const sets = (await c.db.query("SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY length(set_code), set_code", room.paperId))
    .map((row) => str(row, "set_code"));
  return sets.length ? { ...room, paperSets: sets } : room;
}

function queryInteger(s: string): number {
  if (!/^[+-]?\d+$/.test(s)) return 0;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : 0;
}

export async function listRooms(c: Context) {
  const where = ["r.deleted_at IS NULL"], args: SqlValue[] = [];
  if (c.actor.role !== "admin") {
    const shared = sharedWhere("rooms", "r.id", c.actor);
    where.push(`(r.created_by = ? OR ${shared.sql})`);
    args.push(c.actor.userId, ...shared.args);
  }
  const status = c.q("status"), paperId = c.q("paperId");
  if (status) { where.push("r.status = ?"); args.push(status); }
  if (paperId) { where.push("r.paper_id = ?"); args.push(paperId); }
  const limit = clampLimit(queryInteger(c.q("limit"))), offset = queryInteger(c.q("cursor"));
  const rows = await c.db.query(`${roomSelect} WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`, ...args, limit + 1, offset);
  const items = [];
  for (const row of rows.slice(0, limit)) items.push(await roomView(c, await applyDue(c, row)));
  return { items, nextCursor: rows.length > limit ? String(offset + limit) : undefined };
}

export async function createRoom(c: Context) {
  const input = parse(roomInput, (await c.body()) ?? {});
  let paper = await loadPaperForEdit(c, input.paperId ?? "");
  const opens = optTime("opensAt", input.opensAt), closes = optTime("closesAt", input.closesAt);
  checkTimes(opens, closes, +c.now(), true);
  const duration = input.durationMinutes ?? null;
  checkDuration(duration);
  const access = input.accessMode === "login_required" ? "login_required" : "guest_allowed";
  const setMode = input.setMode === "random" ? "random" : "single", setCode = input.setCode?.trim().toUpperCase() || "A";
  if (!await c.db.one("SELECT 1 AS ok FROM paper_sets WHERE paper_id = ? AND set_code = ?", paper.id, setCode)) {
    throw invalid("setCode", `This paper has no set ${setCode}`);
  }
  const maxAttempts = Math.max(input.maxAttempts ?? 1, 1);
  const negativeMark = deduction(input.negativeMark ?? 0);
  const visibility = input.resultsVisibility === "immediate" || input.resultsVisibility === "never" ? input.resultsVisibility : "after_close";
  const status = opens === null ? "draft" : "scheduled", title = input.title?.trim() || paper.title;
  const roomId = id(), now = nowISO(c);
  for (let retry = 0; retry < 6; retry++) {
    const code = roomCode();
    try {
      const insert = stmt(`INSERT INTO rooms(id, paper_id, code, title, status, opens_at, closes_at,
        duration_minutes, access_mode, set_mode, set_code, max_attempts, shuffle_questions, shuffle_options, negative_mark,
        results_visibility, show_correct_answers, created_at, created_by, updated_at, updated_by, use_question_deductions)
        SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM papers WHERE id = ? AND status = 'finalised' AND deleted_at IS NULL`,
      roomId, code, title, status, timeISO(opens), timeISO(closes), duration, access, setMode, setCode, maxAttempts,
      input.shuffleQuestions ?? true, input.shuffleOptions ?? true, negativeMark, visibility, input.showCorrectAnswers ?? false,
      now, c.actor.userId, now, c.actor.userId, input.useQuestionDeductions ?? (input.negativeMark == null), paper.id);
      const audit = c.audit("rooms.create", "room", roomId, undefined, { paper: paper.publicId, code });
      const created = paper.status === "finalised" ? await guardedSessionChange(c, insert, audit)
        : await guardedSessionChange(c, ...finalisePaperStatements(c, paper), insert, audit);
      if (!created) {
        paper = await loadPaperForEdit(c, paper.id);
        continue;
      }
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      continue;
    }
    return roomView(c, await loadRoom(c, roomId, "view"));
  }
  throw conflict("Could not allocate a session code, please try again");
}

export async function updateRoom(c: Context) {
  const input = parse(roomInput, (await c.body()) ?? {});
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "edit");
  const current = roomFields(row);
  if (input.version && input.version !== current.version) throw versionConflict(row);
  let status = current.status, opens = readTime(current.opensAt), closes = readTime(current.closesAt);
  let duration = current.durationMinutes;
  const editableSetup = status === "draft" || status === "scheduled";
  if (input.opensAt != null) {
    if (editableSetup) opens = optTime("opensAt", input.opensAt);
    else if (input.opensAt.trim() && (opens === null || readTime(input.opensAt.trim()) !== opens)) {
      throw conflict("The opening time cannot be changed after the session has opened");
    }
  }
  if (input.closesAt != null) {
    if (status === "closed" || status === "archived") throw conflict("The session is closed");
    closes = optTime("closesAt", input.closesAt);
    if (closes !== null && closes <= +c.now()) throw invalid("closesAt", "Closing time must be in the future (use Close now to end it)");
  }
  checkTimes(opens, closes, +c.now(), false);
  if (input.clearDuration) duration = null;
  else if (input.durationMinutes != null) { duration = input.durationMinutes; checkDuration(duration); }
  if (editableSetup) status = opens === null ? "draft" : "scheduled";

  const updated = { ...current, title: input.title?.trim() || current.title, showCorrectAnswers: input.showCorrectAnswers ?? current.showCorrectAnswers };
  if (input.resultsVisibility === "immediate" || input.resultsVisibility === "after_close" || input.resultsVisibility === "never") {
    updated.resultsVisibility = input.resultsVisibility;
  }
  if (editableSetup) {
    if (input.accessMode === "guest_allowed" || input.accessMode === "login_required") updated.accessMode = input.accessMode;
    if (input.setMode === "single" || input.setMode === "random") updated.setMode = input.setMode;
    if (input.setCode) updated.setCode = input.setCode.toUpperCase();
    if (input.maxAttempts != null && input.maxAttempts >= 1) updated.maxAttempts = input.maxAttempts;
    updated.shuffleQuestions = input.shuffleQuestions ?? updated.shuffleQuestions;
    updated.shuffleOptions = input.shuffleOptions ?? updated.shuffleOptions;
    if (input.negativeMark != null) {
      updated.negativeMark = deduction(input.negativeMark);
      updated.useQuestionDeductions = false;
    }
    updated.useQuestionDeductions = input.useQuestionDeductions ?? updated.useQuestionDeductions;
  }
  const now = nowISO(c);
  const statements: Statement[] = [];
  if (current.status === "open") {
    // Recalculate all active deadlines inside the room update, including attempts started concurrently.
    const closingTime = timeISO(closes);
    const modifier = duration === null ? null : `+${duration} minutes`;
    const durationEnd = "strftime('%Y-%m-%dT%H:%M:%fZ', started_at, ?)";
    statements.push(stmt(`UPDATE attempts SET deadline_at = CASE WHEN ? IS NULL THEN ?
      WHEN ? IS NULL THEN ${durationEnd} ELSE MIN(${durationEnd}, ?) END, updated_at = ?
      WHERE room_id = ? AND status = 'in_progress'`,
    modifier, closingTime, closingTime, modifier, modifier, closingTime, now, roomId));
  }
  statements.push(c.audit("rooms.update", "room", roomId, { ...current, ...noAccess, counts: emptyCounts, serverTime: "" }, input));
  const changed = await guardedSessionChange(c, stmt(`UPDATE rooms SET title = ?, status = ?, opens_at = ?, closes_at = ?, duration_minutes = ?, access_mode = ?,
    set_mode = ?, set_code = ?, max_attempts = ?, shuffle_questions = ?, shuffle_options = ?, negative_mark = ?, results_visibility = ?,
    show_correct_answers = ?, use_question_deductions = ?, updated_at = ?, updated_by = ?, version = version + 1
    WHERE id = ? AND version = ? AND deleted_at IS NULL`, updated.title, status, timeISO(opens), timeISO(closes), duration, updated.accessMode,
  updated.setMode, updated.setCode, updated.maxAttempts, updated.shuffleQuestions, updated.shuffleOptions, updated.negativeMark,
  updated.resultsVisibility, updated.showCorrectAnswers, updated.useQuestionDeductions, now, c.actor.userId, roomId, current.version), ...statements);
  if (!changed) throw versionConflict(await loadRoom(c, roomId, "edit"));
  return getRoom(c, roomId);
}

export async function openRoom(c: Context) {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "edit"), status = str(row, "status");
  if (status === "open") return roomView(c, row);
  if (status !== "draft" && status !== "scheduled") throw conflict("A closed session cannot be opened again");
  const closes = readTime(nStr(row, "closes_at")), now = c.now();
  if (closes !== null && closes <= +now) throw conflict("The closing time has passed; change it first");
  const changed = await guardedSessionChange(c, stmt(`UPDATE rooms SET status = 'open', opened_at = ?, updated_at = ?, updated_by = ?, version = version + 1
    WHERE id = ? AND version = ? AND deleted_at IS NULL`, now.toISOString(), now.toISOString(), c.actor.userId, roomId, num(row, "version")),
  c.audit("rooms.open", "room", roomId, undefined, { by: "manual" }));
  if (!changed) {
    const current = await loadRoom(c, roomId, "edit");
    if (str(current, "status") === "open") return roomView(c, current);
    throw versionConflict(current);
  }
  return getRoom(c, roomId);
}

export async function closeRoom(c: Context) {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "edit"), status = str(row, "status");
  if (status === "closed" || status === "archived") return roomView(c, row);
  const now = nowISO(c);
  const changed = await guardedSessionChange(c, stmt(`UPDATE rooms SET status = 'closed', closed_at = ?, updated_at = ?, updated_by = ?, version = version + 1
    WHERE id = ? AND version = ? AND deleted_at IS NULL`, now, now, c.actor.userId, roomId, num(row, "version")),
  autoSubmit(roomId, now, now), c.audit("rooms.close", "room", roomId, undefined, { by: "manual" }));
  if (!changed) {
    const current = await loadRoom(c, roomId, "edit"), currentStatus = str(current, "status");
    if (currentStatus === "closed" || currentStatus === "archived") return roomView(c, current);
    throw versionConflict(current);
  }
  await gradePending(c, roomId, 25);
  return getRoom(c, roomId);
}

export async function archiveRoom(c: Context) {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "edit");
  if (str(row, "status") !== "closed") throw conflict("Only closed sessions can be archived");
  const changed = await guardedSessionChange(c, stmt(`UPDATE rooms SET status = 'archived', updated_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND deleted_at IS NULL`, nowISO(c), roomId, num(row, "version")),
  c.audit("rooms.archive", "room", roomId));
  if (!changed) throw versionConflict(await loadRoom(c, roomId, "edit"));
  return getRoom(c, roomId);
}

export async function deleteRoom(c: Context): Promise<void> {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "delete");
  if (str(row, "status") === "open") throw conflict("Close the session before deleting it");
  const changed = await guardedSessionChange(c, stmt(`UPDATE rooms SET deleted_at = ?, deleted_by = ?, version = version + 1
    WHERE id = ? AND version = ? AND deleted_at IS NULL`, nowISO(c), c.actor.userId, roomId, num(row, "version")),
  c.audit("rooms.delete", "room", roomId));
  if (!changed) throw versionConflict(await loadRoom(c, roomId, "delete"));
}

export type LayoutItem = { id: string; section: string; opts?: number[] };
type Answer = { sel?: number[]; text?: string };
type Grade = { marks: number; feedback?: string; by?: string; at?: string };
export const readAnswers = (row: Row) => json<Record<string, Answer>>(row, "answers_json", {}) ?? {};
const readGrades = (row: Row) => json<Record<string, Grade>>(row, "grading_json", {}) ?? {};
export const readLayout = (row: Row): LayoutItem[] => json<{items: LayoutItem[]}>(row, "layout_json", { items: [] })?.items ?? [];
export const hasDescriptiveText = (answer: Answer | undefined) => Boolean(answer?.text?.trim());

export function effectiveDeduction(item: PaperItem, room: Row): number {
  return item.section !== "mcq" ? 0 : bool(room, "use_question_deductions") ? item.negativeMark : num(room, "negative_mark");
}

export function correctIndexes(item: PaperItem): number[] {
  return (item.options ?? []).flatMap((option, i) => option.correct ? [i] : []);
}

export function gradeMCQ(item: PaperItem, selected: number[] | undefined, marks: number, partial: boolean, negativeMark: number): number {
  if (!selected?.length) return 0;
  const correct = new Set(correctIndexes(item));
  let right = 0, wrong = 0;
  for (const choice of new Set(selected)) {
    if (correct.has(choice)) right++;
    else wrong++;
  }
  if (right === correct.size && wrong === 0) return marks;
  if (partial && correct.size > 0 && right > wrong) return round2(marks * (right - wrong) / correct.size);
  return -negativeMark;
}

export function scoreQuestion(item: PaperItem, selected: number[] | undefined, room: Row): number {
  return gradeMCQ(item, selected, item.marks, item.type === "mcq_multi" && item.scoringMode === "partial", effectiveDeduction(item, room));
}

export async function roomItems(c: Context, room: Row) {
  const list = await paperItems(c, str(room, "paper_id"));
  return { list, items: new Map(list.map((item) => [item.id, item])) };
}

function computeScores(attempt: Row, items: Map<string, PaperItem>, room: Row) {
  const answers = readAnswers(attempt), grades = readGrades(attempt);
  let mcq = 0, desc = 0, graded = true;
  for (const entry of readLayout(attempt)) {
    const item = items.get(entry.id);
    if (!item) continue;
    if (item.section === "mcq") mcq += scoreQuestion(item, answers[entry.id]?.sel, room);
    else if (Object.hasOwn(grades, entry.id)) desc += grades[entry.id]!.marks;
    else if (hasDescriptiveText(answers[entry.id])) graded = false;
  }
  const mcqScore = round2(Math.max(0, mcq)), descriptiveScore = round2(desc);
  return { mcqScore, descriptiveScore, totalScore: round2(mcqScore + descriptiveScore), graded };
}

export function scoreStatement(c: Context, attempt: Row, items: Map<string, PaperItem>, room: Row, pendingOnly = false) {
  const { mcqScore, descriptiveScore, totalScore, graded } = computeScores(attempt, items, room);
  const status = str(attempt, "status");
  return stmt(`UPDATE attempts SET mcq_score = ?, descriptive_score = ?, total_score = ?, status = ?, updated_at = ? WHERE id = ?${pendingOnly
    ? " AND mcq_score IS NULL AND status IN ('submitted','auto_submitted')" : ""}`,
  mcqScore, descriptiveScore, totalScore, graded && status !== "in_progress" ? "graded" : status, nowISO(c), str(attempt, "id"));
}

export async function gradePending(c: Context, roomId: string, limit: number): Promise<number> {
  const room = await c.db.one("SELECT paper_id, negative_mark, use_question_deductions FROM rooms WHERE id = ?", roomId);
  if (!room) return 0;
  const attempts = await c.db.query(`SELECT * FROM attempts WHERE room_id = ? AND status IN ('submitted','auto_submitted') AND mcq_score IS NULL LIMIT ?`, roomId, limit);
  if (!attempts.length) return 0;
  const { items } = await roomItems(c, room);
  await c.db.batch(...attempts.map((attempt) => scoreStatement(c, attempt, items, room, true)));
  return attempts.length;
}

export function resultsReleased(room: Row): boolean {
  const visibility = str(room, "results_visibility"), status = str(room, "status");
  return visibility === "immediate" || (visibility === "after_close" && (status === "closed" || status === "archived"));
}

export function attemptResult(attempt: Row, room: Row, items: Map<string, PaperItem>) {
  const { graded, ...scores } = computeScores(attempt, items, room);
  const answers = readAnswers(attempt), grades = readGrades(attempt), showCorrect = bool(room, "show_correct_answers");
  const questions = readLayout(attempt).flatMap<{
    itemId: string; max: number; awarded: number; correct?: boolean; correctValues?: number[];
    explanation?: string; feedback?: string; modelAnswer?: string;
  }>(({ id: itemId }) => {
    const item = items.get(itemId);
    if (!item) return [];
    const max = item.marks;
    if (item.section === "mcq") {
      const awarded = scoreQuestion(item, answers[itemId]?.sel, room);
      const correct = showCorrect ? correctIndexes(item) : [];
      return [{ itemId, max, awarded, correct: awarded === max, correctValues: correct.length ? correct : undefined,
        explanation: showCorrect ? item.explanation || undefined : undefined }];
    }
    const grade = grades[itemId];
    return [{ itemId, max, awarded: grade?.marks ?? 0, feedback: grade?.feedback || undefined,
      modelAnswer: showCorrect ? item.modelAnswer || undefined : undefined }];
  });
  return { status: str(attempt, "status"), ...scores, maxScore: num(attempt, "max_score"), pendingGrading: !graded, questions };
}

export async function roomResults(c: Context) {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "view");
  for (let i = 0; i < 8; i++) if (await gradePending(c, roomId, 25) < 25) break;
  const room = await roomView(c, row);
  const attempts = await c.db.query(`SELECT a.*, u.full_name, u.email, u.roll_number FROM attempts a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.room_id = ? AND a.deleted_at IS NULL ORDER BY a.started_at`, roomId);
  const { list, items } = await roomItems(c, row);
  const questions = list.map((item, index) => ({ itemId: item.id, number: index + 1, section: item.section, stem: truncateBytes(item.stem, 120),
    marks: item.marks, answered: 0, correct: 0, accuracy: 0, averageMarks: 0 }));
  const stats = new Map(questions.map((question) => [question.itemId, question]));
  const rows = attempts.map((attempt) => {
    const guest = !str(attempt, "user_id"), status = str(attempt, "status");
    const startedAt = str(attempt, "started_at"), submittedAt = nStr(attempt, "submitted_at");
    const start = readTime(startedAt), end = readTime(submittedAt);
    if (status !== "in_progress") {
      const grades = readGrades(attempt);
      for (const [itemId, answer] of Object.entries(readAnswers(attempt))) {
        const stat = stats.get(itemId), item = items.get(itemId);
        if (!stat || !item) continue;
        if (item.section === "mcq" && answer.sel?.length) {
          stat.answered++;
          if (gradeMCQ(item, answer.sel, 1, false, 0) === 1) stat.correct++;
        } else if (item.section === "descriptive" && hasDescriptiveText(answer)) {
          stat.answered++;
          if (Object.hasOwn(grades, itemId)) {
            stat.averageMarks += grades[itemId]!.marks;
            stat.correct++;
          }
        }
      }
    }
    return { attemptId: str(attempt, "id"), name: str(attempt, guest ? "guest_name" : "full_name"),
      email: guest ? undefined : optional(str(attempt, "email")), rollNumber: optional(str(attempt, guest ? "guest_roll_number" : "roll_number")),
      guest, attemptNo: num(attempt, "attempt_no"), setCode: str(attempt, "set_code"), status, startedAt, submittedAt,
      timeTakenSeconds: start === null || end === null ? null : Math.trunc((end - start) / 1000),
      mcqScore: nNum(attempt, "mcq_score"), descriptiveScore: nNum(attempt, "descriptive_score"), totalScore: nNum(attempt, "total_score"),
      maxScore: num(attempt, "max_score"), tabSwitches: num(attempt, "tab_switch_count") };
  });
  for (const question of questions) {
    if (question.section === "mcq" && question.answered > 0) question.accuracy = round2(question.correct * 100 / question.answered);
    if (question.section === "descriptive" && question.correct > 0) question.averageMarks = round2(question.averageMarks / question.correct);
  }
  return { room, rows, questions };
}

export async function gradingQueue(c: Context) {
  const roomId = c.param("id"), row = await loadRoom(c, roomId, "grade");
  const room = await roomView(c, row);
  const items = (await paperItems(c, str(row, "paper_id"))).filter((item) => item.section === "descriptive");
  const descriptive = new Set(items.map((item) => item.id));
  const rows = await c.db.query(`SELECT a.id, a.status, a.answers_json, a.grading_json, a.guest_name, u.full_name FROM attempts a
    LEFT JOIN users u ON u.id = a.user_id WHERE a.room_id = ? AND a.deleted_at IS NULL AND a.status <> 'in_progress' ORDER BY a.started_at`, roomId);
  const attempts = rows.map((attempt) => {
    const grades = readGrades(attempt), answers: Record<string, string> = Object.create(null);
    let pending = 0;
    for (const [itemId, value] of Object.entries(readAnswers(attempt))) {
      if (descriptive.has(itemId) && value.text?.trim()) {
        answers[itemId] = value.text;
        if (!Object.hasOwn(grades, itemId)) pending++;
      }
    }
    return { attemptId: str(attempt, "id"), name: str(attempt, "full_name") || `${str(attempt, "guest_name")} (guest)`,
      status: str(attempt, "status"), answers, grades, pending, answeredCount: Object.keys(answers).length };
  });
  attempts.sort((a, b) => b.pending - a.pending);
  return { room, items, attempts };
}

const gradesInput = z.object({
  grades: z.record(z.string(), z.object({ marks: z.number().nullish(), feedback: z.string().nullish() }).nullable()).nullish(),
});

export async function saveGrades(c: Context) {
  const input = parse(gradesInput, (await c.body()) ?? {}), attemptId = c.param("id");
  const attempt = await c.db.one("SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", attemptId);
  if (!attempt) throw notFound("Attempt");
  const room = await loadRoom(c, str(attempt, "room_id"), "grade");
  const { items } = await roomItems(c, room);
  const now = nowISO(c);
  for (let retry = 0; retry < 6; retry++) {
    const current = await c.db.one("SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", attemptId);
    if (!current) throw notFound("Attempt");
    if (str(current, "status") === "in_progress") throw conflict("The attempt is still in progress");
    const grades = { ...readGrades(current) }, before = JSON.stringify(grades);
    for (const [itemId, grade] of Object.entries(input.grades ?? {})) {
      const item = items.get(itemId), marks = grade?.marks ?? 0;
      if (!item || item.section !== "descriptive") throw invalid("grades", "Unknown descriptive question");
      if (marks < 0 || marks > item.marks) throw invalid("grades", `Marks must be between 0 and ${item.marks}`);
      const feedback = truncateBytes((grade?.feedback ?? "").trim(), 2000);
      grades[itemId] = { marks: round2(marks), feedback: feedback || undefined, by: c.actor.userId, at: now };
    }
    const after = JSON.stringify(grades), scored = { ...current, grading_json: after };
    const changed = await guardedSessionChange(c, stmt("UPDATE attempts SET grading_json = ?, updated_at = ? WHERE id = ? AND grading_json IS ?",
      after, now, attemptId, nStr(current, "grading_json")), scoreStatement(c, scored, items, room), c.audit("rooms.grade", "attempt", attemptId, before, input));
    if (changed) return computeScores(scored, items, room);
  }
  throw conflict("Another grading update was saved. Please try again");
}
