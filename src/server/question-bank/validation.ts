import { z } from "zod";
import { ApiError, invalid } from "../core.ts";

export type Option = { text: string; correct: boolean };
export type RowError = { sheet: string; row: number; slNo?: string; column: string; message: string };
export type ValidQuestion = {
  type: "mcq_single" | "mcq_multi" | "descriptive";
  stem: string;
  language: string;
  options: Option[];
  modelAnswer: string;
  explanation: string;
  notes: string;
  marks: number;
  negativeMark: number;
  difficulty: number;
  subject: string;
  topic: string;
  tags: string[];
  source: string;
  inclusion: Inclusion;
  hash: string;
};

export const inclusionValues = ["must_include", "preferred", "optional"] as const;
export type Inclusion = (typeof inclusionValues)[number];
const inclusionWords: Record<string, Inclusion> = {
  "": "optional", optional: "optional", no: "optional", n: "optional", normal: "optional",
  must_include: "must_include", "must include": "must_include", must: "must_include", yes: "must_include", y: "must_include", mandatory: "must_include",
  preferred: "preferred", prefer: "preferred", maybe: "preferred", important: "preferred",
};
/** Reads the "Include in Paper" value; undefined means the text is not a known choice. */
export function parseInclusion(value: string): Inclusion | undefined {
  return inclusionWords[lower(trimSpace(value)).replace(/[-\s]+/g, " ").replace("must_include", "must include")];
}

export const SHEETS = { mcq: "MCQ Questions", descriptive: "Descriptive Questions" };
export type Sheet = keyof typeof SHEETS;
export const CHUNK_ROWS = 100;
export const MAX_ROWS = 5000;
const MAX_OPTIONS = 6;

export const text = z.string().nullish().transform((v) => v ?? "");
export const integer = z.int().nullish().transform((v) => v ?? 0);
export const number = z.number().nullish().transform((v) => v ?? 0);
export const flag = z.boolean().nullish().transform((v) => v ?? false);
export const strings = z.array(text).nullish().transform((v) => v ?? []);

export function decode<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw invalid("body", `Invalid JSON: ${issue?.path.join(".") ? `${issue.path.join(".")}: ` : ""}${issue?.message ?? "Invalid body"}`);
  }
  return parsed.data;
}

const optionSchema = z.object({ text, correct: flag });
export const questionSchema = z.object({
  type: text, stem: text, language: text, options: z.array(optionSchema).nullish().transform((v) => v ?? null),
  modelAnswer: text, explanation: text, notes: text, marks: number, negativeMark: z.number().nullish().transform((v) => v ?? undefined),
  difficulty: integer, subject: text, topic: text, tags: z.array(text).nullish().transform((v) => v ?? null),
  status: text, scoringMode: text, source: text, version: integer, inclusion: text,
});
export type QuestionInput = z.output<typeof questionSchema>;

const rowSchema = z.object({
  row: integer, slNo: text, question: text, language: text, difficulty: text, marks: text,
  notes: text, subject: text, topic: text, tags: text, source: text, inclusion: text,
});
export const mcqSchema = rowSchema.extend({ options: strings, correctAnswer: text, negativeMark: text, explanation: text });
export const descSchema = rowSchema.extend({ answer: text });
export type MCQRow = z.output<typeof mcqSchema>;
export type DescRow = z.output<typeof descSchema>;

export const trimSpace = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const clean = (value: string) => trimSpace(value.replace(/\r\n/g, "\n"));
export const lower = (value: string): string => Array.from(value, (c) => c === "\u0130" ? "i" : c.toLowerCase()).join("");
export const utf8Length = (value: string): number => new TextEncoder().encode(value).length;
const length = (value: string) => [...value].length;
export const truncate = (value: string, n: number): string => {
  const bytes = new TextEncoder().encode(value);
  return bytes.length <= n ? value : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, n));
};
export const isMCQ = (type: string): boolean => type === "mcq_single" || type === "mcq_multi";

const compat = new Map(Object.entries({
  "\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl",
  "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-",
  "\u2026": "...", "\u00b4": "'", "\u2032": "'",
  "\u0958": "\u0915\u093c", "\u0959": "\u0916\u093c", "\u095a": "\u0917\u093c", "\u095b": "\u091c\u093c",
  "\u095c": "\u0921\u093c", "\u095d": "\u0922\u093c", "\u095e": "\u092b\u093c", "\u095f": "\u092f\u093c",
  "\u09dc": "\u09a1\u09bc", "\u09dd": "\u09a2\u09bc", "\u09df": "\u09af\u09bc",
  "\u0a33": "\u0a32\u0a3c", "\u0a36": "\u0a38\u0a3c", "\u0a59": "\u0a16\u0a3c", "\u0a5a": "\u0a17\u0a3c",
  "\u0a5b": "\u0a1c\u0a3c", "\u0a5e": "\u0a2b\u0a3c", "\u0b5c": "\u0b21\u0b3c", "\u0b5d": "\u0b22\u0b3c",
}));
const pairs = new Map(Object.entries({
  "\u0928\u093c": "\u0929", "\u0930\u093c": "\u0931", "\u0933\u093c": "\u0934",
  "\u09c7\u09be": "\u09cb", "\u09c7\u09d7": "\u09cc",
  "\u0b47\u0b56": "\u0b48", "\u0b47\u0b3e": "\u0b4b", "\u0b47\u0b57": "\u0b4c",
  "\u0b92\u0bd7": "\u0b94", "\u0bc6\u0bbe": "\u0bca", "\u0bc7\u0bbe": "\u0bcb", "\u0bc6\u0bd7": "\u0bcc",
  "\u0c46\u0c56": "\u0c48",
  "\u0cbf\u0cd5": "\u0cc0", "\u0cc6\u0cd5": "\u0cc7", "\u0cc6\u0cd6": "\u0cc8", "\u0cc6\u0cc2": "\u0cca",
  "\u0cca\u0cd5": "\u0ccb",
  "\u0d46\u0d3e": "\u0d4a", "\u0d47\u0d3e": "\u0d4b", "\u0d46\u0d57": "\u0d4c",
}));

export function normalize(value: string): string {
  // Match the Go compatibility subset: full NFKC would change existing content hashes.
  const folded = value.replace(/[\uff01-\uff5e\u3000\u00a0\u2000-\u200b\u202f\u205f\ufeff]|./gu, (c) => {
    if (/[\uff01-\uff5e]/u.test(c)) return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    if (/[\u3000\u00a0\u2000-\u200a\u202f\u205f]/u.test(c)) return " ";
    if (c === "\u200b" || c === "\ufeff") return "";
    return compat.get(c) ?? c;
  });
  const composed: string[] = [];
  for (const c of folded) {
    const pair = pairs.get((composed.at(-1) ?? "") + c);
    if (pair) composed[composed.length - 1] = pair;
    else composed.push(c);
  }
  return trimSpace(lower(composed.join(""))
    .replace(/^[ \t\n\f\r]*(?:q(?:uestion)?[ \t\n\f\r]*\d+[ \t\n\f\r]*[.):-]|\(?[0-9]{1,3}[.)]|\([a-z]\)|[a-z]\))[ \t\n\f\r]*/, "")
    .replace(/[\p{P}\p{S}]/gu, "").replace(/\p{White_Space}+/gu, " "));
}

function unicodeOrder(a: string, b: string): number {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

async function hash(stem: string, options?: string[]): Promise<string> {
  const input = options
    ? `mcq|${normalize(stem)}|${options.map(normalize).sort(unicodeOrder).join("|")}`
    : `desc|${normalize(stem)}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const correctKey = (options: Option[]): string =>
  options.filter((o) => o.correct).map((o) => normalize(o.text)).sort(unicodeOrder).join("|");
export const correctText = (options: Option[]): string =>
  options.flatMap((o, i) => o.correct ? [`${i + 1}. ${o.text}`] : []).join("; ");

function distinct(values: string[], filter: (v: string) => boolean, trim = trimSpace): string[] {
  const seen = new Set<string>();
  return values.map(trim).filter((value) => {
    const key = lower(value);
    if (!value || seen.has(key) || !filter(value)) return false;
    seen.add(key);
    return true;
  });
}

export const splitClassifications = (raw: string): string[] => distinct(raw.split(";"), () => true);
const splitTags = (raw: string): string[] => distinct(raw.split(/[;,]/u), (value) => length(value) <= 60, clean);
export const topicParts = (entry: string): [string, string, boolean] => {
  const index = entry.indexOf(">");
  return index < 0 ? ["", entry, false] : [entry.slice(0, index), entry.slice(index + 1), true];
};

const languageCodes: ReadonlyMap<string, string> = new Map(Object.entries({
  und: "und", unspecified: "und", en: "en", english: "en", kn: "kn", kannada: "kn", hi: "hi", hindi: "hi",
  ta: "ta", tamil: "ta", te: "te", telugu: "te", ml: "ml", malayalam: "ml", mr: "mr", marathi: "mr",
  bn: "bn", bengali: "bn", ur: "ur", urdu: "ur",
}));
const unknownLanguage = "Language could not be determined; check the Language field.";
const mixedLanguage = "Mixed scripts; check the Language field.";
const scripts: [RegExp, string][] = [
  [/\p{Script=Kannada}/u, "kn"], [/\p{Script=Tamil}/u, "ta"], [/\p{Script=Telugu}/u, "te"], [/\p{Script=Malayalam}/u, "ml"],
  [/\p{Script=Bengali}/u, "bengali"], [/\p{Script=Devanagari}/u, "devanagari"], [/\p{Script=Arabic}/u, "arabic"],
];
const latinLetter = /\p{Script=Latin}/u;
const letter = /\p{L}/u;
const tokens = (value: string) => new Set(value.split(" "));
const nonAcronyms = tokens("IT IS ARE OF THE WHAT WHEN WHICH WHO WHERE WHY HOW IN AND");
const englishFirst = tokens("what which who where when why how explain describe name identify define calculate compare choose list state write show solve evaluate find");
const englishWords = tokens("the is are was were does of from between with and given following");
const hindi = tokens("क्या कौन कहाँ कहां क्यों कैसे किसने किसका है हैं बताइए लिखिए कीजिए");
const marathi = tokens("काय कोण कोठे कुठे कसे कसा कशी आहे आहेत सांगा लिहा कोणत्या म्हणजे");
const bengali = tokens("কী কোন কোথায় কেন কীভাবে করো হয় লিখুন বলুন");
const urdu = tokens("کیا کون کہاں کیوں کیسے ہیں بتائیں لکھیں کیجیے ہے");

function detectTextLanguage(value: string): [string, string] {
  let regional = "", latin = false;
  for (const c of value) {
    if (!letter.test(c)) continue;
    if (latinLetter.test(c)) {
      latin = true;
      continue;
    }
    const code = scripts.find(([script]) => script.test(c))?.[1] ?? "unsupported";
    if (regional && regional !== code) return ["und", mixedLanguage];
    regional = code;
  }
  const words = value.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  if (latin && regional && words.some((word) => latinLetter.test(word) && (!/^[A-Z]{2,6}$/.test(word) || nonAcronyms.has(word)))) {
    return ["und", mixedLanguage];
  }
  if (["kn", "ta", "te", "ml"].includes(regional)) return [regional, ""];
  if (regional === "bengali" && !/[\u09f0\u09f1]/u.test(value) && words.some((word) => bengali.has(word))) return ["bn", ""];
  if (regional === "arabic" && words.some((word) => urdu.has(word))) return ["ur", ""];
  if (regional === "devanagari") {
    const hi = words.some((word) => hindi.has(word));
    const mr = words.some((word) => marathi.has(word));
    if (hi !== mr) return [hi ? "hi" : "mr", ""];
  }
  if (!regional && latin && words.length >= 2) {
    const normalized = words.map(lower);
    if (englishFirst.has(normalized[0]!) || new Set(normalized.filter((word) => englishWords.has(word))).size >= 2) return ["en", ""];
  }
  return ["und", unknownLanguage];
}

export function detectLanguage(q: ValidQuestion): [string, string] {
  if (letter.test(q.stem)) return detectTextLanguage(q.stem);
  if (q.modelAnswer) return detectTextLanguage(q.modelAnswer);
  let candidate = "", matches = 0;
  for (const option of q.options) {
    if (!letter.test(option.text)) continue;
    const [code, review] = detectTextLanguage(option.text);
    if (review) return [code, review];
    if (candidate && candidate !== code) return ["und", mixedLanguage];
    candidate = code;
    matches++;
  }
  return matches >= 2 ? [candidate, ""] : ["und", unknownLanguage];
}

export function parseFloatCell(value: string): number | undefined {
  if (/^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?$/i.test(value)) {
    const n = Number(value.replaceAll("_", ""));
    return Number.isFinite(n) ? n : undefined;
  }
  const hex = /^([+-]?)0x_?([0-9a-f](?:_?[0-9a-f])*(?:\.(?:[0-9a-f](?:_?[0-9a-f])*)?)?|\.[0-9a-f](?:_?[0-9a-f])*)p([+-]?\d(?:_?\d)*)$/i.exec(value);
  if (!hex) return undefined;
  const [whole, fraction = ""] = hex[2]!.replaceAll("_", "").split(".");
  const n = (hex[1] === "-" ? -1 : 1) * Number.parseInt(whole! + fraction, 16) * 2 ** (Number(hex[3]!.replaceAll("_", "")) - fraction.length * 4);
  return Number.isFinite(n) ? n : undefined;
}

const foldCase = (s: string) => Array.from(s, (c) => {
  if (c === "İ" || c === "ı") return c;
  const upper = c.toUpperCase();
  return upper.length === c.length ? upper.toLowerCase() : c.toLowerCase();
}).join("");
const sameText = (a: string, b: string) => foldCase(a) === foldCase(b);

function parseCorrect(raw: string, options: string[]): [Set<number>, string?] {
  const value = clean(raw);
  const out = new Set<number>();
  if (!value) return [out, "a correct answer is required"];
  const exact = options.findIndex((option) => sameText(option, value));
  if (exact >= 0) return [new Set([exact])];
  const lc = lower(value);
  const parts = lc.includes(" and ") ? lc.replaceAll(" and ", ",").split(",") : value.split(/[,;/&]/);
  for (const part of parts) {
    let token = trimSpace(part);
    if (!token) continue;
    token = /^(?:option|opt\.?)[ \t\n\f\r]*(\d+)[ \t\n\f\r]*$/i.exec(token)?.[1] ?? token;
    let n = parseFloatCell(token);
    if (n === undefined || !Number.isInteger(n)) {
      let matched = false;
      options.forEach((option, i) => {
        if (sameText(option, token)) {
          out.add(i);
          matched = true;
        }
      });
      if (matched) continue;
      if (!/^[a-f]$/i.test(token)) return [new Set(), `${JSON.stringify(token)} does not match an option number, letter or text`];
      n = token.toUpperCase().charCodeAt(0) - 64;
    }
    if (n < 1 || n > options.length) return [new Set(), `${n} has no matching option`];
    out.add(n - 1);
  }
  return out.size ? [out] : [out, "a correct answer is required"];
}

export async function validateRow(sheet: Sheet, input: MCQRow | DescRow): Promise<{ q?: ValidQuestion; errors: RowError[] }> {
  const errors: RowError[] = [];
  const slNo = clean(input.slNo);
  const add = (column: string, message: string) => errors.push({ sheet: SHEETS[sheet], row: input.row, slNo: slNo || undefined, column, message });
  const stem = clean(input.question);
  const lang = lower(trimSpace(input.language));
  const language = lang ? languageCodes.get(lang) : "und";
  if (!language) add("Language", "use English, Kannada, Hindi, Tamil, Telugu, Malayalam, Marathi, Bengali, Urdu, or leave blank");
  if (!stem) add("Questions", "question text is required");
  else if (length(stem) > 4000) add("Questions", "longer than 4000 characters");

  const texts: string[] = [];
  let options: Option[] = [], modelAnswer = "", type: ValidQuestion["type"] = "descriptive";
  if (sheet === "mcq") {
    const mcq = input as MCQRow;
    if (mcq.options.slice(MAX_OPTIONS).some((o) => clean(o))) add("Options", "at most 6 options are supported");
    let gap = false;
    for (let i = 0; i < MAX_OPTIONS; i++) {
      const option = clean(mcq.options[i] ?? "");
      if (!option) gap = true;
      else {
        if (gap) add(`Option ${i + 1}`, "options must be filled from left to right without gaps");
        texts.push(option);
      }
    }
    if (texts.length < 2) add("Option 1-2", "at least two options are required");
    const seen = new Map<string, number>();
    texts.forEach((option, i) => {
      const key = normalize(option);
      const previous = seen.get(key);
      if (previous !== undefined) add(`Option ${i + 1}`, `same as Option ${previous + 1}`);
      seen.set(key, i);
      if (length(option) > 1000) add(`Option ${i + 1}`, "longer than 1,000 characters");
    });
    const [correct, message] = parseCorrect(mcq.correctAnswer, texts);
    if (message) add("Correct Answer", message);
    options = texts.map((value, i) => ({ text: value, correct: correct.has(i) }));
    type = correct.size > 1 ? "mcq_multi" : "mcq_single";
  } else {
    modelAnswer = trimSpace((input as DescRow).answer);
    if (!modelAnswer) add("Answers", "a model answer or marking points are required");
    else if (length(modelAnswer) > 10000) add("Answers", "longer than 10000 characters");
  }

  const difficultyText = clean(input.difficulty);
  const difficulty = difficultyText ? parseFloatCell(difficultyText) : 3;
  if (difficulty === undefined || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    add("Difficulty Level (1-5)", "must be a whole number from 1 to 5");
  }
  const markText = clean(input.marks);
  const marks = markText ? parseFloatCell(markText) : sheet === "mcq" ? 1 : 5;
  if (marks === undefined || marks <= 0 || marks > 1000) add("Marks", "must be a positive number");
  else if (Math.abs(marks * 100 - Math.round(marks * 100)) > 1e-9) add("Marks", "at most two decimal places");

  let negativeMark = 0, explanation = "";
  if (sheet === "mcq") {
    const mcq = input as MCQRow;
    explanation = clean(mcq.explanation);
    if (clean(mcq.negativeMark)) {
      const n = parseFloatCell(clean(mcq.negativeMark));
      if (n === undefined || n < 0 || n > 100 || Math.abs(n * 100 - Math.round(n * 100)) > 1e-9) {
        add("Negative Marks", "must be between 0 and 100 with at most two decimal places");
      } else negativeMark = n;
    }
  }
  const inclusion = parseInclusion(input.inclusion);
  if (!inclusion) add("Include in Paper", "use Must include, Preferred or Optional");
  const subject = clean(input.subject), topic = clean(input.topic);
  if (splitClassifications(subject).some((name) => name.includes(">") || length(name) > 80)) {
    add("Subject", "use names of up to 80 characters without '>'");
  }
  for (const entry of splitClassifications(topic)) {
    const [parent, name] = topicParts(entry);
    const value = trimSpace(name);
    if (!value || value.includes(">") || length(value) > 80) {
      add("Topic", "use a topic name of up to 80 characters, optionally as Subject > Topic");
      break;
    }
    if (length(trimSpace(parent)) > 80) add("Topic", "the subject prefix cannot exceed 80 characters");
  }
  if (errors.length) return { errors };
  const q = {
    type, stem, language: language!, options, modelAnswer, explanation, notes: clean(input.notes), marks: marks!,
    negativeMark, difficulty: difficulty!, subject, topic, tags: splitTags(input.tags), source: clean(input.source),
    inclusion: inclusion!, hash: await hash(stem, sheet === "mcq" ? texts : undefined),
  };
  return { q, errors };
}

function columnField(column: string): string {
  if (column === "Negative Marks") return "negativeMark";
  if (column === "Include in Paper") return "inclusion";
  if (column === "Questions") return "stem";
  if (column.startsWith("Option") || column === "Correct Answer") return "options";
  if (column === "Answers") return "modelAnswer";
  if (column.startsWith("Difficulty")) return "difficulty";
  return lower(column);
}

async function validateInput(input: QuestionInput, useAutoLanguage: boolean): Promise<ValidQuestion> {
  const autoLanguage = useAutoLanguage && (!trimSpace(input.language) || input.language === "auto");
  const common = {
    ...input, question: input.stem, row: 1, slNo: "", language: autoLanguage ? "" : input.language,
    difficulty: String(input.difficulty), marks: input.marks ? String(input.marks) : "", tags: (input.tags ?? []).join(";"),
  };
  let result: Awaited<ReturnType<typeof validateRow>>;
  if (input.type === "mcq" || isMCQ(input.type)) {
    const options = input.options ?? [];
    if (options.length > MAX_OPTIONS) throw invalid("options", "At most 6 options");
    result = await validateRow("mcq", {
      ...common, options: options.map((o) => o.text), correctAnswer: options.flatMap((option, i) => option.correct ? [i + 1] : []).join(","),
      negativeMark: input.negativeMark === undefined ? "" : String(input.negativeMark),
    });
  } else if (input.type === "descriptive") {
    result = await validateRow("descriptive", { ...common, answer: input.modelAnswer });
    if (result.q) result.q.explanation = trimSpace(input.explanation);
  } else throw invalid("type", "Type must be mcq or descriptive");
  if (!result.q) {
    throw new ApiError(422, "validation_failed", "Some fields are invalid", result.errors.map(({ column, message }) => ({ field: columnField(column), message })));
  }
  if (autoLanguage) result.q.language = detectLanguage(result.q)[0];
  return result.q;
}

export const validateBankInput = (input: QuestionInput): Promise<ValidQuestion> => validateInput(input, true);
export const validateQuestionInput = (input: unknown): Promise<ValidQuestion> => validateInput(decode(questionSchema, input), false);
