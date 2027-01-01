// Printed words on question papers and answer keys ("General instructions", "Class", "Maximum marks" ...).
// A template chooses a paper language, can switch individual labels to another language, and can replace
// any label with its own text. Papers can override the language. Shared by server and browser renderers.

export const labelKeys = [
  "generalInstructions", "class", "subject", "date", "time", "minutes", "maximumMarks", "marks", "set",
  "mcqSection", "descriptiveSection", "answerKey", "answer", "explanation", "note", "multipleCorrect", "ifWrong",
  "negativeMarking", "page", "examinerUse", "question", "maximum", "awarded", "total", "setSerial", "similarity",
] as const;
export type LabelKey = typeof labelKeys[number];
export type PaperLabels = Record<LabelKey, string>;

/** What each label is, for the template editor. Placeholders in braces are filled in when printing. */
export const labelDescriptions: Record<LabelKey, string> = {
  generalInstructions: "General instructions heading",
  class: "Class",
  subject: "Subject",
  date: "Date",
  time: "Time limit",
  minutes: "Minutes (after the time limit)",
  maximumMarks: "Maximum marks",
  marks: "Marks (after section totals)",
  set: "Set (before the set code)",
  mcqSection: "MCQ section heading ({letter} = section letter)",
  descriptiveSection: "Descriptive section heading ({letter} = section letter)",
  answerKey: "Answer key heading",
  answer: "Answer",
  explanation: "Explanation",
  note: "Note",
  multipleCorrect: "Multiple-answer hint on MCQs",
  ifWrong: "Negative marking hint (after the deduction)",
  negativeMarking: "Negative marking instruction",
  page: "Page numbers ({page} and {pages})",
  examinerUse: "Examiner box heading",
  question: "Examiner box: Question",
  maximum: "Examiner box: Maximum",
  awarded: "Examiner box: Awarded",
  total: "Examiner box: Total",
  setSerial: "Multiple-set papers: set number ({number} of {total})",
  similarity: "Multiple-set papers: similarity limit ({limit} = limit, {percent} = this set)",
};

export const labelLanguageOptions = [
  { value: "en", label: "English" },
  { value: "kn", label: "ಕನ್ನಡ (Kannada)" },
  { value: "hi", label: "हिन्दी (Hindi)" },
] as const;
export type LabelLanguage = typeof labelLanguageOptions[number]["value"];
export const defaultLabelLanguage: LabelLanguage = "en";
export const isLabelLanguage = (value: unknown): value is LabelLanguage =>
  typeof value === "string" && labelLanguageOptions.some((option) => option.value === value);

const english: PaperLabels = {
  generalInstructions: "General instructions",
  class: "Class",
  subject: "Subject",
  date: "Date",
  time: "Time",
  minutes: "minutes",
  maximumMarks: "Maximum marks",
  marks: "marks",
  set: "Set",
  mcqSection: "Section {letter} - Multiple Choice",
  descriptiveSection: "Section {letter} - Descriptive Questions",
  answerKey: "Answer Key - For Evaluator Use Only",
  answer: "Answer",
  explanation: "Explanation",
  note: "Note",
  multipleCorrect: "more than one option may be correct",
  ifWrong: "if wrong",
  negativeMarking: "Wrong answers lose the amount shown. Unanswered questions lose no marks.",
  page: "Page {page} of {pages}",
  examinerUse: "For examiner use only",
  question: "Question",
  maximum: "Maximum",
  awarded: "Awarded",
  total: "Total",
  setSerial: "Set no. {number} of {total}",
  similarity: "Max. similarity between sets: {limit}%",
};

const kannada: PaperLabels = {
  generalInstructions: "ಸಾಮಾನ್ಯ ಸೂಚನೆಗಳು",
  class: "ತರಗತಿ",
  subject: "ವಿಷಯ",
  date: "ದಿನಾಂಕ",
  time: "ಸಮಯ",
  minutes: "ನಿಮಿಷಗಳು",
  maximumMarks: "ಗರಿಷ್ಠ ಅಂಕಗಳು",
  marks: "ಅಂಕಗಳು",
  set: "ಸೆಟ್",
  mcqSection: "ವಿಭಾಗ {letter} - ಬಹು ಆಯ್ಕೆಯ ಪ್ರಶ್ನೆಗಳು",
  descriptiveSection: "ವಿಭಾಗ {letter} - ವಿವರಣಾತ್ಮಕ ಪ್ರಶ್ನೆಗಳು",
  answerKey: "ಉತ್ತರ ಸೂಚಿ - ಮೌಲ್ಯಮಾಪಕರ ಬಳಕೆಗೆ ಮಾತ್ರ",
  answer: "ಉತ್ತರ",
  explanation: "ವಿವರಣೆ",
  note: "ಟಿಪ್ಪಣಿ",
  multipleCorrect: "ಒಂದಕ್ಕಿಂತ ಹೆಚ್ಚು ಆಯ್ಕೆಗಳು ಸರಿಯಾಗಿರಬಹುದು",
  ifWrong: "ತಪ್ಪಾದರೆ",
  negativeMarking: "ತಪ್ಪು ಉತ್ತರಗಳಿಗೆ ತೋರಿಸಿದಷ್ಟು ಅಂಕಗಳನ್ನು ಕಳೆಯಲಾಗುತ್ತದೆ. ಉತ್ತರಿಸದ ಪ್ರಶ್ನೆಗಳಿಗೆ ಅಂಕ ಕಳೆಯುವುದಿಲ್ಲ.",
  page: "ಪುಟ {page} / {pages}",
  examinerUse: "ಪರೀಕ್ಷಕರ ಬಳಕೆಗೆ ಮಾತ್ರ",
  question: "ಪ್ರಶ್ನೆ",
  maximum: "ಗರಿಷ್ಠ",
  awarded: "ನೀಡಿದ ಅಂಕ",
  total: "ಒಟ್ಟು",
  setSerial: "ಸೆಟ್ ಸಂಖ್ಯೆ {number} / {total}",
  similarity: "ಸೆಟ್‌ಗಳ ನಡುವಿನ ಗರಿಷ್ಠ ಹೋಲಿಕೆ: {limit}%",
};

const hindi: PaperLabels = {
  generalInstructions: "सामान्य निर्देश",
  class: "कक्षा",
  subject: "विषय",
  date: "दिनांक",
  time: "समय",
  minutes: "मिनट",
  maximumMarks: "अधिकतम अंक",
  marks: "अंक",
  set: "सेट",
  mcqSection: "खंड {letter} - बहुविकल्पीय प्रश्न",
  descriptiveSection: "खंड {letter} - वर्णनात्मक प्रश्न",
  answerKey: "उत्तर कुंजी - केवल मूल्यांकनकर्ता के उपयोग हेतु",
  answer: "उत्तर",
  explanation: "व्याख्या",
  note: "टिप्पणी",
  multipleCorrect: "एक से अधिक विकल्प सही हो सकते हैं",
  ifWrong: "गलत होने पर",
  negativeMarking: "गलत उत्तर पर दर्शाए गए अंक काटे जाएँगे। अनुत्तरित प्रश्नों पर अंक नहीं काटे जाएँगे।",
  page: "पृष्ठ {page} / {pages}",
  examinerUse: "केवल परीक्षक के उपयोग हेतु",
  question: "प्रश्न",
  maximum: "अधिकतम",
  awarded: "प्राप्त अंक",
  total: "कुल",
  setSerial: "सेट संख्या {number} / {total}",
  similarity: "सेटों के बीच अधिकतम समानता: {limit}%",
};

export const builtinLabels: Record<LabelLanguage, PaperLabels> = { en: english, kn: kannada, hi: hindi };

/** Built-in default instructions per language. Used automatically when a template keeps the default text. */
export const builtinInstructions: Record<LabelLanguage, { general: string; mcq: string; descriptive: string }> = {
  en: {
    general: "1. Answer all questions.\n2. Write your name and roll number clearly.\n3. Marks are shown against each question.",
    mcq: "Choose the correct option. Where a question says so, more than one option may be correct.",
    descriptive: "Answer in your own words. Marks depend on accuracy and completeness.",
  },
  kn: {
    general: "1. ಎಲ್ಲಾ ಪ್ರಶ್ನೆಗಳಿಗೆ ಉತ್ತರಿಸಿ.\n2. ನಿಮ್ಮ ಹೆಸರು ಮತ್ತು ರೋಲ್ ಸಂಖ್ಯೆಯನ್ನು ಸ್ಪಷ್ಟವಾಗಿ ಬರೆಯಿರಿ.\n3. ಪ್ರತಿ ಪ್ರಶ್ನೆಯ ಎದುರು ಅಂಕಗಳನ್ನು ತೋರಿಸಲಾಗಿದೆ.",
    mcq: "ಸರಿಯಾದ ಆಯ್ಕೆಯನ್ನು ಆರಿಸಿ. ಪ್ರಶ್ನೆಯಲ್ಲಿ ತಿಳಿಸಿದ್ದರೆ ಒಂದಕ್ಕಿಂತ ಹೆಚ್ಚು ಆಯ್ಕೆಗಳು ಸರಿಯಾಗಿರಬಹುದು.",
    descriptive: "ನಿಮ್ಮ ಸ್ವಂತ ಮಾತುಗಳಲ್ಲಿ ಉತ್ತರಿಸಿ. ನಿಖರತೆ ಮತ್ತು ಸಂಪೂರ್ಣತೆಯ ಆಧಾರದ ಮೇಲೆ ಅಂಕಗಳನ್ನು ನೀಡಲಾಗುತ್ತದೆ.",
  },
  hi: {
    general: "1. सभी प्रश्नों के उत्तर दीजिए।\n2. अपना नाम और रोल नंबर स्पष्ट रूप से लिखिए।\n3. प्रत्येक प्रश्न के सामने अंक दर्शाए गए हैं।",
    mcq: "सही विकल्प चुनिए। जहाँ प्रश्न में उल्लेख हो, वहाँ एक से अधिक विकल्प सही हो सकते हैं।",
    descriptive: "अपने शब्दों में उत्तर दीजिए। अंक सटीकता और पूर्णता पर निर्भर करते हैं।",
  },
};

export type InstructionKind = keyof (typeof builtinInstructions)["en"];

/**
 * Resolves an instruction block to the target paper language when it still matches any built-in default.
 * Blank text stays blank (so unset instructions are skipped), and custom text is printed as typed.
 */
export function resolveInstructionText(text: string | undefined, kind: InstructionKind, language?: string): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "";
  const lang: LabelLanguage = isLabelLanguage(language) ? language : defaultLabelLanguage;
  const isBuiltin = (Object.values(builtinInstructions) as Array<Record<InstructionKind, string>>)
    .some((entry) => entry[kind].trim() === trimmed);
  return isBuiltin ? builtinInstructions[lang][kind] : trimmed;
}

const candidateFieldAliases: Array<{ canonical: string; labels: Record<LabelLanguage, string>; matches: string[] }> = [
  { canonical: "name", labels: { en: "Name", kn: "ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು", hi: "नाम" },
    matches: ["name", "student name", "student's name", "candidate name", "ಹೆಸರು", "ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು", "नाम"] },
  { canonical: "school", labels: { en: "School Name", kn: "ಶಾಲೆಯ ಹೆಸರು", hi: "विद्यालय का नाम" },
    matches: ["school", "school name", "school's name", "ಶಾಲೆ", "ಶಾಲೆಯ ಹೆಸರು", "विद्यालय", "विद्यालय का नाम", "स्कूल का नाम"] },
  { canonical: "roll", labels: { en: "Roll No", kn: "ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್)", hi: "रोल नंबर" },
    matches: ["roll no", "roll no.", "roll number", "ರೋಲ್ ಸಂಖ್ಯೆ", "ರೋಲ್ ನಂಬರ್", "ಕ್ರಮ ಸಂಖ್ಯೆ", "ಕ್ರಮ ಸಂಖ್ಯೆ (ರೋಲ್ ನಂಬರ್)", "रोल नंबर"] },
  { canonical: "parentMobile", labels: { en: "Parent's Mobile No", kn: "ಪೋಷಕರ ಮೊಬೈಲ್ ನಂಬರ್", hi: "अभिभावक का मोबाइल नंबर" },
    matches: ["parent's mobile no", "parent's mobile no.", "parent's mobile number", "parent mobile no", "parent mobile number", "parents mobile no",
      "parent's mobile", "parent mobile", "ಪೋಷಕರ ಮೊಬೈಲ್ ನಂಬರ್", "ಪೋಷಕರ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ", "अभिभावक का मोबाइल नंबर"] },
  { canonical: "class", labels: { en: "Class", kn: "ತರಗತಿ", hi: "कक्षा" }, matches: ["class", "ತರಗತಿ", "कक्षा"] },
  { canonical: "section", labels: { en: "Section", kn: "ವಿಭಾಗ", hi: "वर्ग" }, matches: ["section", "ವಿಭಾಗ", "वर्ग"] },
  { canonical: "subject", labels: { en: "Subject", kn: "ವಿಷಯ", hi: "विषय" }, matches: ["subject", "ವಿಷಯ", "विषय"] },
  { canonical: "date", labels: { en: "Date", kn: "ದಿನಾಂಕ", hi: "दिनांक" }, matches: ["date", "ದಿನಾಂಕ", "दिनांक"] },
  { canonical: "signature", labels: { en: "Signature", kn: "ಸಹಿ", hi: "हस्ताक्षर" }, matches: ["signature", "sign", "ಸಹಿ", "हस्ताक्षर"] },
  { canonical: "reg", labels: { en: "Reg No", kn: "ನೋಂದಣಿ ಸಂಖ್ಯೆ", hi: "पंजीकरण संख्या" }, matches: ["reg no", "reg no.", "reg. no", "registration no", "registration number", "ನೋಂದಣಿ ಸಂಖ್ಯೆ", "पंजीकरण संख्या"] },
];

/** Translates standard candidate fields (Name, Roll No, Class, Date, Signature...) into the paper language. */
export function resolveCandidateField(field: string, language?: string): string {
  const trimmed = field.trim();
  if (!trimmed) return "";
  const lang: LabelLanguage = isLabelLanguage(language) ? language : defaultLabelLanguage;
  const lower = trimmed.toLowerCase();
  const entry = candidateFieldAliases.find((item) => item.matches.includes(lower));
  return entry ? entry.labels[lang] : trimmed;
}

/** Section letters per language: A/B in English, ಎ/ಬಿ in Kannada, क/ख in Hindi. */
export const sectionLetters: Record<LabelLanguage, [string, string]> = { en: ["A", "B"], kn: ["ಎ", "ಬಿ"], hi: ["क", "ख"] };

export const maxLabelLength = 200;

export interface LabelSettings {
  labelLanguage?: string;
  /** Custom text per label. Empty or missing means the built-in text. */
  labels?: Partial<Record<LabelKey, string>>;
  /** Language per label, overriding the paper language for that label only. */
  labelLanguages?: Partial<Record<LabelKey, string>>;
}

/** Language used for one label: its own override, else the paper language, else English. */
export function labelLanguageFor(key: LabelKey, settings: LabelSettings, paperLanguage?: string): LabelLanguage {
  const own = settings.labelLanguages?.[key];
  if (isLabelLanguage(own)) return own;
  if (isLabelLanguage(paperLanguage)) return paperLanguage;
  return isLabelLanguage(settings.labelLanguage) ? settings.labelLanguage : defaultLabelLanguage;
}

/** Every label resolved to the text that will be printed. */
export function resolveLabels(settings: LabelSettings, paperLanguage?: string): PaperLabels {
  return Object.fromEntries(labelKeys.map((key) => {
    const custom = settings.labels?.[key]?.trim();
    return [key, custom || builtinLabels[labelLanguageFor(key, settings, paperLanguage)][key]];
  })) as PaperLabels;
}

/** Section letter in the language of that section heading. */
export function sectionLetter(index: 0 | 1, key: "mcqSection" | "descriptiveSection", settings: LabelSettings, paperLanguage?: string): string {
  return sectionLetters[labelLanguageFor(key, settings, paperLanguage)][index];
}

/** Replaces {name} placeholders. Unknown placeholders are left as they are. */
export function fillLabel(label: string, values: Record<string, string | number>): string {
  return label.replace(/\{(\w+)\}/g, (match, name: string) => Object.hasOwn(values, name) ? String(values[name]) : match);
}

/** Cleans stored label settings: drops unknown keys, unknown languages and blank text. */
export function normaliseLabelSettings(input: LabelSettings): Required<LabelSettings> {
  const labels: Partial<Record<LabelKey, string>> = {};
  const languages: Partial<Record<LabelKey, string>> = {};
  for (const key of labelKeys) {
    const text = input.labels?.[key];
    if (typeof text === "string" && text.trim()) labels[key] = text.trim().slice(0, maxLabelLength);
    const language = input.labelLanguages?.[key];
    if (isLabelLanguage(language)) languages[key] = language;
  }
  return {
    labelLanguage: isLabelLanguage(input.labelLanguage) ? input.labelLanguage : defaultLabelLanguage,
    labels, labelLanguages: languages,
  };
}
