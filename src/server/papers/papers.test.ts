import assert from "node:assert/strict";
import { test } from "node:test";
import { footerArtworkReserve, yuvaArtwork, yuvaLetterhead } from "../../shared/paper-branding.ts";
import { createRuntime } from "../app.ts";
import { generateKey, issueToken, unixSeconds } from "../identity/crypto.ts";
import type { QuestionView } from "../question-bank/index.ts";
import { openSQLite } from "../sqlite.ts";
import { answerFooterReserve, answerLayoutFrom, descriptiveStartsOnNewPage, fillAnswerLines, optionColumns, pageSizeNames, pageSizeOf } from "../../shared/paper-layout.ts";
import { formatNumber, formatOptionLabel, normaliseDesign } from "../../shared/paper-design.ts";
import { borrowOrder, distribute, inclusionPercent, PaperRandom, select, selectWithInclusion } from "./generator.ts";
import type { PaperItem, PaperView } from "./index.ts";
import type { templateFromRow } from "./templates.ts";

type Template = ReturnType<typeof templateFromRow>;
type Paper = PaperView & { items: PaperItem[] };
type Render = {
  template: {
    logos: { url: string; position: string }[]; footerArtwork?: string; footer: string; watermarks?: unknown[]; pageSize: string;
    labels: Record<string, string>; display: Record<string, boolean>; questionBreak: string; showMarks: boolean;
  };
  paper: { title: string };
  sections: { title: string; items: {
    number: number; text: string; negativeMark?: number; answerLines?: number; answerSpace?: number; pageBreakBefore?: boolean;
    options?: { label: string; text: string; correct?: boolean }[];
    answer?: { labels?: string[]; notes?: string };
  }[] }[];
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

test("answer space fills the sheet and scales with page size and questions per sheet", () => {
  const lines = (pageSize: string, perPage: number, stemChars = 80) => fillAnswerLines({ pageSize, fontSize: 11, margin: 50, perPage, stemChars });
  for (const size of pageSizeNames) assert.ok(lines(size, 1) > lines(size, 2), size);
  assert.ok(lines("A3", 1) > lines("A4", 1) && lines("A4", 1) > lines("A5", 1));
  assert.ok(lines("Legal", 1) > lines("Letter", 1));
  assert.ok(lines("A4", 1) >= 25 && lines("A4", 1) <= 40, `A4 gives ${lines("A4", 1)} lines`);
  assert.ok(lines("A4", 1, 2000) < lines("A4", 1, 50), "long questions leave fewer lines");
  assert.equal(lines("A5", 4, 5000), 1, "never below one line");
  assert.deepEqual(answerLayoutFrom(undefined), { lines: true, perPage: 0, linesPerQuestion: 4, fillPage: false });
  assert.deepEqual(answerLayoutFrom({ answerLines: 0 }), { lines: false, perPage: 0, linesPerQuestion: 4, fillPage: false });
  assert.deepEqual(answerLayoutFrom({ answerLayout: { perPage: 9, lines: false } }), { lines: false, perPage: 1, linesPerQuestion: 4, fillPage: false });
  assert.equal(answerLayoutFrom({ answerLayout: { perPage: 1, lines: true, fillPage: true } }).fillPage, true);
  assert.equal(answerLayoutFrom({ answerLayout: { perPage: 1, lines: true, newPage: false } }).newPage, false);
  assert.equal(descriptiveStartsOnNewPage({ perPage: 2 }), true, "per-sheet layouts start a new page by default");
  assert.equal(descriptiveStartsOnNewPage({ perPage: 0 }), false, "lines per question follow the MCQs by default");
  assert.equal(descriptiveStartsOnNewPage({ perPage: 0, newPage: true }), true);
  const filled = fillAnswerLines({ pageSize: "A4", fontSize: 11, margin: 50, perPage: 1, stemChars: 80, footerReserve: answerFooterReserve(true, true), fill: 0.95 });
  const aboveArtwork = fillAnswerLines({ pageSize: "A4", fontSize: 11, margin: 50, perPage: 1, stemChars: 80, footerReserve: answerFooterReserve(true, false) });
  assert.ok(filled > aboveArtwork, "filling to the page end over the footer artwork gives more lines");
  // The reserve clears the artwork as the PDF draws it: content width wide, footerInset above the page edge.
  const a4 = pageSizeOf("A4");
  const reserve = footerArtworkReserve(a4.width, 50);
  assert.ok(a4.height - 50 - reserve <= a4.height - (a4.width - 100) * yuvaLetterhead.footerAspect - yuvaLetterhead.footerInset);
  assert.ok(footerArtworkReserve(pageSizeOf("A3").width, 50) > reserve, "larger sheets have taller artwork");
  assert.equal(answerFooterReserve(true, false, reserve), reserve);
  assert.equal(answerFooterReserve(false, false, reserve), 24);
  assert.equal(answerFooterReserve(true, true, reserve), 24);
});

test("compact option layout puts short options side by side and keeps long ones one per line", () => {
  const page = { pageSize: "A4", fontSize: 11, margin: 50 };
  const opts = (...texts: string[]) => texts.map((text, i) => ({ label: String.fromCharCode(65 + i), text }));
  assert.equal(optionColumns("compact", opts("1904", "1903", "1905", "1906"), page), 4);
  assert.equal(optionColumns("compact", opts("ಧಾಬೋಲ್, ರಾಜಾಪುರ, ಚೌಲ", "ಭಟ್ಕಳ, ಹೊನ್ನಾವರ, ಮಂಗಳೂರು", "ಸೂರತ್, ದಮನ್, ಗೋವಾ", "ಕಲ್ಲಿಕೋಟೆ, ಕೊಚ್ಚಿನ್"), page), 2);
  const long = "A very long option that explains a historical event in a full sentence with many words in it";
  assert.equal(optionColumns("compact", opts(long, "Short", "Short", "Short"), page), 1);
  assert.equal(optionColumns("compact", opts("Yes", "No", "Maybe"), page), 3);
  assert.equal(optionColumns("compact", opts("line one\nline two", "B"), page), 1);
  assert.equal(optionColumns("vertical", opts("1", "2", "3", "4"), page), 1);
  assert.equal(optionColumns("grid", opts(long, long), page), 2);
});

test("design options normalise unknown values and format labels", () => {
  assert.deepEqual(normaliseDesign({ fontFamily: "comic", accentColor: "red", numbering: "q", examinerBox: true }),
    { ...normaliseDesign(undefined), numbering: "q", examinerBox: true });
  assert.deepEqual([0, 1, 2].map((i) => formatOptionLabel(i, "roman")), ["i", "ii", "iii"]);
  assert.deepEqual([formatNumber(3, "dot"), formatNumber(3, "q"), formatNumber(3, "paren")], ["3.", "Q3.", "(3)"]);
});

test("must-include questions fill their quota first without breaking difficulty targets", () => {
  const level = (prefix: string, ranks: number[]) => ranks.map((rank, i) => ({ id: `${prefix}${i}`, usage: 0, rank }));
  const candidates = [[], [], level("m", [0, 0, 1, 2, 2, 2, 2, 2]), [], []];
  const targets = [0, 0, 4, 0, 0];
  const none = [0, 0, 0, 0, 0];
  const plain = select("MCQs", 4, targets, none, candidates, new PaperRandom(7));
  assert.deepEqual(selectWithInclusion("MCQs", 4, targets, none, candidates, new PaperRandom(7), { enabled: true, percent: 0 }), plain);
  const half = selectWithInclusion("MCQs", 4, targets, none, candidates, new PaperRandom(7), { enabled: true, percent: 50 });
  assert.ok("picked" in half);
  assert.deepEqual(half.picked.slice(0, 2).sort(), ["m0", "m1"]);
  assert.equal(half.picked.length, 4);
  assert.deepEqual(half.notes, []);
  const most = selectWithInclusion("MCQs", 4, targets, none, candidates, new PaperRandom(7), { enabled: true, percent: 100 });
  assert.ok("picked" in most);
  assert.deepEqual(most.picked.slice(0, 3).sort(), ["m0", "m1", "m2"]);
  assert.match(most.notes[0] ?? "", /4 wanted, 2 must-include available, 1 taken from preferred, 1 filled from other questions/);
  assert.ok("shortfall" in selectWithInclusion("MCQs", 9, [0, 0, 9, 0, 0], none, candidates, new PaperRandom(7), { enabled: true, percent: 50 }));
});

test("must-include shares can be kept separate for MCQs and descriptive questions", () => {
  const shared = { enabled: true, percent: 30, separate: false, mcqPercent: 80, descriptivePercent: 10 };
  assert.deepEqual([inclusionPercent(shared, "mcq"), inclusionPercent(shared, "descriptive")], [30, 30]);
  const separate = { ...shared, separate: true };
  assert.deepEqual([inclusionPercent(separate, "mcq"), inclusionPercent(separate, "descriptive")], [80, 10]);
  assert.equal(inclusionPercent({ enabled: true, percent: 40, separate: true }, "descriptive"), 40, "a missing share falls back to the common one");
  assert.equal(inclusionPercent({ ...separate, enabled: false }, "mcq"), 0);
  assert.equal(inclusionPercent(undefined, "mcq"), 0);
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
    await sql.db.exec(`INSERT INTO users(id,email,full_name,password,role,status,created_at,updated_at)
      VALUES (?,?,?,'unused',?,'active',?,?)`, user, `${user}@example.test`, user, role, ts, ts);
    cookies.set(user, `qp_at=${issueToken(app.env, { sub: user, role, tv: 0, iat, exp: iat + 3600, jti: user })}`);
  }
  await sql.db.exec(`INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at)
    VALUES ('existing-default', 'Default', 1, '{"institution":"Existing School"}', ?, 'admin', ?)`, ts, ts);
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
  assert.deepEqual(initial.map(({ name, isDefault }) => [name, isDefault]), [["Default", true], ["Yuva Brigade", false]]);
  assert.equal(initial[0].settings.institution, "Existing School");
  assert.deepEqual(initial[1].logoUrls, { left: yuvaArtwork.left, right: yuvaArtwork.right });
  assert.deepEqual(initial[1].settings.candidateFields, ["Name", "School Name", "Class", "Roll No", "Parent's Mobile No"]);
  const yuva = `/templates/${initial[1].id}`;
  await send("POST", `${yuva}/logo`, { slot: "left", remove: true }, "alice", 403);
  const bundled = await send("GET", `${yuva}/logo/left`, undefined, "alice", 302);
  assert.equal(bundled.response.headers.get("Location"), yuvaArtwork.left);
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
  const must = (await send<QuestionView>("PATCH", `/questions/${bank[2].id}`, { partial: true, inclusion: "Must include" })).value;
  assert.equal(must.inclusion, "must_include");
  assert.equal((await send<QuestionView>("PATCH", `/questions/${bank[2].id}`, { partial: true, stem: "Which option is right at difficulty 3?" })).value.inclusion,
    "must_include", "a partial edit keeps the inclusion");
  await send("PATCH", `/questions/${bank[1].id}`, { partial: true, inclusion: "sometimes" }, "alice", 422);
  const inclusionCounts = (await send<{ inclusion: { mcq: Record<string, number> } }>("POST", "/questions/availability", { filters: {} })).value.inclusion.mcq;
  assert.deepEqual(inclusionCounts, { must_include: 1, preferred: 0, optional: 4 });
  await send("POST", "/questions", {
    type: "descriptive", stem: "Explain the water cycle.", language: "en", difficulty: 3,
    modelAnswer: "Evaporation, condensation and precipitation.", notes: "Teacher notes", marks: 4,
  });
  const gen = {
    selectionMode: "mixed", pinnedQuestionIds: [bank[0].id], mcqCount: 3, descriptiveCount: 1, difficultyMode: "custom",
    custom: { mcq: { 1: 1, 3: 2 }, descriptive: { 3: 1 } }, filters: { languages: ["en"] }, seed: 42, sets: 3,
    shuffleOptions: true, negativeMarkOverride: .35, details: { title: "Weather exam" },
  };
  const branded = (await send<Paper>("POST", "/papers", {
    ...gen, templateId: initial[1].id, answerLines: 5, details: { ...gen.details, footerText: "  Yuva Brigade exam  " },
  })).value;
  const renderBranded = async () => (await send<Render>("GET", `/papers/${branded.id}/render-model?set=A&kind=question_paper`)).value.template;
  const { logos: originalLogos, footerArtwork } = await renderBranded();
  assert.deepEqual(originalLogos, [{ url: yuvaArtwork.left, position: "left" }, { url: yuvaArtwork.right, position: "right" }]);
  assert.equal(footerArtwork, yuvaArtwork.footer);
  assert.equal((await renderBranded()).footer, "Yuva Brigade exam");
  await send("POST", `${yuva}/logo`, { slot: "footer", dataBase64: "iVBORw0KGgo=" }, "alice", 403);
  const withFooter = (await send<Template>("POST", `${yuva}/logo`, { slot: "footer", dataBase64: "iVBORw0KGgo=" }, "admin")).value;
  assert.ok(withFooter.footerArtworkUrl);
  const hidden = (await send<Template>("PATCH", yuva, {
    name: withFooter.name, settings: { ...withFooter.settings, display: { mcqInstructions: false, time: false, set: false } },
    version: withFooter.version,
  }, "admin")).value;
  assert.match(hidden.footerArtworkUrl ?? "", /\/logo\/footer\?v=/);
  await send("GET", `${yuva}/logo/footer`);
  assert.equal((await renderBranded()).footerArtwork, hidden.footerArtworkUrl);
  await send("POST", `${yuva}/logo`, { slot: "footer", remove: true }, "admin");
  assert.equal((await renderBranded()).footerArtwork, yuvaArtwork.footer);
  const flagAtCentre = (await send<Template>("PATCH", yuva, {
    name: hidden.name,
    settings: { ...hidden.settings, artwork: { left: { enabled: false }, footer: { position: "watermark", x: 65, y: 40, size: 30, opacity: 20 } } },
  }, "admin")).value;
  assert.deepEqual((await renderBranded()).logos, [{ url: yuvaArtwork.right, position: "right" }]);
  assert.equal((await renderBranded()).footerArtwork, undefined);
  assert.deepEqual((await renderBranded()).watermarks, [{
    slot: "footer", url: yuvaArtwork.footer, x: 65, y: 40, size: 30, opacity: 20,
  }]);
  await send("PATCH", yuva, { settings: { ...flagAtCentre.settings, artwork: { footer: { position: "watermark", x: 90 } } } }, "admin", 422);
  await send("PATCH", yuva, { name: hidden.name, settings: hidden.settings }, "admin");
  const untitled = (await send<Paper>("POST", "/papers", { ...gen, details: { title: " " } })).value;
  assert.equal(untitled.title, untitled.publicId);
  assert.equal((await send<Render>("GET", `/papers/${untitled.id}/render-model?set=A&kind=question_paper`)).value.paper.title, "");
  const untitledCopy = (await send<Paper>("POST", `/papers/${untitled.id}/duplicate`)).value;
  assert.equal(untitledCopy.title, untitledCopy.publicId);
  assert.equal(untitledCopy.details.title, "");
  assert.equal(branded.items.find((item) => item.section === "descriptive")?.answerLines, 5);
  const brandedPath = `/papers/${branded.id}`;
  const secondDescriptive = (await send<QuestionView>("POST", "/questions", {
    type: "descriptive", stem: "Explain how clouds form.", language: "en", difficulty: 4, modelAnswer: "Water vapour condenses.", marks: 4,
  })).value;
  const withAdded = (await send<Paper>("POST", `${brandedPath}/items`, { questionIds: [secondDescriptive.id] })).value;
  assert.deepEqual(withAdded.items.filter((item) => item.section === "descriptive").map((item) => item.answerLines), [5, 5]);
  const renderLines = async (set: string, kind: string) => (await send<Render>("GET", `${brandedPath}/render-model?set=${set}&kind=${kind}`))
    .value.sections.at(-1)?.items.map((item) => item.answerLines);
  assert.deepEqual(await renderLines("B", "question_paper"), [5, 5]);
  assert.deepEqual(await renderLines("B", "answer_key"), [undefined, undefined]);
  for (const bad of [31, -1, 1.5]) await send("PATCH", brandedPath, { details: branded.details, answerLines: bad }, "alice", 422);
  const descriptive = withAdded.items.find((item) => item.section === "descriptive");
  assert.ok(descriptive);
  await send("PATCH", `${brandedPath}/items/${descriptive.id}`, { answerLines: 3 }, "alice", 422);
  const withoutLines = (await send<Paper>("PATCH", brandedPath, { details: branded.details, answerLines: 0 })).value;
  assert.ok(withoutLines.items.every((item) => item.answerLines === 0));
  assert.deepEqual(await renderLines("A", "question_paper"), [undefined, undefined]);
  const renderSection = async () => (await send<Render>("GET", `${brandedPath}/render-model?set=A&kind=question_paper`)).value;
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: true, perPage: 1, linesPerQuestion: 4 }, pageSize: "A5" });
  let rendered = await renderSection();
  assert.equal(rendered.template.pageSize, "A5");
  const onePerSheet = rendered.sections.at(-1)!.items;
  assert.deepEqual(onePerSheet.map((item) => item.pageBreakBefore), [true, true]);
  assert.ok(onePerSheet.every((item) => (item.answerLines ?? 0) > 5), "lines fill the sheet");
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: false, perPage: 2, linesPerQuestion: 4 }, pageSize: "" });
  rendered = await renderSection();
  assert.equal(rendered.template.pageSize, "A4");
  const twoPerSheet = rendered.sections.at(-1)!.items;
  assert.deepEqual(twoPerSheet.map((item) => item.pageBreakBefore), [true, undefined]);
  assert.ok(twoPerSheet.every((item) => item.answerLines === undefined && (item.answerSpace ?? 0) > 0), "blank space without lines");
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: true, perPage: 0, linesPerQuestion: 6 } });
  assert.deepEqual(await renderLines("A", "question_paper"), [6, 6]);
  assert.deepEqual((await renderSection()).sections.at(-1)!.items.map((item) => item.pageBreakBefore), [undefined, undefined], "lines per question follow the MCQs");
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: false, perPage: 0, linesPerQuestion: 6, newPage: true } });
  rendered = await renderSection();
  assert.deepEqual(rendered.sections.at(-1)!.items.map((item) => [item.pageBreakBefore, item.answerSpace, item.answerLines]),
    [[true, 6, undefined], [undefined, 6, undefined]], "blank space of the chosen height, descriptive section on a new page");
  // Per sheet, but the first question follows the MCQs with the chosen line count; the next starts a new sheet.
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: true, perPage: 1, linesPerQuestion: 5, newPage: false } });
  const afterMcq = (await renderSection()).sections.at(-1)!.items;
  assert.deepEqual(afterMcq.map((item) => item.pageBreakBefore), [undefined, true]);
  assert.equal(afterMcq[0]!.answerLines, 5);
  assert.ok((afterMcq[1]!.answerLines ?? 0) > 5, "later sheets are filled");
  // Marks after each question can be switched off for the question paper only.
  await send("PATCH", brandedPath, { details: { ...branded.details, showMarks: false } });
  assert.equal((await renderSection()).template.showMarks, false);
  assert.equal((await send<Render>("GET", `${brandedPath}/render-model?set=A&kind=answer_key`)).value.template.showMarks, true);
  await send("PATCH", brandedPath, { details: branded.details, answerLayout: { lines: true, perPage: 5, linesPerQuestion: 4 } }, "alice", 422);
  await send("PATCH", brandedPath, { details: branded.details, pageSize: "B5" }, "alice", 422);
  const uploaded = (await send<Template>("POST", `${yuva}/logo`, { slot: "left", dataBase64: "iVBORw0KGgo=" }, "admin")).value;
  await send("POST", `${yuva}/logo`, { slot: "right", remove: true }, "admin");
  await app.startup();
  const afterRestart = (await send<Template[]>("GET", "/templates")).value.filter(({ name }) => name === "Yuva Brigade");
  assert.equal(afterRestart.length, 1);
  assert.match(uploaded.logoUrls.left ?? "", /^\/api\/v1\/templates\//);
  assert.deepEqual(afterRestart[0].logoUrls, { left: `/api/v1${yuva}/logo/left?v=${afterRestart[0].version}`, right: null });
  assert.deepEqual((await renderBranded()).logos, [{ url: afterRestart[0].logoUrls.left, position: "left" }]);
  await send("GET", `${yuva}/logo/left`, undefined, "alice");
  let paper = (await send<Paper>("POST", "/papers/generate", gen)).value;
  const repeated = (await send<Paper>("POST", "/papers", gen)).value;
  const picked = (value: Paper) => value.items.map((item) => item.questionId);
  assert.deepEqual(picked(paper), picked(repeated));
  assert.deepEqual(paper.sets, ["A", "B", "C"]);
  assert.equal(paper.templateId, template.id);
  assert.equal(paper.items.at(-1)?.answerLines, 0);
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

  const manual = { selectionMode: "manual", pinnedQuestionIds: bank.slice(0, 3).map((q) => q.id), sets: 3, seed: 42, details: { title: "Marking rules" } };
  const models = async (id: string) => Promise.all(["A", "B", "C"].map(async (set) =>
    (await send<Render>("GET", `/papers/${id}/render-model?set=${set}&kind=answer_key`)).value.sections[0].items));
  const stems = (items: Render["sections"][number]["items"]) => items.map(({ text }) => text);
  for (const [shuffleQuestions, shuffleOptions] of [[false, true], [true, false], [false, false]]) {
    const generated = (await send<Paper>("POST", "/papers", { ...manual, shuffleQuestions, shuffleOptions })).value;
    const [setA, ...later] = await models(generated.id);
    assert.equal(later.some((set) => JSON.stringify(stems(set)) !== JSON.stringify(stems(setA))), shuffleQuestions);
    const byText = new Map(setA.map((item) => [item.text, item.options?.map(({ text }) => text)]));
    assert.equal(later.some((set) => set.some((item) => JSON.stringify(item.options?.map(({ text }) => text)) !== JSON.stringify(byText.get(item.text)))), shuffleOptions);
    for (const item of [setA, ...later].flat()) {
      assert.deepEqual(item.answer?.labels, item.options?.filter(({ text }) => text === "Yes").map(({ label }) => label));
    }
  }

  // More than five sets: codes continue past E, and every set gets its own question order up to 3! = 6.
  const many = (await send<Paper>("POST", "/papers", { ...manual, sets: 6, shuffleQuestions: true })).value;
  assert.deepEqual(many.sets, ["A", "B", "C", "D", "E", "F"]);
  const manyOrders = await Promise.all(many.sets.map(async (set) =>
    stems((await send<Render>("GET", `/papers/${many.id}/render-model?set=${set}&kind=question_paper`)).value.sections[0].items).join("|")));
  assert.equal(new Set(manyOrders).size, 6, "every set has a different question order");
  const tooMany = (await send<{ error: { details: { field: string; message: string }[] } }>("POST", "/papers", { ...manual, sets: 7 }, "alice", 422)).value;
  assert.equal(tooMany.error.details[0].field, "sets");
  assert.match(tooMany.error.details[0].message, /3 MCQs \(3! = 6 orders\)/);

  // MCQ option layout: a paper can override the template; the render model carries options per row.
  const compact = (await send<Paper>("POST", "/papers", { ...manual, details: { title: "Compact", optionLayout: "compact" } })).value;
  const compactModel = (await send<Render & { template: Render["template"] & { optionLayout: string } }>(
    "GET", `/papers/${compact.id}/render-model?set=A&kind=question_paper`)).value;
  assert.equal(compactModel.template.optionLayout, "compact");
  assert.ok(compactModel.sections[0].items.every((item) => typeof (item as { optionColumns?: number }).optionColumns === "number"));

  // Labels, instructions, and candidate fields in Kannada, set number on, and the default page-break rule.
  const kannada = (await send<Paper>("POST", "/papers", {
    ...manual, templateId: initial[0].id,
    details: { title: "Kannada labels", labelLanguage: "kn", showSetNumber: true },
  })).value;
  const kn = (await send<Render & { template: Render["template"] & { instructions: string; candidateFields: string[] }; sections: Array<Render["sections"][number] & { instructions: string }> }>(
    "GET", `/papers/${kannada.id}/render-model?set=A&kind=question_paper`)).value;
  assert.equal(kn.sections[0].title, "ವಿಭಾಗ ಎ - ಬಹು ಆಯ್ಕೆಯ ಪ್ರಶ್ನೆಗಳು");
  assert.equal(kn.template.labels.class, "ತರಗತಿ");
  assert.match(kn.template.instructions, /ಎಲ್ಲಾ ಪ್ರಶ್ನೆಗಳಿಗೆ ಉತ್ತರಿಸಿ/);
  assert.match(kn.sections[0].instructions, /ಸರಿಯಾದ ಆಯ್ಕೆಯನ್ನು ಆರಿಸಿ/);
  assert.deepEqual(kn.template.candidateFields, ["ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು", "ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್)"]);
  assert.equal(kn.template.display.set, true);
  assert.equal(kn.template.questionBreak, "keep");

  // Version history and full parameter editing before finalisation.
  type VersionSummary = { versionNo: number; summary: string; totalMarks: number; mcqCount: number; descriptiveCount: number; sets: string[] };
  const knPath = `/papers/${kannada.id}`;
  let versions = (await send<VersionSummary[]>("GET", `${knPath}/versions`)).value;
  assert.equal(versions.length, 1);
  assert.equal(versions[0].versionNo, 1);
  const editedParams = (await send<Paper>("PATCH", knPath, {
    details: { ...kannada.details, title: "Kannada v2", mcqInstructions: "Custom MCQ rule" },
    sets: 4, shuffleQuestions: true, shuffleOptions: true, negativeMarkMode: "absolute", negativeMarkOverride: 0.5,
  })).value;
  assert.equal(editedParams.version, 2);
  assert.deepEqual(editedParams.sets, ["A", "B", "C", "D"]);
  assert.ok(editedParams.items.every((item) => item.negativeMark === 0.5));
  const knV2 = (await send<Render & { sections: Array<Render["sections"][number] & { instructions: string }> }>(
    "GET", `${knPath}/render-model?set=A&kind=question_paper`)).value;
  assert.match(knV2.sections[0].instructions, /Custom MCQ rule/);
  const editedItem = (await send<Paper>("PATCH", `${knPath}/items/${editedParams.items[0].id}`, {
    stem: "Edited question text for v3?", marks: 4, negativeMark: 1, difficulty: 5,
  })).value;
  assert.equal(editedItem.version, 3);
  assert.equal(editedItem.items[0].negativeMark, 1);
  assert.equal(editedItem.items[0].difficulty, 5);
  // Previewing v1 shows original state without modifying v3.
  const previewV1 = (await send<Render>("GET", `${knPath}/versions/1/render-model?set=A&kind=question_paper`)).value;
  assert.equal(previewV1.paper.title, "Kannada labels");
  assert.notEqual(previewV1.sections[0].items[0].text, "Edited question text for v3?");
  // Restoring v1 creates v4 with v1's content and sets while preserving full history.
  const restored = (await send<Paper>("POST", `${knPath}/versions/1/restore`)).value;
  assert.equal(restored.version, 4);
  assert.equal(restored.title, "Kannada labels");
  assert.deepEqual(restored.sets, ["A", "B", "C"]);
  versions = (await send<VersionSummary[]>("GET", `${knPath}/versions`)).value;
  assert.deepEqual(versions.map((v) => v.versionNo), [4, 3, 2, 1]);
  // Finalising locks version restore as well as edits.
  await send("POST", `${knPath}/finalise`);
  await send("POST", `${knPath}/versions/2/restore`, undefined, "alice", 409);

  const english = (await send<Render>("GET", `/papers/${many.id}/render-model?set=A&kind=question_paper`)).value;
  assert.equal(english.sections[0].title, "Section A - Multiple Choice");
  assert.equal(english.template.display.set, false, "the set number is hidden unless switched on");

  const fixed = { ...manual, marksOverride: { mcq: 2, descriptive: 0 }, shuffleQuestions: false, shuffleOptions: false };
  const excessive = (await send<{ error: { details: { field: string; message: string }[] } }>("POST", "/papers",
    { ...fixed, negativeMarkOverride: 3 }, "alice", 422)).value;
  assert.equal(excessive.error.details[0].field, "negativeMarkOverride");
  assert.match(excessive.error.details[0].message, /exceeds its 2 available marks/);

  const off = (await send<Paper>("POST", "/papers", { ...fixed, negativeMarkOverride: 0 })).value;
  assert.ok(off.items.every((item) => item.negativeMark === 0));
  let percent = (await send<Paper>("POST", "/papers", { ...fixed, negativeMarkMode: "percentage", negativeMarkOverride: 25 })).value;
  assert.deepEqual(percent.items.map(({ marks, negativeMark }) => [marks, negativeMark]), [[2, .5], [2, .5], [2, .5]]);
  const percentPath = `/papers/${percent.id}`;
  percent = (await send<Paper>("PATCH", `${percentPath}/items/${percent.items[2].id}`, { marks: 800 })).value;
  assert.equal(percent.items[2].negativeMark, 200);
  percent = (await send<Paper>("POST", `${percentPath}/items`, { questionIds: [bank[3].id] })).value;
  assert.deepEqual(percent.items.map(({ negativeMark }) => negativeMark), [.5, .5, 200, .5]);
  const percentCopy = (await send<Paper>("POST", `${percentPath}/duplicate`)).value;
  assert.deepEqual(percentCopy.items.map(({ negativeMark }) => negativeMark), [.5, .5, 200, .5]);
  const [percentSetA, percentSetB] = await models(percentCopy.id);
  assert.deepEqual(stems(percentSetA), stems(percentSetB));
  assert.deepEqual(percentSetA.map(({ negativeMark }) => negativeMark), [.5, .5, 200, .5]);

  const session = (await send<{ id: string; code: string }>("POST", "/rooms", {
    paperId: percent.id, resultsVisibility: "immediate", shuffleQuestions: false, shuffleOptions: false,
  })).value;
  await send("POST", `/rooms/${session.id}/open`);
  assert.equal((await send<{ hasQuestionDeductions: boolean }>("GET", `/join/${session.code}`)).value.hasQuestionDeductions, true);
  const { attemptId } = (await send<{ attemptId: string }>("POST", `/join/${session.code}`, {}, "learner")).value;
  await send("PATCH", `/attempts/${attemptId}/answers`, {
    answers: { [percent.items[0].id]: { sel: [0] }, [percent.items[1].id]: { sel: [1] } },
  }, "learner");
  const graded = (await send<{ result: { totalScore: number; questions: { awarded: number }[] } }>("POST",
    `/attempts/${attemptId}/submit`, {}, "learner")).value.result;
  assert.equal(graded.totalScore, 1.5);
  assert.deepEqual(graded.questions.map(({ awarded }) => awarded), [2, -.5, 0, 0]);

  await send("POST", `${tpl}/logo`, { slot: "left", remove: true });
  await send("GET", `${tpl}/logo/left`, undefined, "alice", 404);
  await send("PUT", "/templates/personal-default", {}, "alice", 204);
  await send("DELETE", tpl, undefined, "alice", 204);
});
