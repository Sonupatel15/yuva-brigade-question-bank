import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createRuntime } from "../app.ts";
import { openSQLite } from "../sqlite.ts";
import { importSampleBank } from "./imports.ts";
import type { QuestionView } from "./index.ts";

async function fixture(t: TestContext) {
  const { db, close, migrate } = openSQLite(":memory:");
  t.after(close);
  migrate();
  const now = "2026-12-01T10:00:00.000Z";
  const runtime = createRuntime({
    db, env: { APP_ENV: "test" }, files: { get: async () => undefined, put: async () => {} },
    mailTransport: async () => {}, now: () => new Date(now),
  });
  let cookie = "";
  async function send(method: string, path: string, status = 200, body?: unknown) {
    const headers = new Headers({ "X-Requested-With": "qp-web", Cookie: cookie });
    const response = await runtime.fetch(new Request(`http://localhost/api/v1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), { after: () => {}, ip: "127.0.0.1" });
    assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
    return response;
  }
  async function api<T>(method: string, path: string, status = 200, body?: unknown): Promise<T> {
    return await (await send(method, path, status, body)).json() as T;
  }
  await db.exec(`INSERT INTO users(id,email,full_name,password,role,created_at,updated_at)
    VALUES ('teacher','teacher@example.invalid','Teacher','example1','setter',?,?)`, now, now);
  await send("GET", "/questions", 401);
  const login = await send("POST", "/auth/login", 200, { email: "teacher@example.invalid", password: "example1" });
  cookie = login.headers.getSetCookie().find((value) => value.startsWith("qp_at="))?.split(";")[0] ?? "";
  assert.ok(cookie);
  return { db, send, api, now, system: runtime.system };
}

test("question filters, snapshots and duplicate hashes retain existing bank behavior", async (t) => {
  const { api, db, send } = await fixture(t);
  const input = {
    type: "mcq", stem: "Which city was the capital?", options: [{ text: "Raigad", correct: true }, { text: "Delhi" }],
    difficulty: 2, negativeMark: 0.5, subject: "History; Politics", topic: "History > Poetry; Politics > Civic", tags: ["Mixed"],
  };
  const q = await api<QuestionView>("POST", "/questions", 200, input);
  const path = `/questions/${q.id}`;
  assert.deepEqual(q.subjects, ["History", "Politics"]);
  assert.deepEqual(q.topics, ["Politics > Civic", "History > Poetry"]);
  assert.equal(q.language, "en");
  assert.equal(q.usedInPapers, 0);
  assert.equal((await db.one("SELECT content_hash FROM questions WHERE id = ?", q.id))?.content_hash,
    createHash("sha256").update("mcq|which city was the capital|delhi|raigad").digest("hex"));
  const duplicate = await api<{ error: { code: string; details: { existingId: string } } }>("POST", "/questions", 409, {
    ...input, stem: "Q2. WHICH city was the capital !", options: [{ text: "Delhi" }, { text: "Raigad.", correct: true }],
  });
  assert.equal(duplicate.error.code, "duplicate");
  assert.equal(duplicate.error.details.existingId, q.id);

  const { topics, tags } = await api<{ topics: { id: string; name: string }[]; tags: { id: string }[] }>("GET", "/taxonomy");
  const civic = topics.find((topic) => topic.name === "Civic");
  assert.ok(civic);
  const matches = await api<{ total: number }>("GET", `/questions?language=en&topic=${civic.id}&difficulty=2&marks=1&q=Raigad`);
  assert.equal(matches.total, 1);
  const available = await api<{ mcq: number[] }>("POST", "/questions/availability", 200, {
    filters: { includeTopicIds: [civic.id], includeUntagged: false },
  });
  assert.deepEqual(available.mcq, [0, 1, 0, 0, 0]);
  const filters = encodeURIComponent(JSON.stringify({ includeTopicIds: [civic.id], excludeTagIds: [tags[0]!.id] }));
  assert.deepEqual((await api<{ mcq: number[] }>("GET", `/questions/availability?filters=${filters}`)).mcq, [0, 0, 0, 0, 0]);

  const edit = { partial: true, version: q.version, stem: "DNA ಎಂದರೇನು?", language: "auto", negativeMark: 0 };
  const updated = await api<QuestionView>("PATCH", path, 200, edit);
  assert.equal(updated.language, "kn");
  assert.equal(updated.negativeMark, 0);
  const stale = await api<{ error: { code: string; details: QuestionView } }>("PATCH", path, 409, edit);
  assert.equal(stale.error.code, "version_conflict");
  assert.equal(stale.error.details.version, updated.version);
  const versions = await api<{ snapshot: { negativeMark: number } }[]>("GET", `${path}/versions`);
  assert.equal(versions[0]?.snapshot.negativeMark, 0.5);
  const restored = await api<QuestionView>("POST", `${path}/versions/${q.version}/restore`);
  assert.equal(restored.language, "en");
  assert.equal(restored.negativeMark, 0.5);
  await send("DELETE", path, 204);
  assert.equal((await api<{ total: number }>("GET", "/questions/deleted")).total, 1);
  assert.equal((await api<QuestionView>("POST", `${path}/restore`)).deletedAt, undefined);
});

test("import preview and commit detect language, classify repeats, and undo only unused questions", async (t) => {
  const { api, db, now } = await fixture(t);
  const { batch } = await api<{ batch: { id: string } }>("POST", "/imports", 200, {
    fileName: "Bank.xlsx", fileSha256: "f".repeat(64), totalRows: 4,
  });
  const path = `/imports/${batch.id}`;
  const base = { difficulty: "2", options: ["Yes", "No"], correctAnswer: "B" };
  const rows = [
    { ...base, row: 2, slNo: "4", question: "ಈ ಉತ್ತರ ಸರಿಯೇ?", negativeMark: "1.25", inclusion: "Must include" },
    { ...base, row: 3, question: "Q4. ಈ ಉತ್ತರ ಸರಿಯೇ!", options: ["No", "Yes"], correctAnswer: "A" },
    { ...base, row: 4, question: "What is given ಇಲ್ಲಿ?", correctAnswer: "Option 1 and Opt. 2" },
    { ...base, row: 5, question: "Need two options", options: ["Yes"], inclusion: "sometimes" },
  ];
  type Report = { status: string; language?: string; detectedLanguage?: boolean; languageReview?: string; questionId?: string };
  const first = await api<Report[]>("POST", `${path}/rows`, 200, { mcq: rows.slice(0, 1) });
  assert.equal(first[0]?.language, "kn");
  assert.equal(first[0]?.detectedLanguage, true);
  const report = await api<Report[]>("POST", `${path}/rows`, 200, { mcq: rows.slice(1) });
  assert.deepEqual(report.map((r) => r.status), ["duplicate_in_file", "new", "invalid"]);
  assert.match(report[1]?.languageReview ?? "", /Mixed scripts/);
  assert.deepEqual(await api("POST", `${path}/rows`, 200, { mcq: rows.slice(0, 1) }), []);
  const { summary } = await api<{ summary: Record<string, number> }>("POST", `${path}/commit`, 200, { mcq: rows, final: true });
  assert.deepEqual(summary, { inserted: 2, duplicate_in_file: 1, invalid: 1 });
  const saved = await api<{ rows: Report[] }>("GET", path);
  const used = saved.rows[0]?.questionId;
  assert.ok(used);
  const source = await db.one("SELECT source_ref, negative_mark, inclusion FROM questions WHERE id = ?", used);
  assert.equal(source?.source_ref, "Bank.xlsx#MCQ Questions#Sl No 4");
  assert.equal(source?.negative_mark, 1.25);
  assert.equal(source?.inclusion, "must_include");
  assert.equal((await db.one("SELECT inclusion FROM questions WHERE id <> ? AND deleted_at IS NULL", used))?.inclusion, "optional");
  await db.exec(`INSERT INTO templates(id,name,settings_json,created_at,created_by,updated_at)
    VALUES ('template','Template','{}',?,'teacher',?)`, now, now);
  await db.exec(`INSERT INTO papers(id,public_id,title,details_json,template_id,selection_mode,config_json,seed,created_at,created_by,updated_at)
    VALUES ('paper','P-TEST','Exam','{}','template','manual','{}',1,?,'teacher',?)`, now, now);
  await db.exec(`INSERT INTO paper_items(id,paper_id,question_id,question_version_no,section,position,type,stem,marks,difficulty,created_at,updated_at)
    SELECT 'item','paper',id,version,'mcq',1,type,stem,marks,difficulty,?,? FROM questions WHERE id = ?`, now, now, used);

  assert.deepEqual(await api("POST", `${path}/undo`), { deleted: 1, keptBecauseUsed: 1 });
  assert.equal((await api<QuestionView>("GET", `/questions/${used}`)).deletedAt, undefined);
  const skipped = await api<QuestionView>("GET", `/questions/${saved.rows[2]?.questionId}`);
  assert.equal(skipped.deletedAt, now);
});

test("minimal imports default difficulty and preserve comma-containing options", async (t) => {
  const { api } = await fixture(t);
  const { batch } = await api<{ batch: { id: string } }>("POST", "/imports", 200, {
    fileName: "Minimal.xlsx", fileSha256: "a".repeat(64), totalRows: 4,
  });
  const path = `/imports/${batch.id}`;
  const input = {
    mcq: [
      { row: 2, question: "Which option names two colors, not one?", options: ["Red, blue", "Green"], correctAnswer: "Red, blue" },
      { row: 3, question: "Which choices contain a pair?", options: ["A cat, a dog", "A bird", "A cow, a goat"], correctAnswer: "A,C", difficulty: " " },
      { row: 4, question: "Which level is invalid?", options: ["Zero", "Five"], correctAnswer: "A", difficulty: "0" },
    ],
    descriptive: [{ row: 2, question: "Explain the rule", answer: "An example, then a summary." }],
  };
  type Report = { status: string; questionId?: string; errors?: Array<{ column: string }> };
  const preview = await api<Report[]>("POST", `${path}/rows`, 200, input);
  assert.deepEqual(preview.map(({ status }) => status), ["new", "new", "invalid", "new"]);
  assert.equal(preview[2]?.errors?.[0]?.column, "Difficulty Level (1-5)");

  const { insertedRows } = await api<{ insertedRows: number }>("POST", `${path}/commit`, 200, { ...input, final: true });
  assert.equal(insertedRows, 3);
  const { rows } = await api<{ rows: Report[] }>("GET", path);
  const questions = await Promise.all(rows.filter(({ questionId }) => questionId)
    .map(({ questionId }) => api<QuestionView>("GET", `/questions/${questionId}`)));
  const [single, multi, descriptive] = questions;
  assert.deepEqual(questions.map(({ difficulty }) => difficulty), [3, 3, 3]);
  assert.deepEqual(questions.map(({ marks }) => marks), [1, 1, 5]);
  assert.deepEqual(single?.subjects, []);
  assert.deepEqual(single?.topics, []);
  assert.deepEqual(single?.options, [{ text: "Red, blue", correct: true }, { text: "Green", correct: false }]);
  assert.deepEqual(multi?.options, [
    { text: "A cat, a dog", correct: true }, { text: "A bird", correct: false }, { text: "A cow, a goat", correct: true },
  ]);
  assert.equal(descriptive?.modelAnswer, "An example, then a summary.");
});

test("the sample bank and all named duplicate cases retain their import results", async (t) => {
  const { api } = await fixture(t);
  type Entry = { slNo: string; expected?: string };
  type Fixture = { mcq: Entry[]; descriptive: Entry[] };
  type Report = { status: string; sheet: keyof Fixture; slNo: string };
  const read = (file: string): Fixture =>
    JSON.parse(readFileSync(new URL(`../../../tests/fixtures/${file}.json`, import.meta.url), "utf8"));
  const bank = read("sample_bank");
  const start = (fileName: string, hash: string, data: Fixture) =>
    api<{ batch: { id: string } }>("POST", "/imports", 200, {
      fileName, fileSha256: hash.repeat(64), totalRows: data.mcq.length + data.descriptive.length,
    });

  const { batch } = await start("sample.xlsx", "e", bank);
  const path = `/imports/${batch.id}`;
  const chunks = [{ mcq: bank.mcq }, { descriptive: bank.descriptive }];
  const preview: Report[] = [];
  for (const chunk of chunks) preview.push(...await api<Report[]>("POST", `${path}/rows`, 200, chunk));
  assert.equal(preview.length, 120);
  assert.ok(preview.every(({ status }) => status === "new"));
  await api("POST", `${path}/commit`, 200, chunks[0]);
  const { insertedRows } = await api<{ insertedRows: number }>("POST", `${path}/commit`, 200, { ...chunks[1], final: true });
  assert.equal(insertedRows, 120);
  assert.equal((await api<{ untaggedCount: number }>("GET", "/taxonomy")).untaggedCount, 7);

  const duplicateFixture = read("duplicates_test");
  const duplicateBatch = await start("duplicates.xlsx", "d", duplicateFixture);
  const reports = await api<Report[]>("POST", `/imports/${duplicateBatch.batch.id}/rows`, 200, duplicateFixture);
  assert.equal(reports.length, 13);
  assert.deepEqual(
    reports.map(({ sheet, slNo, status }) => ({ sheet, slNo, status })),
    (["mcq", "descriptive"] as const).flatMap((sheet) => duplicateFixture[sheet]
      .map(({ slNo, expected }) => ({ sheet, slNo, status: expected }))),
  );
});

test("local sample import loads Kannada MCQs and descriptive answers only once", async (t) => {
  const { db, system } = await fixture(t);
  const context = { ...system, actor: { ...system.actor, userId: "teacher", role: "setter" } };
  const name = "sample_bank_kn.json";
  const raw = readFileSync(new URL(`../../../tests/fixtures/${name}`, import.meta.url), "utf8");
  await assert.rejects(importSampleBank({ ...context, env: { ...context.env, APP_ENV: "production" } }, name, raw), /local testing only/);
  const first = await importSampleBank(context, name, raw);
  assert.equal(first.insertedRows, 126);
  assert.equal(first.invalidRows, 0);
  assert.deepEqual(await db.query("SELECT COUNT(*) AS n FROM questions WHERE language = 'kn' AND type = 'descriptive' AND length(model_answer) > 0"), [{ n: 6 }]);
  const repeated = await importSampleBank(context, name, raw);
  assert.equal(repeated.insertedRows, 0);
  assert.equal(repeated.duplicateRows, 126);
});
