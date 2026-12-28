// PDF listing of question bank questions with the details the user chose to include.
import type { Content, TDocumentDefinitions, TFontDictionary } from "pdfmake/interfaces";
import { difficultyLabel, fmtMarks } from "../../lib/format";
import type { Question } from "../../lib/types";
import { inclusionLabel } from "../questions/filters";
import { correctAnswerText, isMcq, languageName, optionLabel, tagNames, type ExportField } from "../questions/exportQuestions";
import { scriptText } from "./pdfText";

export async function buildQuestionBankPdf(questions: Question[], fields: Set<ExportField>, title: string, summary: string): Promise<Blob> {
  const [{ default: pdfMake }, { default: roboto }] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const fonts: TFontDictionary = {
    Roboto: { normal: "Roboto-Regular.ttf", bold: "Roboto-Medium.ttf", italics: "Roboto-Italic.ttf", bolditalics: "Roboto-MediumItalic.ttf" },
  };
  const text = scriptText(fonts);
  const has = (f: ExportField): boolean => fields.has(f);
  const content: Content[] = [
    text(title, { fontSize: 16, bold: true }),
    text(summary, { color: "#555555", margin: [0, 2, 0, 10] }),
  ];
  const sections = [
    { title: "MCQ questions", items: questions.filter(isMcq) },
    { title: "Descriptive questions", items: questions.filter((q) => !isMcq(q)) },
  ].filter((s) => s.items.length);

  for (const section of sections) {
    content.push(text(`${section.title} (${section.items.length})`, { fontSize: 13, bold: true, color: "#0b5d66", margin: [0, 8, 0, 4], headlineLevel: 1 }));
    section.items.forEach((q, index) => {
      const block: Content[] = [{
        columns: [{ ...text(`${index + 1}.`, { bold: true }), width: 26 }, { ...text(q.stem), width: "*" }],
        margin: [0, 6, 0, 2],
      }];
      if (has("options") && q.options?.length) {
        block.push({
          stack: q.options.map((o, i) => text(`(${optionLabel(i)}) ${o.text}`, has("answer") && o.correct ? { bold: true, color: "#1a7f37" } : {})),
          margin: [26, 0, 0, 2],
        });
      }
      const detail = (label: string, value: string, italics = false): void => {
        if (value) block.push(text(`${label}: ${value}`, { italics, margin: [26, 1, 0, 0] }));
      };
      if (has("answer")) detail(isMcq(q) ? "Answer" : "Model answer", correctAnswerText(q));
      if (has("explanation")) detail("Explanation", q.explanation ?? "", true);
      if (has("notes")) detail("Notes", q.notes ?? "", true);
      const meta = [
        has("difficulty") ? `Difficulty: ${q.difficulty} (${difficultyLabel[q.difficulty] ?? ""})` : "",
        has("marks") ? `Marks: ${fmtMarks(q.marks)}` : "",
        has("negativeMark") && q.negativeMark ? `Negative: −${fmtMarks(q.negativeMark)}` : "",
        has("subjects") && q.subjects.length ? `Subjects: ${q.subjects.join("; ")}` : "",
        has("topics") && q.topics.length ? `Topics: ${q.topics.join("; ")}` : "",
        has("tags") && q.tags.length ? `Tags: ${tagNames(q)}` : "",
        has("language") && languageName(q.language) ? `Language: ${languageName(q.language)}` : "",
        has("inclusion") ? `Include in paper: ${inclusionLabel(q.inclusion)}` : "",
        has("source") && q.source ? `Source: ${q.source}` : "",
        has("status") ? `Status: ${q.status}` : "",
        has("usage") ? `Used in papers: ${q.usageCount}` : "",
        has("created") ? `Created: ${q.createdByName ?? ""} ${q.createdAt.slice(0, 10)}`.trim() : "",
        has("id") ? `ID: ${q.id}` : "",
      ].filter(Boolean);
      if (meta.length) block.push(text(meta.join("   ·   "), { fontSize: 8.5, color: "#666666", margin: [26, 3, 0, 0] }));
      content.push({ stack: block, unbreakable: true });
    });
  }

  const doc: TDocumentDefinitions = {
    info: { title, creator: "Question Paper Platform" },
    pageSize: "A4",
    pageMargins: [40, 40, 40, 44],
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.2 },
    content,
    pageBreakBefore: (node, context) => node.headlineLevel === 1 && context.getFollowingNodesOnPage().length === 0,
    footer: (page, pages) => ({ text: `${title}    Page ${page} of ${pages}`, alignment: "center", fontSize: 8, color: "#555555", margin: [40, 14, 40, 0] }),
  };
  pdfMake.addVirtualFileSystem(roboto);
  pdfMake.setFonts(fonts);
  return pdfMake.createPdf(doc).getBlob();
}
