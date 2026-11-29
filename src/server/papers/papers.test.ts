import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../app.ts";
import { generateKey, issueToken, unixSeconds } from "../identity/crypto.ts";
import type { QuestionView } from "../question-bank/index.ts";
import { openSQLite } from "../sqlite.ts";
import { borrowOrder, distribute, PaperRandom, select } from "./generator.ts";
import type { PaperItem, PaperView } from "./index.ts";
import { ensureDefaultTemplate, type templateFromRow } from "./templates.ts";

type Template = ReturnType<typeof templateFromRow>;
type Paper = PaperView & { items: PaperItem[] };
type Render = {
  template: { logos: { position: string }[] };
  paper: { title: string };
  sections: { items: { number: number; options?: { correct?: boolean }[]; answer?: { notes?: string } }[] }[];
};

test("generation borrows in difficulty order and prefers less-used questions", () => {
  assert.deepEqual(distribute(7, [10, 20, 40, 20, 10]), [1, 1, 3, 1, 1]);
  assert.deepEqual(borrowOrder(3), [4, 2, 5, 1]);
  const candidates = [
    [{ id: "easy", usage: 0 }],
    [{ id: "near", usage: 0 }],
    [{ id: "used", usage: 3 }, { id: "new", usage: 0 }],
    [],
    [{ id: "hard", usage: 0 }],
  ];
  const pick = () => select("MCQs", 4, [0, 0, 2, 2, 0], [0, 0, 1, 0, 0], candidates, new PaperRandom(42));
  assert.deepEqual(pick(), {
    picked: ["new", "used", "hard"],
    notes: ["Only 0 level-4 MCQs available; 1 taken from level 5 and 1 taken from level 3"],
  });
  assert.deepEqual(select("MCQs", 7, [0, 0, 7, 0, 0], [0, 0, 1, 0, 0], candidates, new PaperRandom(42)), {
    shortfall: { type: "MCQs", requested: 6, available: 5, missing: 1, availablePerDifficulty: [1, 1, 2, 0, 1] },
  });
});

test("papers, templates and blueprints round-trip on the HTTP API and migrated SQLite", async (t) => {
  const sql = openSQLite(":memory:");
  t.after(() => sql.close());
  sql.migrate();
  const now = () => new Date("2026-11-28T15:00:00.000Z");
  const ts = now().toISOString();
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  const env = { APP_ENV: "test", JWT_PRIVATE_KEY_CURRENT: generateKey() };
  const app = createRuntime({
    db: sql.db, now, env, serving: false, mailTransport: async () => {},
    files: { async get(key) { return files.get(key); }, async put(key, body, contentType) { files.set(key, { body, contentType }); } },
  });
  const cookies = new Map<string, string>();
  const iat = unixSeconds(now());
  for (const [user, role] of [["admin", "admin"], ["alice", "setter"], ["bob", "setter"], ["learner", "student"]]) {
    if (!user || !role) throw new Error("Missing test user");
    await sql.db.exec(`INSERT INTO users(id,email,full_name,password_hash,password_scheme,role,status,created_at,updated_at)
      VALUES (?,?,?,'unused','plain',?,'active',?,?)`, user, `${user}@example.test`, user, role, ts, ts);
    cookies.set(user, `qp_at=${issueToken(app.env, { sub: user, role, tv: 0, iat, exp: iat + 3600, jti: user })}`);
  }
  await ensureDefaultTemplate(app.system, "admin");
  await app.startup();
  const send = async <T = unknown>(method: string, path: string, input?: unknown, user = "alice", status = 200) => {
    const headers = new Headers({ "X-Requested-With": "qp-web" });
    const cookie = cookies.get(user);
    if (cookie) headers.set("Cookie", cookie);
    if (input !== undefined) headers.set("Content-Type", "application/json");
    const response = await app.fetch(new Request(`http://localhost:5173/api/v1${path}`, {
      method, headers, body: input === undefined ? undefined : JSON.stringify(input),
    }), { after: () => {} });
    assert.equal(response.status, status, `${method} ${path}: ${response.status === status ? "" : await response.clone().text()}`);
    const value = response.headers.get("Content-Type")?.includes("json") ? await response.json() : null;
    return { response, value: value as T };
  };
  const initial = (await send<Template[]>("GET", "/templates")).value;
  assert.equal(initial[0].isDefault, true);
  await send("PATCH", `/templates/${initial[0].id}`, { name: "Not allowed" }, "alice", 403);
  const settings = { institution: "QA School", logoScale: 75, logoLeftPosition: "centre", answerLines: 9, showNotesInKey: true };
  const template = (await send<Template>("POST", "/templates", { name: "Personal", settings })).value;
  const tpl = `/templates/${template.id}`;
  await send("PUT", "/templates/personal-default", { templateId: template.id }, "alice", 204);
  const defaults = async (user: string) => (await send<Template[]>("GET", "/templates", undefined, user)).value
    .filter((entry) => entry.isPersonalDefault).map((entry) => entry.id);
  assert.deepEqual(await defaults("alice"), [template.id]);
  assert.deepEqual(await defaults("bob"), []);
  await send("PATCH", tpl, { name: "Renamed", version: template.version, settings });
  await send("PATCH", tpl, { version: template.version, settings }, "alice", 409);
  await send("POST", `${tpl}/logo`, { slot: "left", dataBase64: "data:image/png;base64,iVBORw0KGgo=" });
  await send("GET", `${tpl}/logo/left`, undefined, "learner", 401);
  const { response: logo } = await send("GET", `${tpl}/logo/left`, undefined, "bob");
  assert.equal(logo.headers.get("Content-Type"), "image/png");
  assert.equal(logo.headers.get("Cache-Control"), "private, max-age=300");
  assert.equal((await logo.arrayBuffer()).byteLength, 8);

  const blueprint = (await send<{ id: string }>("POST", "/blueprints", { name: "Custom", config: { sets: 2 } })).value;
  assert.deepEqual((await send<{ config: unknown }[]>("GET", "/blueprints", undefined, "bob")).value[0].config, { sets: 2 });
  await send("DELETE", `/blueprints/${blueprint.id}`, undefined, "bob", 403);
  await send("DELETE", `/blueprints/${blueprint.id}`, undefined, "alice", 204);

  const bank = [];
  for (const difficulty of [1, 2, 3, 4, 5]) {
    bank.push((await send<QuestionView>("POST", "/questions", {
      type: "mcq_single", stem: `Which option is correct at difficulty ${difficulty}?`, language: "en", difficulty,
      options: [{ text: "Yes", correct: true }, { text: "No", correct: false }], marks: 2, negativeMark: .25, tags: ["Sample"],
    })).value);
  }
  await send("POST", "/questions", {
    type: "descriptive", stem: "Explain the water cycle.", language: "en", difficulty: 3,
    modelAnswer: "Evaporation, condensation and precipitation.", notes: "Teacher notes", marks: 4,
  });
  const gen = {
    selectionMode: "mixed", pinnedQuestionIds: [bank[0].id], mcqCount: 3, descriptiveCount: 1, difficultyMode: "custom",
    custom: { mcq: { 1: 1, 3: 2 }, descriptive: { 3: 1 } }, filters: { languages: ["en"] }, seed: 42, sets: 3,
    shuffleOptions: true, negativeMarkOverride: .35, details: { title: "Weather exam" },
  };
  let paper = (await send<Paper>("POST", "/papers/generate", gen)).value;
  const repeated = (await send<Paper>("POST", "/papers", gen)).value;
  const picked = (value: Paper) => value.items.map((item) => item.questionId);
  assert.deepEqual(picked(paper), picked(repeated));
  assert.deepEqual(paper.sets, ["A", "B", "C"]);
  assert.equal(paper.templateId, template.id);
  assert.equal(paper.items.at(-1)?.answerLines, 9);
  assert.equal(paper.items[0].negativeMark, .35);
  assert.match(paper.generationNotes[0], /taken from level 4/);
  const insufficient = (await send<{ error: { code: string } }>("POST", "/papers",
    { ...gen, mcqCount: 50, difficultyMode: "level" }, "alice", 422)).value;
  assert.equal(insufficient.error.code, "insufficient_questions");
  const path = `/papers/${paper.id}`;
  await send("GET", path, undefined, "bob", 404);
  await send("PUT", `/staff-shares/papers/${paper.id}`, {
    grants: [{ targetType: "teacher", targetId: "bob", permission: "view" }],
  }, "alice", 204);
  const library = (await send<{ items: PaperView[]; total: number }>("GET",
    "/papers?language=en&from=2026-11-28&to=2026-11-28", undefined, "bob")).value;
  assert.equal(library.total, 1);
  assert.equal(library.items[0].id, paper.id);
  await send("PATCH", path, { details: { title: "Denied" } }, "bob", 403);
  paper = (await send<Paper>("PATCH", path, { details: { title: "Revised header" } })).value;
  assert.equal(paper.title, "Revised header");
  const a = (await send<Render>("GET", `${path}/render-model?set=b&kind=question_paper`, undefined, "bob")).value;
  const b = (await send<Render>("GET", `${path}/render-model?set=B&kind=answer_key`)).value;
  assert.equal(a.template.logos[0].position, "centre");
  assert.equal(a.paper.title, "Revised header");
  assert.ok(a.sections[0].items[0].options);
  assert.equal(a.sections[0].items[0].options[0].correct, undefined);
  assert.equal(a.sections[0].items[0].answer, undefined);
  assert.equal(a.sections[1].items[0].answer, undefined);
  assert.deepEqual(a.sections[0].items.map((item) => item.number), b.sections[0].items.map((item) => item.number));
  assert.equal(b.sections[1].items[0].answer?.notes, "Teacher notes");
  await send("POST", `${path}/exports`, { setCode: "B", kind: "answer_key", format: "docx" }, "bob", 204);
  assert.equal((await send<Paper>("GET", path)).value.exportCount, 1);

  const questionId = paper.items[0].questionId;
  const first = `${path}/items/${paper.items[0].id}`;
  paper = (await send<Paper>("PATCH", first, { stem: "Which updated option is correct?", marks: 3, alsoUpdateBank: true })).value;
  const bankQuestion = (await send<QuestionView>("GET", `/questions/${questionId}`)).value;
  assert.equal(bankQuestion.version, paper.items[0].questionVersionNo);
  assert.equal(bankQuestion.tags[0].name, "Sample");
  const replacement = bank.find((q) => !picked(paper).includes(q.id));
  assert.ok(replacement);
  paper = (await send<Paper>("POST", `${first}/replace`, { mode: "pick", questionId: replacement.id })).value;
  assert.equal(paper.items[0].questionId, replacement.id);
  assert.equal(paper.items[0].marks, 3);
  const mcqs = paper.items.filter((item) => item.section === "mcq");
  const order = mcqs.map((item) => item.id).reverse();
  paper = (await send<Paper>("PUT", `${path}/order`, { section: "mcq", itemIds: order })).value;
  assert.equal(paper.items[0].id, order[0]);
  paper = (await send<Paper>("DELETE", `${path}/items/${order[0]}`)).value;
  assert.equal(paper.mcqCount, 2);
  paper = (await send<Paper>("POST", `${path}/items`, { questionIds: [questionId] })).value;
  assert.equal(paper.mcqCount, 3);
  await send("POST", `${path}/keep`);
  paper = (await send<Paper>("POST", `${path}/finalise`)).value;
  assert.equal(paper.status, "finalised");
  assert.equal((await sql.db.one("SELECT usage_count FROM questions WHERE id = ?", questionId))?.usage_count, 1);
  await send("PATCH", path, { details: { title: "Locked" } }, "alice", 409);
  const revision = (await send<Paper>("POST", `${path}/revise`)).value;
  assert.equal(revision.publicId, `${paper.publicId}-R2`);
  assert.equal(revision.parentPaperId, paper.id);
  const copy = (await send<Paper>("POST", `${path}/duplicate`, undefined, "bob")).value;
  assert.equal(copy.title, `${paper.title} (copy)`);
  await send("DELETE", `/papers/${copy.id}`, undefined, "bob", 204);
  await send("POST", `${tpl}/logo`, { slot: "left", remove: true });
  await send("GET", `${tpl}/logo/left`, undefined, "alice", 404);
  await send("PUT", "/templates/personal-default", {}, "alice", 204);
  await send("DELETE", tpl, undefined, "alice", 204);
});
