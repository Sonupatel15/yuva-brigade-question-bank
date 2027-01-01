import assert from "node:assert/strict";
import { test } from "node:test";
import {
  builtinInstructions, builtinLabels, fillLabel, labelKeys, normaliseLabelSettings, resolveCandidateField, resolveInstructionText, resolveLabels,
} from "../../shared/paper-labels.ts";
import { compareSetCodes, maxDistinctSets, maxPaperSets, nthPermutation, setCode, setCodes } from "../../shared/paper-sets.ts";
import { setOrders } from "./index.ts";

test("set codes continue past Z and sort naturally", () => {
  assert.deepEqual(setCodes(5), ["A", "B", "C", "D", "E"]);
  assert.equal(setCode(25), "Z");
  assert.equal(setCode(26), "AA");
  assert.equal(setCode(27), "AB");
  assert.equal(setCode(maxPaperSets - 1), "CV");
  assert.deepEqual(["B", "AA", "A", "Z"].sort(compareSetCodes), ["A", "B", "Z", "AA"]);
});

test("the set limit counts question orders only: mcq! x descriptive!", () => {
  assert.equal(maxDistinctSets(0, 0), 1);
  assert.equal(maxDistinctSets(1, 1), 1);
  assert.equal(maxDistinctSets(3, 0), 6);
  assert.equal(maxDistinctSets(3, 2), 12);
  assert.equal(maxDistinctSets(2, 3), 12);
  assert.equal(maxDistinctSets(20, 5), maxPaperSets, "capped at the platform limit");
  assert.equal(maxDistinctSets(4, 2, Number.MAX_SAFE_INTEGER), 48);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((k) => nthPermutation(3, k).join("")), ["012", "021", "102", "120", "201", "210"]);
});

test("every set gets its own question order while orders remain", () => {
  for (const [mcq, desc, sets] of [[3, 0, 6], [2, 2, 4], [3, 2, 12], [10, 3, 40]] as const) {
    const orders = setOrders(42, 1, sets, true, mcq, desc);
    assert.equal(orders.length, sets);
    assert.deepEqual(orders[0], { mcq: [...Array(mcq).keys()], descriptive: [...Array(desc).keys()] }, "set A keeps the paper order");
    const keys = orders.map((o) => `${o.mcq.join(",")}|${o.descriptive.join(",")}`);
    assert.equal(new Set(keys).size, sets, `${mcq} MCQ + ${desc} descriptive in ${sets} sets`);
    for (const o of orders) {
      assert.deepEqual([...o.mcq].sort((a, b) => a - b), [...Array(mcq).keys()]);
      assert.deepEqual([...o.descriptive].sort((a, b) => a - b), [...Array(desc).keys()]);
    }
  }
  assert.deepEqual(setOrders(7, 1, 3, true, 4, 1), setOrders(7, 1, 3, true, 4, 1), "the same seed gives the same sets");
  const unshuffled = setOrders(7, 1, 3, false, 4, 1);
  assert.ok(unshuffled.every((o) => o.mcq.join() === "0,1,2,3"), "no shuffling keeps one order");
  assert.equal(setOrders(7, 1, 4, true, 2, 1).length, 4, "more sets than orders still produces every set");
});

test("labels resolve per language, per label and from custom text", () => {
  for (const language of ["en", "kn", "hi"] as const) {
    assert.deepEqual(Object.keys(builtinLabels[language]).sort(), [...labelKeys].sort(), `${language} has every label`);
  }
  const kn = resolveLabels({ labelLanguage: "kn" });
  assert.equal(kn.generalInstructions, "ಸಾಮಾನ್ಯ ಸೂಚನೆಗಳು");
  const mixed = resolveLabels({ labelLanguage: "kn", labelLanguages: { class: "en" }, labels: { generalInstructions: " Read carefully " } });
  assert.equal(mixed.class, "Class");
  assert.equal(mixed.subject, "ವಿಷಯ");
  assert.equal(mixed.generalInstructions, "Read carefully");
  assert.equal(resolveLabels({ labelLanguage: "en" }, "hi").date, "दिनांक", "a paper can override the template language");
  assert.equal(fillLabel("Page {page} of {pages}", { page: 2, pages: 5 }), "Page 2 of 5");
  assert.deepEqual(normaliseLabelSettings({ labelLanguage: "xx", labels: { class: "  " }, labelLanguages: { class: "fr" } }),
    { labelLanguage: "en", labels: {}, labelLanguages: {} });
});

test("instructions and candidate fields resolve into regional languages while preserving custom or blank text", () => {
  assert.equal(resolveInstructionText(builtinInstructions.en.general, "general", "kn"), builtinInstructions.kn.general);
  assert.equal(resolveInstructionText(builtinInstructions.en.mcq, "mcq", "hi"), builtinInstructions.hi.mcq);
  assert.equal(resolveInstructionText(builtinInstructions.kn.descriptive, "descriptive", "en"), builtinInstructions.en.descriptive);
  assert.equal(resolveInstructionText("Custom instruction only", "mcq", "kn"), "Custom instruction only");
  assert.equal(resolveInstructionText("   ", "general", "kn"), "", "blank instruction stays blank so it is skipped");
  assert.equal(resolveCandidateField("Name", "kn"), "ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು");
  assert.deepEqual(["Name", "School Name", "Class", "Roll No", "Parent's Mobile No"].map((field) => resolveCandidateField(field, "kn")),
    ["ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು", "ಶಾಲೆಯ ಹೆಸರು", "ತರಗತಿ", "ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್)", "ಪೋಷಕರ ಮೊಬೈಲ್ ನಂಬರ್"]);
  assert.equal(resolveCandidateField("ರೋಲ್ ಸಂಖ್ಯೆ", "en"), "Roll No", "earlier Kannada wording is still recognised");
  assert.equal(resolveCandidateField("Roll No", "hi"), "रोल नंबर");
  assert.equal(resolveCandidateField("Hall Ticket", "kn"), "Hall Ticket");
});
