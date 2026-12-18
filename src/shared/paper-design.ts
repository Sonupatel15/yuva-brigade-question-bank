// Visual design options for paper templates. Shared by the server (validation, render model)
// and the browser renderers (preview, PDF, DOCX) so all outputs look the same.

export const designChoices = {
  fontFamily: ["serif", "sans"],
  lineSpacing: ["1", "1.15", "1.5"],
  margins: ["narrow", "normal", "wide"],
  pageBorder: ["none", "single", "double"],
  headerAlign: ["centre", "left"],
  sectionStyle: ["plain", "underline", "band", "boxed"],
  numbering: ["dot", "q", "paren"],
  optionLabels: ["upper", "lower", "roman", "number"],
  answerLineStyle: ["solid", "dotted", "box"],
  candidateStyle: ["lines", "table"],
} as const;

type Choice<K extends keyof typeof designChoices> = (typeof designChoices)[K][number];

export interface TemplateDesign {
  preset: string;
  fontFamily: Choice<"fontFamily">;
  accentColor: string;
  lineSpacing: Choice<"lineSpacing">;
  margins: Choice<"margins">;
  pageBorder: Choice<"pageBorder">;
  headerAlign: Choice<"headerAlign">;
  sectionStyle: Choice<"sectionStyle">;
  numbering: Choice<"numbering">;
  optionLabels: Choice<"optionLabels">;
  answerLineStyle: Choice<"answerLineStyle">;
  candidateStyle: Choice<"candidateStyle">;
  examinerBox: boolean;
}

/** Matches the look the platform had before design options existed. */
export const defaultDesign: TemplateDesign = {
  preset: "classic", fontFamily: "serif", accentColor: "#111111", lineSpacing: "1", margins: "normal",
  pageBorder: "none", headerAlign: "centre", sectionStyle: "underline", numbering: "dot", optionLabels: "upper",
  answerLineStyle: "solid", candidateStyle: "lines", examinerBox: false,
};

export const designPresets: Array<{ id: string; name: string; description: string; design: Omit<TemplateDesign, "preset"> }> = [
  { id: "classic", name: "Classic Board Exam", description: "Serif type, underlined sections, ruled lines.",
    design: { ...defaultDesign } },
  { id: "modern", name: "Modern", description: "Sans type, blue shaded section bands, Q1 numbering.",
    design: { ...defaultDesign, fontFamily: "sans", accentColor: "#1f4e9c", lineSpacing: "1.15", sectionStyle: "band", numbering: "q", candidateStyle: "table" } },
  { id: "minimal", name: "Minimal", description: "Sans type, plain headings, dotted lines, narrow margins.",
    design: { ...defaultDesign, fontFamily: "sans", accentColor: "#333333", margins: "narrow", sectionStyle: "plain", answerLineStyle: "dotted" } },
  { id: "formal", name: "Formal Academic", description: "Double page border, boxed sections, examiner box.",
    design: { ...defaultDesign, lineSpacing: "1.15", margins: "wide", pageBorder: "double", sectionStyle: "boxed", numbering: "paren", optionLabels: "lower", candidateStyle: "table", examinerBox: true } },
  { id: "yuva", name: "Yuva Brigade", description: "Saffron accent, single border, shaded bands.",
    design: { ...defaultDesign, fontFamily: "sans", accentColor: "#c2410c", pageBorder: "single", sectionStyle: "band", candidateStyle: "table" } },
];

const hex = /^#[0-9a-fA-F]{6}$/;

/** Accepts any partial or unknown input and returns a complete, valid design. */
export function normaliseDesign(input: unknown): TemplateDesign {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = <K extends keyof typeof designChoices>(key: K): Choice<K> => {
    const value = String(raw[key] ?? "");
    return (designChoices[key] as readonly string[]).includes(value) ? value as Choice<K> : defaultDesign[key] as Choice<K>;
  };
  return {
    preset: typeof raw.preset === "string" && raw.preset.length <= 40 ? raw.preset : defaultDesign.preset,
    fontFamily: pick("fontFamily"),
    accentColor: typeof raw.accentColor === "string" && hex.test(raw.accentColor) ? raw.accentColor.toLowerCase() : defaultDesign.accentColor,
    lineSpacing: pick("lineSpacing"), margins: pick("margins"), pageBorder: pick("pageBorder"), headerAlign: pick("headerAlign"),
    sectionStyle: pick("sectionStyle"), numbering: pick("numbering"), optionLabels: pick("optionLabels"),
    answerLineStyle: pick("answerLineStyle"), candidateStyle: pick("candidateStyle"), examinerBox: raw.examinerBox === true,
  };
}

export function formatNumber(n: number, style: TemplateDesign["numbering"] = "dot"): string {
  return style === "q" ? `Q${n}.` : style === "paren" ? `(${n})` : `${n}.`;
}

const roman = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii"];
export function formatOptionLabel(index: number, style: TemplateDesign["optionLabels"] = "upper"): string {
  if (style === "lower") return String.fromCharCode(97 + index);
  if (style === "roman") return roman[index] ?? String(index + 1);
  if (style === "number") return String(index + 1);
  return String.fromCharCode(65 + index);
}

/** Page margins in PDF points (1/72 inch). */
export function marginPoints(margins: TemplateDesign["margins"] = "normal"): number {
  return margins === "narrow" ? 36 : margins === "wide" ? 64 : 50;
}

export function lineSpacingFactor(spacing: TemplateDesign["lineSpacing"] = "1"): number {
  return Number(spacing) || 1;
}

/** "#c2410c" -> "C2410C" for DOCX colour attributes. */
export const docxColor = (color: string) => color.replace("#", "").toUpperCase();
