import { z } from "zod";
import { ApiError, bool, conflict, id, invalid, json, notFound, num, parse, stmt, str } from "../core.ts";
import type { Context, Row } from "../core.ts";
import { paperHasDeductions } from "../papers/index.ts";
import {
  applyDue, attemptDeadline, attemptResult, effectiveDeduction, gradePending, guardedSessionChange, nowISO, nNum, nStr, readAnswers, readLayout,
  readTime, resultsReleased, roomItems, scoreStatement, timeISO, truncateBytes,
} from "./rooms.ts";

const joinInput = z.object({
  guestName: z.string().nullish(),
  guestRollNumber: z.string().nullish(),
  resumeKey: z.string().nullish(),
  turnstileToken: z.string().nullish(),
});
const encoder = new TextEncoder();
const labels = "ABCDEF";

async function roomByCode(c: Context): Promise<Row> {
  const row = await c.db.one(`SELECT r.*, p.total_marks, p.mcq_count, p.descriptive_count, p.config_json FROM rooms r JOIN papers p ON p.id = r.paper_id
    WHERE r.code = ? AND r.deleted_at IS NULL`, c.param("code").trim().toUpperCase());
  if (!row) throw notFound("Session");
  return applyDue(c, row);
}

export async function joinInfo(c: Context) {
  const room = await roomByCode(c), roomId = str(room, "id");
  const useQuestionDeductions = bool(room, "use_question_deductions");
  const hasQuestionDeductions = useQuestionDeductions && await paperHasDeductions(c, str(room, "paper_id"));
  const attempts = c.actor.userId ? await c.db.query(
    "SELECT id, status FROM attempts WHERE room_id = ? AND user_id = ? AND deleted_at IS NULL", roomId, c.actor.userId,
  ) : [];
  const active = attempts.findLast((attempt) => str(attempt, "status") === "in_progress");
  const totals = await setTotals(c, room);
  return {
    code: str(room, "code"), title: str(room, "title"), status: str(room, "status"),
    opensAt: nStr(room, "opens_at"), closesAt: nStr(room, "closes_at"), durationMinutes: nNum(room, "duration_minutes"),
    accessMode: str(room, "access_mode"), questionCount: totals.questionCount,
    totalMarks: totals.totalMarks, negativeMark: useQuestionDeductions ? 0 : num(room, "negative_mark"),
    hasQuestionDeductions, serverTime: nowISO(c), existingAttemptId: active ? str(active, "id") : undefined,
    attemptsUsed: attempts.length, maxAttempts: num(room, "max_attempts"), turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || undefined,
  };
}

async function sha256(value: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function guestResult(c: Context, attemptId: string, roomId: string, deadline: number | null, resumed: boolean, resumeKey?: string) {
  const now = +c.now(), expires = deadline === null ? now + 86_400_000 : Math.max(deadline, now) + 600_000;
  await c.guestToken(attemptId, roomId, new Date(expires));
  return { attemptId, ...(resumeKey ? { resumeKey } : {}), resumed };
}

function shuffle<T>(values: T[]): void {
  for (let n = values.length - 1; n > 0; n--) {
    const j = Math.floor(Math.random() * (n + 1));
    [values[n], values[j]] = [values[j]!, values[n]!];
  }
}

interface SetOrder {
  mcq?: string[];
  descriptive?: string[];
  options?: Record<string, number[]>;
  /** Multiple-set papers: the marks of this set, whose questions differ from other sets. */
  totalMarks?: number;
}

/**
 * Questions and marks shown before joining. A multiple-set paper prints only some of its pool in each set, so
 * these come from the session's set (set A when sets are random) instead of the whole paper.
 */
async function setTotals(c: Context, room: Row): Promise<{ questionCount: number; totalMarks: number }> {
  const whole = { questionCount: num(room, "mcq_count") + num(room, "descriptive_count"), totalMarks: num(room, "total_marks") };
  const multiSet = json<{ multiSet?: { mcqPerSet: number; descriptivePerSet: number } }>(room, "config_json", {})?.multiSet;
  if (!multiSet) return whole;
  const set = await c.db.one("SELECT order_json FROM paper_sets WHERE paper_id = ? AND set_code = ?",
    str(room, "paper_id"), str(room, "set_mode") === "random" ? "A" : str(room, "set_code") || "A");
  const order = set ? json<SetOrder>(set, "order_json", {}) ?? {} : {};
  return {
    questionCount: multiSet.mcqPerSet + multiSet.descriptivePerSet,
    totalMarks: order.totalMarks ?? whole.totalMarks,
  };
}

async function makeLayout(c: Context, room: Row) {
  const paperId = str(room, "paper_id");
  let setCode = str(room, "set_code");
  if (str(room, "set_mode") === "random") {
    const sets = await c.db.query("SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY length(set_code), set_code", paperId);
    if (sets.length) setCode = str(sets[Math.floor(Math.random() * sets.length)]!, "set_code");
  }
  setCode ||= "A";
  const set = await c.db.one("SELECT order_json FROM paper_sets WHERE paper_id = ? AND set_code = ?", paperId, setCode);
  if (!set) throw conflict("The paper of this session has no question set");
  const order = json<SetOrder>(set, "order_json", {}) ?? {};
  const mcq = [...order.mcq ?? []], descriptive = [...order.descriptive ?? []];
  if (bool(room, "shuffle_questions")) { shuffle(mcq); shuffle(descriptive); }
  const items = mcq.map((id) => {
    const opts = [...order.options?.[id] ?? []];
    if (bool(room, "shuffle_options")) shuffle(opts);
    return { id, section: "mcq", opts: opts.length ? opts : undefined };
  });
  items.push(...descriptive.map((id) => ({ id, section: "descriptive", opts: undefined })));
  return { setCode, layout: JSON.stringify({ items: items.length ? items : null }), maxScore: order.totalMarks ?? num(room, "total_marks") };
}

export async function join(c: Context) {
  const input = parse(joinInput, (await c.body()) ?? {});
  let room = await roomByCode(c);
  const roomId = str(room, "id");
  if (input.resumeKey?.trim()) {
    const attempt = await c.db.one("SELECT id, deadline_at FROM attempts WHERE room_id = ? AND guest_key_hash = ? AND deleted_at IS NULL",
      roomId, await sha256(input.resumeKey.trim()));
    if (!attempt) throw invalid("resumeKey", "This resume key does not match an attempt in this session");
    return guestResult(c, str(attempt, "id"), roomId, readTime(nStr(attempt, "deadline_at")), true);
  }
  const userId = c.actor.userId || null;
  let guestName: string | null = null, guestRoll: string | null = null, keyHash: string | null = null, resumeKey: string | undefined;
  for (let retry = 0; retry < 6; retry++) {
    if (userId) {
      const active = await c.db.one(`SELECT id FROM attempts WHERE room_id = ? AND user_id = ?
        AND status = 'in_progress' AND deleted_at IS NULL`, roomId, userId);
      if (active) return { attemptId: str(active, "id"), resumed: true };
    }
    const status = str(room, "status");
    if (status === "draft" || status === "scheduled") throw new ApiError(409, "session_not_open", "This session has not opened yet");
    if (status !== "open") throw new ApiError(409, "session_closed", "This session is closed");
    let attemptsUsed = 0;
    if (userId) {
      const used = await c.db.one("SELECT COUNT(*) AS n FROM attempts WHERE room_id = ? AND user_id = ? AND deleted_at IS NULL", roomId, userId);
      attemptsUsed = used ? num(used, "n") : 0;
      if (attemptsUsed >= num(room, "max_attempts")) throw new ApiError(409, "attempts_exhausted", "You have used all attempts for this session");
    } else {
      if (str(room, "access_mode") !== "guest_allowed") {
        throw new ApiError(401, "login_required", "Please log in to join this session");
      }
      if (!keyHash) {
        guestName = input.guestName?.trim() || null;
        if (!guestName || encoder.encode(input.guestName ?? "").length > 120) throw invalid("guestName", "Please enter your name");
        if (!await c.verifyTurnstile(input.turnstileToken ?? "").catch(() => false)) throw invalid("turnstileToken", "Verification check failed, please try again");
        if (!await c.hit("join:ip", c.actor.ip, 120).catch(() => false)) throw new ApiError(429, "rate_limited", "Too many requests, try again later");
        guestRoll = input.guestRollNumber?.trim() || null;
        resumeKey = randomKey();
        keyHash = await sha256(resumeKey);
      }
    }
    const { setCode, layout, maxScore } = await makeLayout(c, room);
    const now = c.now(), expires = readTime(nStr(room, "closes_at")), attemptId = id();
    const deadline = attemptDeadline(+now, nNum(room, "duration_minutes"), expires);
    const ts = now.toISOString();
    // Insert against the same room version and attempt count that produced this layout and deadline.
    const inserted = await c.db.exec(`INSERT INTO attempts(id, room_id, user_id, guest_name, guest_roll_number, guest_key_hash, attempt_no, set_code,
      layout_json, answers_json, status, started_at, deadline_at, max_score, created_at, updated_at)
      SELECT ?, r.id, ?, ?, ?, ?, ?, ?, ?, '{}', 'in_progress', ?, ?, ?, ?, ? FROM rooms r
      WHERE r.id = ? AND r.version = ? AND r.status = 'open' AND r.deleted_at IS NULL AND (r.closes_at IS NULL OR r.closes_at > ?)
        AND (? IS NULL OR (SELECT COUNT(*) FROM attempts WHERE room_id = r.id AND user_id = ? AND deleted_at IS NULL) = ?)
        AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM attempts WHERE room_id = r.id AND user_id = ? AND status = 'in_progress' AND deleted_at IS NULL))`,
    attemptId, userId, guestName, guestRoll, keyHash, attemptsUsed + 1, setCode, layout, ts, timeISO(deadline), maxScore, ts, ts,
    roomId, num(room, "version"), ts, userId, userId, attemptsUsed, userId, userId);
    if (inserted) return userId ? { attemptId, resumed: false } : guestResult(c, attemptId, roomId, deadline, false, resumeKey);
    room = await roomByCode(c);
  }
  throw conflict("The session changed while joining. Please try again");
}

async function ownedAttempt(c: Context): Promise<{ attempt: Row; room: Row }> {
  const attemptId = c.param("id");
  const attempt = await c.db.one("SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", attemptId);
  const userId = c.actor.userId, guestAttemptId = c.actor.guestAttemptId;
  if (!attempt || !(userId && str(attempt, "user_id") === userId || guestAttemptId && guestAttemptId === attemptId)) {
    throw notFound("Attempt");
  }
  const original = await c.db.one("SELECT r.* FROM rooms r WHERE r.id = ?", str(attempt, "room_id"));
  if (!original) throw notFound("Attempt");
  const room = await applyDue(c, original);
  const current = await c.db.one("SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", attemptId);
  if (!current) throw notFound("Attempt");
  return { attempt: current, room };
}

export async function getAttempt(c: Context) {
  let { attempt, room } = await ownedAttempt(c);
  if (str(attempt, "status") !== "in_progress" && nNum(attempt, "mcq_score") === null) {
    await gradePending(c, str(room, "id"), 25);
    attempt = await c.db.one("SELECT * FROM attempts WHERE id = ?", str(attempt, "id")) ?? attempt;
  }
  const { items } = await roomItems(c, room);
  const questions = readLayout(attempt).flatMap((entry, i) => {
    const item = items.get(entry.id);
    if (!item) return [];
    const options = (entry.opts ?? []).flatMap((value, j) => {
      const option = item.options?.[value];
      return option ? [{ value, label: labels.charAt(j), text: option.text }] : [];
    });
    return [{ itemId: entry.id, number: i + 1, section: item.section, multi: item.type === "mcq_multi",
      stem: item.stem, marks: item.marks, negativeMark: effectiveDeduction(item, room), options: options.length ? options : undefined }];
  });
  const status = str(attempt, "status");
  return {
    id: str(attempt, "id"), status, guest: !str(attempt, "user_id"), roomCode: str(room, "code"),
    roomTitle: str(room, "title"), roomStatus: str(room, "status"), serverTime: nowISO(c),
    startedAt: str(attempt, "started_at"), deadlineAt: nStr(attempt, "deadline_at"), durationMinutes: nNum(room, "duration_minutes"),
    submittedAt: nStr(attempt, "submitted_at"), negativeMark: bool(room, "use_question_deductions") ? 0 : num(room, "negative_mark"),
    maxScore: num(attempt, "max_score"), questions, answers: readAnswers(attempt), resultsVisibility: str(room, "results_visibility"),
    result: status !== "in_progress" && resultsReleased(room) ? attemptResult(attempt, room, items) : undefined,
  };
}

const answersInput = z.object({ answers: z.record(z.string(), z.unknown()).nullish() });
const answerValue = z.object({ sel: z.array(z.number().int().nullable()).nullish(), text: z.string().nullish() }).nullable();

export async function saveAnswers(c: Context) {
  const input = parse(answersInput, (await c.body()) ?? {});
  for (let retry = 0; retry < 6; retry++) {
    const { attempt } = await ownedAttempt(c);
    if (str(attempt, "status") !== "in_progress") throw new ApiError(409, "attempt_closed", "This attempt has been submitted");
    const now = c.now(), deadline = readTime(nStr(attempt, "deadline_at"));
    if (deadline !== null && +now > deadline + 30_000) {
      throw new ApiError(409, "deadline_passed", "Time is up; answers can no longer be changed");
    }
    const valid = new Map(readLayout(attempt).map((entry) => [entry.id, entry]));
    const answers = { ...readAnswers(attempt) };
    const updates = Object.entries(input.answers ?? {});
    if (updates.length > 500) throw invalid("answers", "Too many answers in one save");
    for (const [itemId, raw] of updates) {
      const entry = valid.get(itemId);
      if (!entry) continue;
      const parsed = answerValue.safeParse(raw);
      if (!parsed.success) throw invalid("answers", "Invalid answer format");
      if (entry.section === "mcq") {
        const allowed = new Set(entry.opts ?? []);
        const selected = (parsed.data?.sel ?? []).map((value) => value ?? 0).filter((value) => allowed.has(value));
        answers[itemId] = selected.length ? { sel: selected } : {};
      } else {
        answers[itemId] = { text: truncateBytes(parsed.data?.text ?? "", 20_000) };
      }
    }
    const savedAt = now.toISOString();
    const changed = await c.db.exec(`UPDATE attempts SET answers_json = ?, last_saved_at = ?, updated_at = ?
      WHERE id = ? AND status = 'in_progress' AND answers_json = ? AND deadline_at IS ? AND deleted_at IS NULL`,
    JSON.stringify(answers), savedAt, savedAt, str(attempt, "id"), str(attempt, "answers_json"), nStr(attempt, "deadline_at"));
    if (changed) return { savedAt };
  }
  throw conflict("Another answer update was saved. Please try again");
}

export async function submitAttempt(c: Context) {
  const attemptId = c.param("id");
  for (let retry = 0; retry < 6; retry++) {
    const { attempt, room } = await ownedAttempt(c);
    if (str(attempt, "status") !== "in_progress") return getAttempt(c);
    const now = nowISO(c), { items } = await roomItems(c, room);
    const changed = await guardedSessionChange(c, stmt(`UPDATE attempts SET status = 'submitted', submitted_at = ?, updated_at = ?
      WHERE id = ? AND status = 'in_progress' AND answers_json = ? AND deleted_at IS NULL`,
    now, now, attemptId, str(attempt, "answers_json")), scoreStatement(c, { ...attempt, status: "submitted" }, items, room));
    if (changed) return getAttempt(c);
  }
  throw conflict("The attempt changed while submitting. Please try again");
}

const eventInput = z.object({ type: z.string().nullish(), count: z.number().int().nullish() });

export async function recordEvent(c: Context): Promise<void> {
  const input = parse(eventInput, (await c.body()) ?? {});
  const { attempt } = await ownedAttempt(c), count = input.count ?? 0;
  if (input.type !== "tab_switch" || count < 1 || count > 100) return;
  await c.db.exec("UPDATE attempts SET tab_switch_count = tab_switch_count + ? WHERE id = ? AND status = 'in_progress'", count, str(attempt, "id"));
}

export async function myAttempts(c: Context) {
  const rows = await c.db.query(`SELECT a.id, a.status, a.started_at, a.submitted_at, a.total_score, a.max_score, r.title, r.code, r.status AS room_status,
    r.results_visibility FROM attempts a JOIN rooms r ON r.id = a.room_id WHERE a.user_id = ? AND a.deleted_at IS NULL ORDER BY a.started_at DESC LIMIT 200`,
  c.actor.userId);
  return rows.map((row) => {
    const status = str(row, "status");
    const released = status !== "in_progress" && resultsReleased({ status: str(row, "room_status"), results_visibility: str(row, "results_visibility") });
    return {
      attemptId: str(row, "id"), roomTitle: str(row, "title"), roomCode: str(row, "code"), status, startedAt: str(row, "started_at"),
      submittedAt: nStr(row, "submitted_at"), totalScore: released ? nNum(row, "total_score") : null, maxScore: num(row, "max_score"), released,
    };
  });
}
