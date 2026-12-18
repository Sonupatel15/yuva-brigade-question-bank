import { normaliseDesign } from "../../../shared/paper-design";
import { fmtMarks } from "../../lib/format";
import type { RenderModel } from "../../lib/types";

export function paperDisplay({ paper: p, template: t, setCode, publicId, kind, sections }: RenderModel) {
  const d = t.display ?? {};
  const design = normaliseDesign(t.design);
  return {
    design,
    /** Question numbers and marks for the "For examiner use" box, printed on question papers only. */
    examinerRows: design.examinerBox && kind === "question_paper"
      ? sections.flatMap((section) => section.items.map((item) => ({ number: item.number, marks: item.marks }))) : [],
    metadata: [
      [d.class !== false && p.class && `Class: ${p.class}`, d.subject !== false && p.subject && `Subject: ${p.subject}`,
        d.date !== false && p.date && `Date: ${p.date}`],
      [d.time !== false && p.durationMinutes > 0 && `Time: ${p.durationMinutes} minutes`,
        d.maximumMarks !== false && `Maximum marks: ${fmtMarks(p.totalMarks)}`, d.set !== false && setCode && `Set ${setCode}`],
    ].map((row) => row.filter((entry): entry is string => typeof entry === "string" && entry !== "")).filter((row) => row.length > 0),
    instructions: kind === "question_paper" && d.generalInstructions !== false
      ? [t.instructions, p.instructions].map((line) => line.trim()).filter(Boolean).join("\n") : "",
    candidateFields: d.candidateFields !== false && kind === "question_paper" ? t.candidateFields : [],
    keyLabel: kind === "answer_key" ? [publicId, d.set !== false && setCode ? `Set ${setCode}` : ""].filter(Boolean).join(" / ") : "",
  };
}
