import { describe, expect, it } from "vitest";
import { parseImportFile } from "./parse";

describe("question import classifications", () => {
  it("reads a two-option sheet in option order, even when columns are reversed", async () => {
    const file = new File(["Question,Option B,Option A,Correct Answer\nIs the answer yes?,No,Yes,A\n"], "questions.csv");
    const result = await parseImportFile(file);
    expect(result.mcq).toMatchObject([{ options: ["Yes", "No", "", "", "", ""], correctAnswer: "A" }]);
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
