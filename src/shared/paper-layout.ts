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
