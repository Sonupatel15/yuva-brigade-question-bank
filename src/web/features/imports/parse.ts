// Maps the two-sheet workbook (spec 3.4) to API rows. Headers are matched by name, ignoring case
// and extra spaces, so the optional extra columns may be removed or moved.
import { parseCsv, readXlsx, type SheetRows } from "../../lib/xlsx";

export interface MCQRow {
  row: number;
  slNo: string;
  question: string;
  language: string;
  options: string[];
  correctAnswer: string;
  difficulty: string;
  marks: string;
  negativeMark: string;
  notes: string;
  subject: string;
  topic: string;
  tags: string;
  explanation: string;
  source: string;
  inclusion: string;
}

export interface DescRow {
  row: number;
  slNo: string;
  question: string;
  language: string;
  answer: string;
  difficulty: string;
  marks: string;
  notes: string;
  subject: string;
  topic: string;
  tags: string;
  source: string;
  inclusion: string;
}

export interface ParsedFile {
  mcq: MCQRow[];
  descriptive: DescRow[];
  warnings: string[];
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
const optionHeader = /^option\s*(\d+|[a-z])$/;
const optionNumber = (label: string): number => /^[a-z]$/.test(label) ? label.charCodeAt(0) - 96 : Number(label);

const aliases: Record<string, string> = {
  "sl no": "slNo", "sl. no": "slNo", "sl. no.": "slNo", "s no": "slNo", "serial no": "slNo",
  questions: "question", question: "question", language: "language",
  "correct answer": "correctAnswer", "correct option": "correctAnswer", answer: "answer", answers: "answer",
  "difficulty level (1-5)": "difficulty", "difficulty level": "difficulty", difficulty: "difficulty",
  marks: "marks", "notes/comment": "notes", notes: "notes", comment: "notes", "notes / comment": "notes",
  subject: "subject", subjects: "subject", topic: "topic", topics: "topic", tags: "tags", explanation: "explanation", source: "source",
  "negative marks": "negativeMark", "negative mark": "negativeMark",
  "include in paper": "inclusion", "include in question paper": "inclusion", inclusion: "inclusion",
  "should be in paper": "inclusion", "should be in question paper": "inclusion", "should be there in the question paper": "inclusion",
};

function headerMap(header: string[]): Map<string, number> {
  const m = new Map<string, number>();
  header.forEach((h, i) => {
    const n = norm(h ?? "");
    const opt = optionHeader.exec(n);
    const key = opt ? `option${optionNumber(opt[1])}` : aliases[n];
    if (key && !m.has(key)) m.set(key, i);
  });
  return m;
}

function rowsToObjects(rows: SheetRows, kind: "mcq" | "descriptive"): { mcq: MCQRow[]; descriptive: DescRow[] } {
  const out = { mcq: [] as MCQRow[], descriptive: [] as DescRow[] };
  if (rows.length === 0) return out;
  const hm = headerMap(rows[0] ?? []);
  const unsupported = [...hm].filter(([key]) => key.startsWith("option") && !/^option[1-6]$/.test(key));
  const cell = (r: string[], k: string): string => {
    const i = hm.get(k);
    return i === undefined ? "" : (r[i] ?? "").toString();
  };
  rows.slice(1).forEach((r, idx) => {
    if (!r || r.every((c) => !c || !String(c).trim())) return;
    const base = { row: idx + 2, slNo: cell(r, "slNo"), question: cell(r, "question"), language: cell(r, "language"), difficulty: cell(r, "difficulty"), marks: cell(r, "marks"),
      notes: cell(r, "notes"), subject: cell(r, "subject"), topic: cell(r, "topic"), tags: cell(r, "tags"), source: cell(r, "source"), inclusion: cell(r, "inclusion") };
    if (kind === "mcq") {
      if (unsupported.some(([, i]) => String(r[i] ?? "").trim())) {
        throw new Error(`MCQ row ${idx + 2}: only Option 1-6 (or A-F) are supported. Fix the file and upload it again.`);
      }
      out.mcq.push({ ...base, options: [1, 2, 3, 4, 5, 6].map((n) => cell(r, `option${n}`)), correctAnswer: cell(r, "correctAnswer"), explanation: cell(r, "explanation"), negativeMark: cell(r, "negativeMark") });
    } else {
      out.descriptive.push({ ...base, answer: cell(r, "answer") });
    }
  });
  return out;
}

export async function parseImportFile(file: File): Promise<ParsedFile> {
  const warnings: string[] = [];
  if (file.size > 5 * 1024 * 1024) throw new Error("The file is larger than 5 MB.");
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) {
    const rows = parseCsv(new TextDecoder().decode(buf));
    const header = rows[0] ?? [];
    const overflow = rows.findIndex((row, i) => i > 0 && row.length > header.length);
    if (overflow >= 0) {
      throw new Error(`CSV row ${overflow + 1} has more columns than the header. Put cells containing commas in double quotes, or upload the .xlsx workbook.`);
    }
    const hm = headerMap(header);
    const kind = hm.has("correctAnswer") ? "mcq" : "descriptive";
    warnings.push(`CSV file read as ${kind === "mcq" ? "MCQ" : "descriptive"} questions.`);
    return { ...rowsToObjects(rows, kind), warnings };
  }
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Upload an .xlsx workbook or a .csv file.");
  const sheets = await readXlsx(buf);
  const find = (name: string): SheetRows | undefined => {
    const key = Object.keys(sheets).find((k) => norm(k) === norm(name));
    return key ? sheets[key] : undefined;
  };
  let mcqSheet = find("MCQ Questions");
  const descSheet = find("Descriptive Questions");
  if (!mcqSheet && !descSheet) {
    const candidates = Object.values(sheets).filter(([header]) => {
      const hm = headerMap(header ?? []);
      return ["question", "option1", "option2", "correctAnswer"].every((key) => hm.has(key));
    });
    if (candidates.length !== 1) {
      throw new Error('Use a sheet named "MCQ Questions" or "Descriptive Questions", or include exactly one sheet with Question, Option 1, Option 2 and Correct Answer headers.');
    }
    mcqSheet = candidates[0];
  }
  const a = mcqSheet ? rowsToObjects(mcqSheet, "mcq") : { mcq: [], descriptive: [] };
  const b = descSheet ? rowsToObjects(descSheet, "descriptive") : { mcq: [], descriptive: [] };
  const parsed = { mcq: a.mcq, descriptive: b.descriptive, warnings };
  if (parsed.mcq.length + parsed.descriptive.length > 5000) throw new Error("At most 5,000 rows per file.");
  return parsed;
}

/** Splits rows into API chunks of at most 100 rows (IMP-02). */
export function chunks(p: ParsedFile, size = 100): Array<{ mcq?: MCQRow[]; descriptive?: DescRow[] }> {
  const out: Array<{ mcq?: MCQRow[]; descriptive?: DescRow[] }> = [];
  for (let i = 0; i < p.mcq.length; i += size) out.push({ mcq: p.mcq.slice(i, i + size) });
  for (let i = 0; i < p.descriptive.length; i += size) out.push({ descriptive: p.descriptive.slice(i, i + size) });
  return out;
}
