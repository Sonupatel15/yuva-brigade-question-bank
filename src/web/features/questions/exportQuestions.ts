// Question bank export: which details to include, and the Excel rows. Excel headers use the import
// template's names (public/templates/question_bank_template.xlsx), so an exported workbook can be re-imported.
import { get, qs } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { languageOptions } from "../../lib/languages";
import type { Page, Question } from "../../lib/types";
import type { Cell } from "../../lib/xlsx";
import { inclusionLabel } from "./filters";

export type ExportField =
  | "options" | "answer" | "explanation" | "notes" | "difficulty" | "marks" | "negativeMark" | "subjects" | "topics" | "tags"
  | "language" | "inclusion" | "source" | "status" | "usage" | "created" | "id";

export const exportFields: Array<{ key: ExportField; label: string; hint?: string }> = [
  { key: "options", label: "Options", hint: "MCQ" },
  { key: "answer", label: "Correct answer / model answer" },
  { key: "explanation", label: "Explanation" },
  { key: "notes", label: "Notes / comments" },
  { key: "difficulty", label: "Difficulty" },
  { key: "marks", label: "Marks" },
  { key: "negativeMark", label: "Negative marks", hint: "MCQ" },
  { key: "subjects", label: "Subjects" },
  { key: "topics", label: "Topics" },
  { key: "tags", label: "Tags" },
  { key: "language", label: "Language" },
  { key: "inclusion", label: "Include in paper" },
  { key: "source", label: "Source" },
  { key: "status", label: "Status (active / draft)" },
  { key: "usage", label: "Times used in papers" },
  { key: "created", label: "Created by and date" },
  { key: "id", label: "Question ID" },
];

export const exportPresets: Array<{ label: string; fields: ExportField[] }> = [
  { label: "Questions only", fields: ["options"] },
  { label: "Questions and answers", fields: ["options", "answer"] },
  { label: "Re-importable (template columns)", fields: ["options", "answer", "explanation", "notes", "difficulty", "marks", "negativeMark", "subjects", "topics", "tags", "language", "inclusion"] },
  { label: "All details", fields: exportFields.map((f) => f.key) },
];

export const optionLabel = (i: number): string => String.fromCharCode(65 + i);
export const isMcq = (q: Question): boolean => q.type !== "descriptive";
export const languageName = (code: string): string => code === "und" ? "" : languageOptions.find((l) => l.value === code)?.label ?? code;
export const tagNames = (q: Question): string => q.tags.map((t) => t.name).join("; ");

/** Correct options as "B. Paris; D. Lyon" for reading. */
export function correctAnswerText(q: Question): string {
  if (!isMcq(q)) return q.modelAnswer ?? "";
  return (q.options ?? []).flatMap((o, i) => o.correct ? [`${optionLabel(i)}. ${o.text}`] : []).join("; ");
}

/** Loads every question matching `params`, 200 per request (the API maximum). */
export async function fetchAllQuestions(params: Record<string, string | boolean>, onProgress?: (done: number, total: number) => void): Promise<Question[]> {
  const out: Question[] = [];
  let cursor = "";
  for (;;) {
    const page = await get<Page<Question>>(`/questions${qs({ ...params, limit: 200, cursor })}`);
    out.push(...page.items);
    onProgress?.(out.length, page.total ?? out.length);
    if (!page.nextCursor || page.items.length === 0) return out;
    cursor = page.nextCursor;
  }
}

type Column = { header: string; value: (q: Question) => Cell };

function columns(kind: "mcq" | "descriptive", fields: Set<ExportField>): Column[] {
  const cols: Column[] = [{ header: "Questions", value: (q) => q.stem }];
  const add = (field: ExportField, ...list: Column[]): void => {
    if (fields.has(field)) cols.push(...list);
  };
  if (kind === "mcq") {
    add("options", ...[0, 1, 2, 3, 4, 5].map((i) => ({ header: `Option ${i + 1}`, value: (q: Question) => q.options?.[i]?.text ?? "" })));
    // Option numbers ("1,3") are what the importer reads back; without option columns they would mean nothing, so write the text.
    add("answer", { header: "Correct Answer", value: (q) => fields.has("options")
      ? (q.options ?? []).flatMap((o, i) => o.correct ? [i + 1] : []).join(",")
      : correctAnswerText(q) });
  } else {
    add("answer", { header: "Answers", value: (q) => q.modelAnswer ?? "" });
  }
  add("difficulty", { header: "Difficulty Level (1-5)", value: (q) => q.difficulty });
  add("marks", { header: "Marks", value: (q) => q.marks });
  if (kind === "mcq") add("negativeMark", { header: "Negative Marks", value: (q) => q.negativeMark || "" });
  add("notes", { header: "Notes/Comment", value: (q) => q.notes ?? "" });
  add("explanation", { header: "Explanation", value: (q) => q.explanation ?? "" });
  add("subjects", { header: "Subjects", value: (q) => q.subjects.join("; ") });
  add("topics", { header: "Topics", value: (q) => q.topics.join("; ") });
  add("tags", { header: "Tags", value: tagNames });
  add("language", { header: "Language", value: (q) => languageName(q.language) });
  add("inclusion", { header: "Include in Paper", value: (q) => inclusionLabel(q.inclusion) });
  add("source", { header: "Source", value: (q) => q.source ?? "" });
  add("status", { header: "Status", value: (q) => q.status });
  add("usage", { header: "Times Used", value: (q) => q.usageCount });
  add("created", { header: "Created By", value: (q) => q.createdByName ?? "" }, { header: "Created At", value: (q) => fmtDateTime(q.createdAt) });
  add("id", { header: "Question ID", value: (q) => q.id });
  return cols;
}

/** One sheet per question type that has questions, named like the import template's sheets. */
export function excelSheets(questions: Question[], fields: Set<ExportField>): Array<{ name: string; rows: Cell[][] }> {
  const groups = [
    { kind: "mcq" as const, name: "MCQ Questions", items: questions.filter(isMcq) },
    { kind: "descriptive" as const, name: "Descriptive Questions", items: questions.filter((q) => !isMcq(q)) },
  ];
  return groups.filter((g) => g.items.length).map((g) => {
    const cols = columns(g.kind, fields);
    return { name: g.name, rows: [["Sl No", ...cols.map((c) => c.header)], ...g.items.map((q, i) => [i + 1, ...cols.map((c) => c.value(q))])] };
  });
}
