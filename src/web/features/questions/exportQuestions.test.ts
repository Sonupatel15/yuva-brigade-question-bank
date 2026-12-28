import { describe, expect, it } from "vitest";
import type { Question } from "../../lib/types";
import { correctAnswerText, excelSheets, exportPresets } from "./exportQuestions";

const base: Question = {
  id: "q1", type: "mcq_multi", stem: "Pick the cities in France", language: "en",
  options: [{ text: "Paris", correct: true }, { text: "Berlin", correct: false }, { text: "Lyon", correct: true }],
  notes: "check spelling", explanation: "Both are French", marks: 2, negativeMark: 0.5, difficulty: 3,
  subjectId: "s1", subjectName: "Geography", topicId: "t1", topicName: "Cities", subjects: ["Geography"], topics: ["Geography > Cities"],
  tags: [{ id: "g1", name: "europe" }, { id: "g2", name: "easy" }], untagged: false, status: "active", scoringMode: "all_or_nothing",
  inclusion: "must_include", usageCount: 4, createdAt: "2026-01-02T00:00:00Z", createdBy: "u1", createdByName: "Asha",
  updatedAt: "2026-01-02T00:00:00Z", version: 1,
};
const descriptive: Question = { ...base, id: "q2", type: "descriptive", stem: "Explain erosion", options: undefined, modelAnswer: "Wearing away of soil", negativeMark: 0 };

describe("question bank export", () => {
  it("writes re-importable template columns", () => {
    const sheets = excelSheets([base, descriptive], new Set(exportPresets[2].fields));
    expect(sheets.map((s) => s.name)).toEqual(["MCQ Questions", "Descriptive Questions"]);
    const [header, row] = sheets[0].rows;
    const cell = (name: string) => row[header.indexOf(name)];
    expect(header.slice(0, 2)).toEqual(["Sl No", "Questions"]);
    expect(cell("Option 3")).toBe("Lyon");
    expect(cell("Correct Answer")).toBe("1,3");
    expect(cell("Topics")).toBe("Geography > Cities");
    expect(cell("Tags")).toBe("europe; easy");
    expect(cell("Language")).toBe("English");
    expect(cell("Include in Paper")).toBe("Must include");
    expect(header).not.toContain("Question ID");
    const [dHeader, dRow] = sheets[1].rows;
    expect(dRow[dHeader.indexOf("Answers")]).toBe("Wearing away of soil");
    expect(dHeader).not.toContain("Negative Marks");
  });

  it("includes only the chosen details", () => {
    const [sheet] = excelSheets([base], new Set(["answer"]));
    expect(sheet.rows[0]).toEqual(["Sl No", "Questions", "Correct Answer"]);
    // Without option columns the answer is written as text.
    expect(sheet.rows[1]).toEqual([1, "Pick the cities in France", "A. Paris; C. Lyon"]);
  });

  it("skips empty question types and describes answers", () => {
    expect(excelSheets([descriptive], new Set()).map((s) => s.name)).toEqual(["Descriptive Questions"]);
    expect(correctAnswerText(descriptive)).toBe("Wearing away of soil");
  });
});
