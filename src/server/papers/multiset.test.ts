import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedCommon, maxCombinationSets } from "../../shared/paper-combinations.ts";
import { createRuntime } from "../app.ts";
import { generateKey, issueToken, unixSeconds } from "../identity/crypto.ts";
import type { QuestionView } from "../question-bank/index.ts";
import { openSQLite } from "../sqlite.ts";
import type { PaperItem, PaperView } from "./index.ts";

type Paper = PaperView & { items: PaperItem[] };
type Render = {
  setInfo?: string[];
  paper: { totalMarks: number };
  template: { display: Record<string, boolean> };
  sections: { key: string; items: { text: string; answer?: unknown }[] }[];
};
type Failure = { error: { details: { field: string; message: string }[] } };

test("multiple-set papers give each set its own questions within the similarity limit", async (t) => {
  const sql = openSQLite(":memory:");
  t.after(() => sql.close());
  sql.migrate();
  const now = () => new Date("2026-12-30T10:00:00.000Z");
  const ts = now().toISOString();
  const env = { APP_ENV: "test", JWT_PRIVATE_KEY_CURRENT: generateKey() };
  const app = createRuntime({
    db: sql.db, now, env, serving: false, mailTransport: async () => {},
    files: { async get() { return undefined; }, async put() {} },
  });
  const iat = unixSeconds(now());
  await sql.db.exec(`INSERT INTO users(id,email,full_name,password,role,status,created_at,updated_at)
    VALUES ('alice','alice@example.test','alice','unused','setter','active',?,?)`, ts, ts);
  const cookie = `qp_at=${issueToken(app.env, { sub: "alice", role: "setter", tv: 0, iat, exp: iat + 3600, jti: "alice" })}`;
  await sql.db.exec(`INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at)
    VALUES ('default', 'Default', 1, '{"institution":"School"}', ?, 'alice', ?)`, ts, ts);
  await app.startup();
  const send = async <T = unknown>(method: string, path: string, input?: unknown, status = 200) => {
    const headers = new Headers({ "X-Requested-With": "qp-web", Cookie: cookie });
    if (input !== undefined) headers.set("Content-Type", "application/json");
    const response = await app.fetch(new Request(`http://localhost:5173/api/v1${path}`, {
      method, headers, body: input === undefined ? undefined : JSON.stringify(input),
    }), { after: () => {} });
    assert.equal(response.status, status, `${method} ${path}: ${response.status === status ? "" : await response.clone().text()}`);
    return (response.headers.get("Content-Type")?.includes("json") ? await response.json() : null) as T;
  };

  const mcqs: QuestionView[] = [];
  for (let i = 1; i <= 12; i++) {
    mcqs.push(await send<QuestionView>("POST", "/questions", {
      type: "mcq_single", stem: `Multiple-set question ${i}: which planet is number ${i}?`, language: "en", difficulty: (i % 5) + 1,
      options: [{ text: `Answer ${i}`, correct: true }, { text: `Other ${i}`, correct: false }], marks: 2,
    }));
  }
  const descriptive: QuestionView[] = [];
  for (let i = 1; i <= 4; i++) {
    descriptive.push(await send<QuestionView>("POST", "/questions", {
      type: "descriptive", stem: `Explain topic number ${i} in detail.`, language: "en", difficulty: 3, modelAnswer: `Answer ${i}`, marks: 5,
    }));
  }
  const pool = [...mcqs, ...descriptive].map((q) => q.id);
  const multiSet = { mcqPerSet: 4, descriptivePerSet: 1, maxSimilarity: 40, printSetSerial: true, printSimilarity: true };
  const plan = { mcqPool: 12, descriptivePool: 4, mcqPerSet: 4, descriptivePerSet: 1, maxSimilarity: 40 };
  const most = maxCombinationSets(plan);
  assert.ok(most >= 8, `the test pool allows ${most} sets`);
  const base = { selectionMode: "manual", pinnedQuestionIds: pool, seed: 7, details: { title: "Multi", showSetNumber: true } };

  // Generation: each set prints 5 of the 16 questions and shares at most 2 with any other set.
  const paper = await send<Paper>("POST", "/papers", { ...base, sets: 8, multiSet });
  assert.deepEqual(paper.sets, ["A", "B", "C", "D", "E", "F", "G", "H"]);
  assert.equal(paper.items.length, 16, "the paper keeps the whole pool");
  const render = (id: string, set: string, kind = "question_paper") => send<Render>("GET", `/papers/${id}/render-model?set=${set}&kind=${kind}`);
  const models = await Promise.all(paper.sets.map((set) => render(paper.id, set)));
  const stemsOf = (model: Render) => model.sections.flatMap((section) => section.items.map((item) => item.text));
  const limit = allowedCommon(5, 40);
  models.forEach((model, i) => {
    assert.deepEqual(model.sections.map((s) => s.items.length), [4, 1], `set ${paper.sets[i]} has 4 MCQs and 1 descriptive`);
    assert.equal(model.paper.totalMarks, 13, "the set's own marks, not the pool's");
    assert.deepEqual(model.setInfo, [`Set no. ${i + 1} of 8`, "Max. similarity between sets: 40%"]);
    assert.equal(model.template.display.set, true);
    for (let j = i + 1; j < models.length; j++) {
      const shared = stemsOf(model).filter((stem) => stemsOf(models[j]!).includes(stem)).length;
      assert.ok(shared <= limit, `sets ${paper.sets[i]} and ${paper.sets[j]} share ${shared} questions`);
    }
  });
  assert.equal(new Set(models.map((m) => [...stemsOf(m)].sort().join("|"))).size, 8, "every set has a different combination");
  const key = await render(paper.id, "C", "answer_key");
  assert.deepEqual(stemsOf(key), stemsOf(models[2]!), "the answer key follows its set");
  assert.ok(key.sections.every((s) => s.items.every((item) => item.answer)));

  // Too many sets for the pool and limit: refused with the maximum, and the limit is never relaxed.
  const tooMany = await send<Failure>("POST", "/papers", { ...base, sets: most + 1, multiSet }, 422);
  assert.equal(tooMany.error.details[0]!.field, "sets");
  assert.match(tooMany.error.details[0]!.message, new RegExp(`At most ${most} sets can be generated`));
  assert.match(tooMany.error.details[0]!.message, /at most 40% similarity \(no more than 2 of 5 questions in common/);
  const tooBig = await send<Failure>("POST", "/papers", { ...base, sets: 2, multiSet: { ...multiSet, mcqPerSet: 13 } }, 422);
  assert.match(tooBig.error.details[0]!.message, /pool has only 12 MCQs/);
  await send<Failure>("POST", "/papers", { ...base, sets: 501, multiSet }, 422);

  // More than 100 sets is allowed only for multiple-set papers.
  const loose = { mcqPerSet: 3, descriptivePerSet: 0, maxSimilarity: 67, printSetSerial: false, printSimilarity: false };
  const large = await send<Paper>("POST", "/papers", { ...base, pinnedQuestionIds: mcqs.map((q) => q.id), sets: 150, multiSet: loose });
  assert.equal(large.sets.length, 150);
  assert.equal(large.sets.at(-1), "ET");
  const ordinary = await send<Failure>("POST", "/papers", { ...base, pinnedQuestionIds: mcqs.map((q) => q.id), sets: 150 }, 422);
  assert.equal(ordinary.error.details[0]!.field, "sets");
  assert.equal((await render(large.id, "B")).setInfo, undefined, "nothing extra printed unless asked");

  // Reshuffle draws new combinations and saves a version; editing the limit is checked like generation.
  const before = models.map((m) => stemsOf(m).join("|"));
  const reshuffled = await send<Paper>("PATCH", `/papers/${paper.id}`, { details: paper.details, templateId: paper.templateId, reshuffle: true });
  assert.equal(reshuffled.sets.length, 8);
  const after = await Promise.all(reshuffled.sets.map(async (set) => stemsOf(await render(paper.id, set)).join("|")));
  assert.notDeepEqual(after, before);
  const versions = await send<{ summary: string }[]>("GET", `/papers/${paper.id}/versions`);
  assert.ok(versions.some((v) => v.summary === "Reshuffled question combinations"));
  const strict = await send<Failure>("PATCH", `/papers/${paper.id}`, {
    details: paper.details, templateId: paper.templateId, multiSet: { ...multiSet, maxSimilarity: 0 },
  }, 422);
  assert.equal(strict.error.details[0]!.field, "sets");
  const regular = await send<Paper>("POST", "/papers", { ...base, pinnedQuestionIds: mcqs.slice(0, 3).map((q) => q.id), sets: 2 });
  await send<Failure>("PATCH", `/papers/${regular.id}`, { details: regular.details, templateId: regular.templateId, reshuffle: true }, 422);
  assert.equal((await render(regular.id, "A")).paper.totalMarks, 6, "ordinary papers keep their totals");

  // Online sessions show and score a set's own questions, not the whole pool.
  const room = await send<{ id: string; code: string }>("POST", "/rooms", { paperId: paper.id, shuffleQuestions: false, shuffleOptions: false });
  await send("POST", `/rooms/${room.id}/open`);
  const info = await send<{ questionCount: number; totalMarks: number }>("GET", `/join/${room.code}`);
  assert.deepEqual({ questions: info.questionCount, marks: info.totalMarks }, { questions: 5, marks: 13 });
  const joined = await send<{ attemptId: string }>("POST", `/join/${room.code}`, {});
  const attempt = await sql.db.one("SELECT max_score, layout_json FROM attempts WHERE id = ?", joined.attemptId);
  assert.equal(attempt?.max_score, 13);
  assert.equal((JSON.parse(String(attempt?.layout_json)) as { items: unknown[] }).items.length, 5);
});
