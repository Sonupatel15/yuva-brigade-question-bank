export const maxAnswerLines = 30;
export const startingAnswerLines = 4;
export const paperDisplayOptions = {
  generalInstructions: "Show general instructions",
  mcqInstructions: "Show MCQ instructions",
  descriptiveInstructions: "Show descriptive instructions",
  class: "Show class",
  subject: "Show subject",
  date: "Show date",
  time: "Show time limit",
  set: "Show set label",
  maximumMarks: "Show maximum and section marks",
  candidateFields: "Show candidate fields",
  sectionHeadings: "Show section headings",
} as const;
export type PaperDisplay = Partial<Record<keyof typeof paperDisplayOptions, boolean>>;
export const maxPaperFooterLength = 160;
export const answerLinesError = `Enter a whole number from 1 to ${maxAnswerLines}.`;

export function validAnswerLines(value: string) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 && count <= maxAnswerLines;
}

// ---------- Page sizes ----------

/** Width and height in PDF points (1/72 inch). DOCX uses twips (points x 20). */
export const pageSizes = {
  A4: { label: "A4 (210 x 297 mm)", width: 595.28, height: 841.89, pdf: "A4", css: "A4" },
  A3: { label: "A3 (297 x 420 mm)", width: 841.89, height: 1190.55, pdf: "A3", css: "A3" },
  A5: { label: "A5 (148 x 210 mm)", width: 419.53, height: 595.28, pdf: "A5", css: "A5" },
  Letter: { label: "Letter (8.5 x 11 in)", width: 612, height: 792, pdf: "LETTER", css: "letter" },
  Legal: { label: "Legal (8.5 x 14 in)", width: 612, height: 1008, pdf: "LEGAL", css: "legal" },
} as const;
export type PageSize = keyof typeof pageSizes;
export const pageSizeNames = Object.keys(pageSizes) as PageSize[];
export const isPageSize = (value: unknown): value is PageSize => typeof value === "string" && Object.hasOwn(pageSizes, value);
export const pageSizeOf = (value: unknown): (typeof pageSizes)[PageSize] => pageSizes[isPageSize(value) ? value : "A4"];
export const twips = (points: number) => Math.round(points * 20);

// ---------- Descriptive answer space ----------

/** 0 = continuous (no forced page breaks, fixed line count); 1-4 = descriptive questions per sheet. */
export const descriptivePerPageOptions = [1, 2, 3, 4, 0] as const;
export const defaultDescriptivePerPage = 1;
export const maxFilledLines = 60;

export interface AnswerLayout {
  /** Print ruled lines under descriptive questions. When false, the space is left blank. */
  lines: boolean;
  /** Descriptive questions per sheet, or 0 for continuous layout. */
  perPage: number;
  /** Lines per question in continuous layout. */
  linesPerQuestion: number;
}

export const defaultAnswerLayout: AnswerLayout = { lines: true, perPage: defaultDescriptivePerPage, linesPerQuestion: startingAnswerLines };

export function perPageLabel(perPage: number): string {
  return perPage === 0 ? "Continuous (no page breaks)" : `${perPage} per sheet`;
}

/** Vertical distance between two ruled answer lines, in points. */
export function linePitch(fontSize: number, lineSpacing = 1): number {
  return Math.max(18, fontSize * 1.65) * lineSpacing;
}

/**
 * How many ruled lines fit in one question's share of a sheet. The estimate is conservative so a question
 * and its lines never spill onto the next page: the stem height is estimated from its length, and space is
 * reserved for the section heading on the first sheet of the section.
 */
export function fillAnswerLines(input: {
  pageSize: unknown; fontSize: number; margin: number; lineSpacing?: number; perPage: number;
  stemChars: number; headingLines?: number; footerReserve?: number;
}): number {
  const page = pageSizeOf(input.pageSize);
  const spacing = input.lineSpacing ?? 1;
  const usable = page.height - input.margin * 2 - (input.footerReserve ?? 24);
  const share = usable / Math.max(1, input.perPage);
  const contentWidth = page.width - input.margin * 2 - 20;
  const charsPerLine = Math.max(20, Math.floor(contentWidth / (input.fontSize * 0.52)));
  const textLine = input.fontSize * 1.4 * spacing;
  const stemHeight = (Math.ceil(Math.max(1, input.stemChars) / charsPerLine) + 0.6) * textLine;
  const headingHeight = (input.headingLines ?? 0) * textLine * 1.2;
  const lines = Math.floor(((share - stemHeight - headingHeight) * 0.9) / linePitch(input.fontSize, spacing));
  return Math.max(1, Math.min(maxFilledLines, lines));
}

/** Old papers stored only `answerLines`; treat them as continuous layout with that many lines. */
export function answerLayoutFrom(config: { answerLayout?: Partial<AnswerLayout> | null; answerLines?: number } | undefined, fallbackLines = startingAnswerLines): AnswerLayout {
  const stored = config?.answerLayout;
  if (stored) {
    const perPage = Number(stored.perPage);
    const lines = Number(stored.linesPerQuestion);
    return {
      lines: stored.lines !== false,
      perPage: Number.isInteger(perPage) && perPage >= 0 && perPage <= 4 ? perPage : defaultDescriptivePerPage,
      linesPerQuestion: Number.isInteger(lines) && lines >= 1 && lines <= maxAnswerLines ? lines : startingAnswerLines,
    };
  }
  const legacy = config?.answerLines;
  if (legacy === undefined) return { lines: fallbackLines > 0, perPage: 0, linesPerQuestion: fallbackLines || startingAnswerLines };
  return { lines: legacy > 0, perPage: 0, linesPerQuestion: legacy || startingAnswerLines };
}
