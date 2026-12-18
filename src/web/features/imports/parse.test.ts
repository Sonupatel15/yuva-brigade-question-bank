import { describe, expect, it, vi } from "vitest";
import * as workbook from "../../lib/xlsx";
import { parseImportFile } from "./parse";

describe("question import classifications", () => {
  it("reads a two-option sheet in option order, even when columns are reversed", async () => {
    const file = new File(["Question,Option B,Option A,Correct Answer\nIs the answer yes?,No,Yes,A\n"], "questions.csv");
    const result = await parseImportFile(file);
    expect(result.mcq).toMatchObject([{ options: ["Yes", "No", "", "", "", ""], correctAnswer: "A" }]);
  });

  it("reads the Include in Paper column under its alternative names", async () => {
    for (const header of ["Include in Paper", "Should be there in the question paper", "inclusion"]) {
      const file = new File([`Question,Option 1,Option 2,Correct Answer,${header}\nIs it?,Yes,No,1,Must include\n`], "questions.csv");
      expect((await parseImportFile(file)).mcq).toMatchObject([{ inclusion: "Must include" }]);
    }
  });

  it("recognizes an MCQ-only workbook with a custom sheet name", async () => {
    const read = vi.spyOn(workbook, "readXlsx").mockResolvedValue({
      Sheet1: [["Question", "Option 1", "Option 2", "Correct Option"], ["Pick a list", "Red, blue", "Green", "1"]],
    });
    try {
      const result = await parseImportFile(new File([], "questions.xlsx"));
      expect(result.mcq).toMatchObject([{ options: ["Red, blue", "Green", "", "", "", ""], correctAnswer: "1" }]);
      expect(result.descriptive).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });

  it("keeps quoted CSV commas and escaped quotes inside their original cells", async () => {
    const file = new File([
      "Question,Option 1,Option 2,Option 3,Correct Option\r\n",
      '"Which, if any?","Red, ""bright"" blue",Green,Yellow,"A,C"\r\n',
    ], "questions.csv");
    const result = await parseImportFile(file);
    expect(result.mcq).toMatchObject([{
      question: "Which, if any?", options: ['Red, "bright" blue', "Green", "Yellow", "", "", ""], correctAnswer: "A,C",
    }]);
  });

  it.each([
    ["Pick a list,Red, blue,Green,A\n", "more columns than the header"],
    ['Pick a list,"Red, blue,Green,A\n', "invalid quotes"],
    ['Pick a list,"Red, blue" ribbon,Green,A\n', "invalid quotes"],
  ])("rejects malformed CSV rather than shifting options (%s)", async (row, error) => {
    const file = new File(["Question,Option 1,Option 2,Correct Answer\n", row], "questions.csv");
    await expect(parseImportFile(file)).rejects.toThrow(`CSV row 2 has ${error}`);
  });

  it("reports unsupported populated option columns instead of dropping answers", async () => {
    const file = new File(["Question,Option 1,Option 2,Option G,Correct Answer\nPick one,One,Two,Other,1\n"], "questions.csv");
    await expect(parseImportFile(file)).rejects.toThrow("MCQ row 2");
  });

  it("passes multiple MCQ classifications and a deduction to the API", async () => {
    const file = new File([
      "Questions,Option 1,Option 2,Correct Answer,Subjects,Topics,Tags,Negative Marks\n",
      "What is covered?,One,Two,1,History; Civics,History > Empires; Civics > Rights,primary; review,0.75\n",
    ], "questions.csv");
    const result = await parseImportFile(file);
    expect(result.mcq).toMatchObject([{
      subject: "History; Civics", topic: "History > Empires; Civics > Rights", tags: "primary; review", negativeMark: "0.75",
    }]);
  });

  it("still accepts singular headings for descriptive imports", async () => {
    const file = new File([
      "Questions,Answers,Subject,Topic,Tags\n",
      "Explain an idea,Sample answer,History; Literature,> Ideas; > Examples,write; explain\n",
    ], "descriptive.csv");
    const result = await parseImportFile(file);
    expect(result.descriptive).toMatchObject([{
      subject: "History; Literature", topic: "> Ideas; > Examples", tags: "write; explain",
    }]);
  });
});
