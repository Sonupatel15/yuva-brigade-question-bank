import { normaliseDesign } from "../../../shared/paper-design";
import { fillLabel, resolveLabels, type PaperLabels } from "../../../shared/paper-labels";
import { displayEnabled } from "../../../shared/paper-layout";
import { fmtMarks } from "../../lib/format";
import type { RenderItem, RenderModel } from "../../lib/types";

/** Options per row for one MCQ; models made before compact layouts existed fall back to the template layout. */
export function optionColumnsFor(item: RenderItem, optionLayout: string): number {
  return item.optionColumns ?? (optionLayout === "grid" ? 2 : 1);
}

/** Candidate fields two to a row ("Name: ____   Roll No: ____"), so long lists such as five fields stay aligned. */
export function candidateRows(fields: string[]): string[][] {
  const rows: string[][] = [];
  for (let i = 0; i < fields.length; i += 2) rows.push(fields.slice(i, i + 2));
  return rows;
}

/** Everything the preview, PDF and DOCX renderers print around the questions, worked out once. */
export function paperDisplay({ paper: p, template: t, setCode, publicId, kind, sections, setInfo }: RenderModel) {
  const d = t.display ?? {};
  const design = normaliseDesign(t.design);
  const labels: PaperLabels = { ...resolveLabels({}), ...t.labels };
  const showSet = displayEnabled(d, "set") && !!setCode;
  return {
    design,
    labels,
    /** Keep a question and its options on one page (default), or let it run onto the next page. */
    keepTogether: t.questionBreak !== "allow",
    /** "Page 2 of 5" in the paper language. */
    pageLabel: (page: number | string, pages: number | string) => fillLabel(labels.page, { page, pages }),
    /** Question numbers and marks for the "For examiner use" box, printed on question papers only. */
    examinerRows: design.examinerBox && kind === "question_paper"
      ? sections.flatMap((section) => section.items.map((item) => ({ number: item.number, marks: item.marks }))) : [],
    metadata: [
      [displayEnabled(d, "class") && p.class && `${labels.class}: ${p.class}`,
        displayEnabled(d, "subject") && p.subject && `${labels.subject}: ${p.subject}`,
        displayEnabled(d, "date") && p.date && `${labels.date}: ${p.date}`],
      [displayEnabled(d, "time") && p.durationMinutes > 0 && `${labels.time}: ${p.durationMinutes} ${labels.minutes}`,
        displayEnabled(d, "maximumMarks") && `${labels.maximumMarks}: ${fmtMarks(p.totalMarks)}`,
        showSet && `${labels.set} ${setCode}`],
      setInfo ?? [],
    ].map((row) => row.filter((entry): entry is string => typeof entry === "string" && entry !== "")).filter((row) => row.length > 0),
    instructions: kind === "question_paper" && displayEnabled(d, "generalInstructions")
      ? [t.instructions, p.instructions].map((line) => line.trim()).filter(Boolean).join("\n") : "",
    candidateFields: displayEnabled(d, "candidateFields") && kind === "question_paper" ? t.candidateFields : [],
    keyLabel: kind === "answer_key" ? [publicId, showSet ? `${labels.set} ${setCode}` : ""].filter(Boolean).join(" / ") : "",
    showSectionHeadings: displayEnabled(d, "sectionHeadings"),
    showSectionMarks: displayEnabled(d, "maximumMarks"),
  };
}
