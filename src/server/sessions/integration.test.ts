import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createRuntime, sweepCron } from "../app.ts";
import { openSQLite } from "../sqlite.ts";

type Room = {
  id: string; code: string; title: string; status: string; version: number; paperSets?: string[];
  openedAt: string | null; closedAt: string | null; canEdit: boolean; canGrade: boolean;
  counts: { joined: number; writing: number; submitted: number; graded: number; awaitingGrading: number; tabSwitches: number };
};
type Join = { attemptId: string; resumeKey?: string; resumed: boolean };
type Attempt = {
  id: string; guest: boolean; roomCode: string;
  status: string; deadlineAt: string; submittedAt: string;
  questions: { itemId: string; options?: { value: number; label: string; text: string }[] }[];
  answers: Record<string, unknown>;
  result?: { totalScore: number; pendingGrading: boolean; questions: Record<string, unknown>[] };
};

async function fixture(t: TestContext) {
  const { db, close, migrate } = openSQLite(":memory:");
  t.after(close);
  migrate();
  const start = "2026-07-26T12:00:00.000Z";
  let time = Date.parse(start);
  const runtime = createRuntime({
    db, env: { APP_ENV: "test" }, files: { get: async () => undefined, put: async () => {} },
    mailTransport: async () => {}, now: () => new Date(time),
  });
  async function send(method: string, path: string, status = 200, body?: unknown, cookie?: string) {
    const headers = new Headers({ "X-Requested-With": "qp-web" });
    if (cookie) headers.set("Cookie", cookie);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    const response = await runtime.fetch(new Request(`http://localhost/api/v1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), { after: () => {}, ip: "127.0.0.1" });
    assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
    return response;
  }
  async function api<T = Record<string, unknown>>(method: string, path: string, status = 200, body?: unknown, cookie?: string): Promise<T> {
    return await (await send(method, path, status, body, cookie)).json() as T;
  }
  async function login(name: string) {
    const response = await send("POST", "/auth/login", 200, { email: `${name}@example.invalid`, password: "example1" });
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith("qp_at="))?.split(";")[0];
    assert.ok(cookie);
    return cookie;
  }
  for (const [name, role] of [["owner", "setter"], ["grader", "setter"], ["student", "student"], ["other", "student"]]) {
    await db.exec(`INSERT INTO users(id, email, full_name, password, role, created_at, updated_at)
      VALUES (?, ?, ?, 'example1', ?, ?, ?)`, name, `${name}@example.invalid`, name, role!, start, start);
  }
  await db.exec(`INSERT INTO templates(id, name, settings_json, created_at, created_by, updated_at)
    VALUES ('template', 'Template', '{}', ?, 'owner', ?)`, start, start);
  await db.exec(`INSERT INTO papers(id, public_id, title, details_json, template_id, selection_mode, config_json, seed,
    total_marks, mcq_count, descriptive_count, created_at, created_by, updated_at)
    VALUES ('paper', 'P-TEST', 'Exam', '{}', 'template', 'manual', '{}', 44, 11, 2, 1, ?, 'owner', ?)`, start, start);
  const choices = [
    { id: "partial", type: "mcq_multi", marks: 4, deduction: 0.25, options: [{ text: "One", correct: true }, { text: "Two", correct: true }, { text: "No", correct: false }] },
    { id: "wrong", type: "mcq_single", marks: 2, deduction: 0.75, options: [{ text: "Right", correct: true }, { text: "Wrong", correct: false }] },
    { id: "written", type: "descriptive", marks: 5, deduction: 0, options: null },
  ];
  for (const [position, { id, type, marks, deduction, options }] of choices.entries()) {
    const section = options ? "mcq" : "descriptive";
    const optionsJSON = options ? JSON.stringify(options) : null;
    await db.exec(`INSERT INTO questions(id, type, stem, options_json, marks, difficulty, content_hash, scoring_mode,
      created_at, created_by, updated_at, negative_mark) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'owner', ?, ?)`,
    `q-${id}`, type, id, optionsJSON, marks, id, id === "partial" ? "partial" : "all_or_nothing", start, start, deduction);
    await db.exec(`INSERT INTO paper_items(id, paper_id, question_id, question_version_no, section, position, type, stem, options_json,
      marks, difficulty, created_at, updated_at, negative_mark, model_answer, explanation)
      VALUES (?, 'paper', ?, 1, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'Hidden model', 'Hidden explanation')`,
    id, `q-${id}`, section, position, type, id, optionsJSON, marks, start, start, deduction);
  }
  await db.exec(`INSERT INTO paper_sets(id, paper_id, set_code, order_json, created_at) VALUES ('set-a', 'paper', 'A', ?, ?)`,
  JSON.stringify({ mcq: ["partial", "wrong"], descriptive: ["written"], options: { partial: [2, 0, 1], wrong: [0, 1] } }), start);
  return { db, api, send, login, runtime, setTime: (value: string) => { time = Date.parse(value); } };
}

test("room access, guest resume, concurrent answer saves and mixed grading preserve exam contracts", async (t) => {
  const { db, api, send, login } = await fixture(t);
  const [owner, grader, student, other] = await Promise.all(["owner", "grader", "student", "other"].map(login));
  const created = await api<Room>("POST", "/rooms", 200, { paperId: "paper", shuffleQuestions: false, shuffleOptions: false, showCorrectAnswers: true }, owner);
  assert.equal((await db.one("SELECT status FROM papers WHERE id = 'paper'"))?.status, "finalised");
  assert.equal((await db.one("SELECT usage_count FROM questions WHERE id = 'q-wrong'"))?.usage_count, 1);
  const roomPath = `/rooms/${created.id}`, joinPath = `/join/${created.code.toLowerCase()}`;
  assert.equal(created.status, "draft");
  assert.equal((await api<{ error: { code: string } }>("POST", joinPath, 409, { guestName: "Guest" })).error.code, "session_not_open");
  await api("GET", roomPath, 404, undefined, grader);
  await send("PUT", `/staff-shares/rooms/${created.id}`, 204,
    { grants: [{ targetType: "teacher", targetId: "grader", permission: "grade" }] }, owner);
  const page = await api<{ items: Room[] }>("GET", "/rooms?limit=1", 200, undefined, grader);
  assert.equal(page.items[0]?.id, created.id);
  assert.equal(page.items[0]?.canGrade, true);
  assert.equal(page.items[0]?.canEdit, false);
  await api("PATCH", roomPath, 403, { title: "Not allowed" }, grader);
  const opened = await api<Room>("POST", `${roomPath}/open`, 200, undefined, owner);
  assert.deepEqual(opened.paperSets, ["A"]);
  const info = await api("GET", joinPath);
  assert.equal(info.questionCount, 3);
  assert.equal(info.hasQuestionDeductions, true);
  assert.equal(info.negativeMark, 0);

  const [joined, duplicate] = await Promise.all([
    api<Join>("POST", joinPath, 200, {}, student), api<Join>("POST", joinPath, 200, {}, student),
  ]);
  assert.equal(joined.attemptId, duplicate.attemptId);
  assert.notEqual(joined.resumed, duplicate.resumed);
  const guestResponse = await send("POST", joinPath, 200, { guestName: " Guest ", guestRollNumber: " R-1 " });
  const guest = await guestResponse.json() as Join;
  const guestCookie = guestResponse.headers.getSetCookie()[0]?.split(";")[0];
  assert.ok(guestCookie?.startsWith("qp_guest="));
  assert.ok(guest.resumeKey);
  const guestPath = `/attempts/${guest.attemptId}`, studentPath = `/attempts/${joined.attemptId}`;
  await api("GET", guestPath, 401);
  await api("GET", studentPath, 404, undefined, other);
  const started = await api<Attempt>("GET", guestPath, 200, undefined, guestCookie);
  assert.deepEqual({ id: started.id, guest: started.guest, code: started.roomCode },
    { id: guest.attemptId, guest: true, code: created.code });
  assert.ok(!("resumeKey" in started));
  assert.deepEqual(started.questions[0]?.options?.map(({ value, label }) => ({ value, label })),
    [{ value: 2, label: "A" }, { value: 0, label: "B" }, { value: 1, label: "C" }]);
  assert.doesNotMatch(JSON.stringify(started), /"correct"|Hidden model|Hidden explanation/);
  await Promise.all([
    api("PATCH", `${guestPath}/answers`, 200, { answers: { partial: { sel: [1, 99, 1] }, ignored: "bad" } }, guestCookie),
    api("PATCH", `${guestPath}/answers`, 200, { answers: { wrong: { sel: [1] }, written: { text: "An answer" } } }, guestCookie),
  ]);
  assert.deepEqual((await api<Attempt>("GET", guestPath, 200, undefined, guestCookie)).answers,
    { partial: { sel: [1, 1] }, wrong: { sel: [1] }, written: { text: "An answer" } });
  await send("POST", `${guestPath}/events`, 204, { type: "tab_switch", count: 2 }, guestCookie);
  assert.equal((await api<Room>("GET", `${roomPath}/monitor`, 200, undefined, owner)).counts.tabSwitches, 2);

  const submitted = await api<Attempt>("POST", `${studentPath}/submit`, 200, undefined, student);
  assert.equal(submitted.status, "graded");
  assert.equal(submitted.guest, false);
  assert.equal(submitted.result, undefined);
  assert.equal((await api<Attempt>("POST", `${guestPath}/submit`, 200, undefined, guestCookie)).result, undefined);
  const exhausted = await api<{ error: { code: string } }>("POST", joinPath, 409, {}, student);
  assert.equal(exhausted.error.code, "attempts_exhausted");
  assert.equal((await api<Room>("POST", `${roomPath}/close`, 200, undefined, owner)).counts.submitted, 2);
  const gq = await api<{ items: { id: string }[]; attempts: { attemptId: string; pending: number; answeredCount: number }[] }>("GET", `${roomPath}/grading`, 200, undefined, grader);
  assert.deepEqual(gq.items.map(({ id }) => id), ["written"]);
  assert.equal(gq.attempts[0]?.attemptId, guest.attemptId);
  assert.equal(gq.attempts[0]?.pending, 1);
  // The logged-in student wrote no descriptive answer: nothing to grade, already scored as graded.
  assert.deepEqual(gq.attempts.map((attempt) => attempt.answeredCount), [1, 0]);
  assert.equal((await api<Room>("GET", roomPath, 200, undefined, owner)).counts.awaitingGrading, 1);
  const grading = await api("PUT", `${guestPath}/grades`, 200, { grades: { written: { marks: 3, feedback: "Clear" } } }, grader);
  assert.deepEqual(grading, { mcqScore: 1.25, descriptiveScore: 3, totalScore: 4.25, graded: true });
  assert.equal((await api<Room>("GET", roomPath, 200, undefined, owner)).counts.awaitingGrading, 0);

  await api("POST", joinPath, 422, { resumeKey: guest.attemptId });
  const resumed = await send("POST", joinPath, 200, { resumeKey: guest.resumeKey });
  assert.deepEqual(await resumed.json(), { attemptId: guest.attemptId, resumed: true });
  const final = await api<Attempt>("GET", guestPath, 200, undefined, resumed.headers.getSetCookie()[0]?.split(";")[0]);
  assert.equal(final.result?.totalScore, 4.25);
  assert.equal(final.result?.pendingGrading, false);
  assert.deepEqual(final.result?.questions[0]?.correctValues, [0, 1]);
  assert.equal(final.result?.questions[2]?.modelAnswer, "Hidden model");
  assert.equal(final.result?.questions[2]?.feedback, "Clear");
  const results = await api<{ rows: { rollNumber?: string; totalScore: number }[]; questions: { answered: number; averageMarks: number }[] }>(
    "GET", `${roomPath}/results`, 200, undefined, owner,
  );
  assert.equal(results.rows.find((row) => row.rollNumber === "R-1")?.totalScore, 4.25);
  assert.equal(results.questions[2]?.averageMarks, 3);
  const mine = await api<{ released: boolean; totalScore: number }[]>("GET", "/me/attempts", 200, undefined, student);
  assert.equal(mine[0]?.released, true);
  assert.equal(mine[0]?.totalScore, 0);
  assert.equal((await api<Room>("POST", `${roomPath}/archive`, 200, undefined, owner)).status, "archived");
  await send("DELETE", roomPath, 204, undefined, owner);
  await api("GET", roomPath, 404, undefined, owner);
});

test("scheduled transitions and closing-time edits enforce deadlines and release results", async (t) => {
  const { db, api, login, runtime, setTime } = await fixture(t);
  const [owner, student] = await Promise.all(["owner", "student"].map(login));
  const created = await api<Room>("POST", "/rooms", 200, {
    paperId: "paper", opensAt: "2026-07-26T14:01:00+02:00", closesAt: "2026-07-26T12:05:00Z",
    durationMinutes: 2, accessMode: "login_required",
  }, owner);
  const roomPath = `/rooms/${created.id}`, joinPath = `/join/${created.code}`;
  assert.equal(created.status, "scheduled");
  setTime("2026-07-26T12:01:00.000Z");
  const [open, otherRead] = await Promise.all([
    api<Room>("GET", `${roomPath}/monitor`, 200, undefined, owner), api<Room>("GET", roomPath, 200, undefined, owner),
  ]);
  assert.equal(open.status, "open");
  assert.equal(open.openedAt, "2026-07-26T12:01:00.000Z");
  assert.equal(open.version, created.version + 1);
  assert.equal(otherRead.version, open.version);
  await api("POST", joinPath, 401, { guestName: "Guest" });
  const join = await api<Join>("POST", joinPath, 200, {}, student), path = `/attempts/${join.attemptId}`;
  assert.equal((await api<Attempt>("GET", path, 200, undefined, student)).deadlineAt, "2026-07-26T12:03:00.000Z");
  const stale = await api<{ error: { code: string } }>("PATCH", roomPath, 409, { version: created.version, title: "Stale" }, owner);
  assert.equal(stale.error.code, "version_conflict");
  await api("PATCH", roomPath, 200, { version: open.version, closesAt: "2026-07-26T12:04:00Z", clearDuration: true }, owner);
  assert.equal((await api<Attempt>("GET", path, 200, undefined, student)).deadlineAt, "2026-07-26T12:04:00.000Z");
  await api("PATCH", `${path}/answers`, 200, { answers: { wrong: { sel: [0] } } }, student);
  setTime("2026-07-26T12:04:00.000Z");
  assert.deepEqual(await runtime.scheduled(sweepCron), { roomsChanged: 1, attemptsGraded: 1, emailsSent: 0 });
  const closed = await api<Room>("GET", roomPath, 200, undefined, owner);
  assert.equal(closed.closedAt, "2026-07-26T12:04:00.000Z");
  const result = await api<Attempt>("GET", path, 200, undefined, student);
  assert.equal(result.status, "graded");
  assert.equal(result.submittedAt, closed.closedAt);
  assert.equal(result.result?.totalScore, 2);
  assert.equal(result.result?.questions[1]?.correctValues, undefined);
  const denied = await api<{ error: { code: string } }>("PATCH", `${path}/answers`, 409, {}, student);
  assert.equal(denied.error.code, "attempt_closed");
  const audits = await db.query("SELECT action, actor_role FROM audit_logs WHERE entity_id = ? AND actor_role = 'system' ORDER BY occurred_at", created.id);
  assert.deepEqual(audits.map((row) => row.action), ["rooms.open", "rooms.close"]);
});

test("an individual deadline keeps its save grace and then auto-submits at the deadline", async (t) => {
  const { api, login, setTime } = await fixture(t);
  const [owner, student] = await Promise.all(["owner", "student"].map(login));
  const room = await api<Room>("POST", "/rooms", 200, { paperId: "paper", durationMinutes: 1, resultsVisibility: "immediate" }, owner);
  await api("POST", `/rooms/${room.id}/open`, 200, undefined, owner);
  const { attemptId } = await api<Join>("POST", `/join/${room.code}`, 200, {}, student);
  const path = `/attempts/${attemptId}`;
  setTime("2026-07-26T12:01:30.000Z");
  await api("PATCH", `${path}/answers`, 200, { answers: { wrong: { sel: [0] } } }, student);
  setTime("2026-07-26T12:01:30.001Z");
  const final = await api<Attempt>("GET", path, 200, undefined, student);
  assert.equal(final.status, "graded");
  assert.equal(final.submittedAt, "2026-07-26T12:01:00.000Z");
  assert.equal(final.result?.totalScore, 2);
  assert.equal((await api<Room>("GET", `/rooms/${room.id}`, 200, undefined, owner)).status, "open");
});
