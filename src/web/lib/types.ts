// Types mirroring the API responses (src/server). Keep in sync with
// packages/api-contract/openapi.yaml.


import type { AnswerLayout, OptionLayout, PageSize, PaperDisplay, QuestionBreak } from "../../shared/paper-layout";
import type { LabelKey, LabelLanguage, PaperLabels } from "../../shared/paper-labels";
import type { TemplateDesign } from "../../shared/paper-design";
import type { MultiSetConfig } from "../../shared/paper-combinations";

export type Inclusion = "must_include" | "preferred" | "optional";
import type { ArtworkSettings, PaperWatermark } from "../../shared/paper-branding";

export type Role = "admin" | "setter" | "student";

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  status: string;
  rollNumber?: string | null;
  mustChangePassword: boolean;
  emailVerified: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
  deletedAt?: string | null;
  permissions?: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor?: string;
  total?: number;
}

export interface Option {
  text: string;
  correct: boolean;
}

export interface TagRef {
  id: string;
  name: string;
}

export interface Question {
  language: string;
  id: string;
  type: "mcq_single" | "mcq_multi" | "descriptive";
  stem: string;
  options?: Option[];
  modelAnswer?: string;
  explanation?: string;
  notes?: string;
  marks: number;
  negativeMark: number;
  difficulty: number;
  subjectId: string | null;
  subjectName: string | null;
  topicId: string | null;
  topicName: string | null;
  subjects: string[];
  topics: string[];
  tags: TagRef[];
  untagged: boolean;
  status: "active" | "draft";
  scoringMode: "all_or_nothing" | "partial";
  inclusion: Inclusion;
  source?: string;
  usageCount: number;
  lastUsedAt?: string | null;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  updatedAt: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
  version: number;
  usedInPapers?: number;
}

export interface TaxonomyItem {
  id: string;
  name: string;
  subjectId?: string | null;
  questionCount: number;
}

export interface Taxonomy {
  subjects: TaxonomyItem[];
  topics: TaxonomyItem[];
  tags: TaxonomyItem[];
  untaggedCount: number;
}

export interface RowError {
  sheet: string;
  row: number;
  slNo?: string;
  column: string;
  message: string;
}

export interface ImportRowResult {
  sheet: "mcq" | "descriptive";
  row: number;
  slNo?: string;
  status: string;
  stem?: string;
  language?: string;
  detectedLanguage?: boolean;
  languageReview?: string;
  existingId?: string;
  inFileRow?: number;
  errors?: RowError[];
  conflict?: { existingAnswer: string; fileAnswer: string };
  questionId?: string;
}

export interface ImportBatch {
  id: string;
  fileName: string;
  fileSha256: string;
  status: string;
  totalRows: number;
  insertedRows: number;
  duplicateRows: number;
  invalidRows: number;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  rows?: ImportRowResult[];
  summary?: Record<string, number>;
}

export interface PaperDetails {
  title: string;
  examName: string;
  className: string;
  subject: string;
  date: string;
  durationMinutes: number;
  instructions: string;
  mcqInstructions?: string;
  descriptiveInstructions?: string;
  footerText?: string;
  /** Overrides the template's label language for this paper. */
  labelLanguage?: LabelLanguage;
  /** Overrides the template's page-break rule for this paper. */
  questionBreak?: QuestionBreak;
  /** Overrides the template's MCQ option layout for this paper. */
  optionLayout?: OptionLayout;
  /** Overrides the template's "marks after each question" option on the question paper. */
  showMarks?: boolean;
  /** Overrides the template's "show set number" option for this paper. */
  showSetNumber?: boolean;
}

export interface PaperItem {
  language: string;
  id: string;
  questionId: string;
  questionVersionNo: number;
  section: "mcq" | "descriptive";
  position: number;
  type: string;
  stem: string;
  options?: Option[];
  modelAnswer?: string;
  explanation?: string;
  notes?: string;
  marks: number;
  negativeMark: number;
  difficulty: number;
  isPinned: boolean;
  isEdited: boolean;
  answerLines: number;
}

export interface RoomRef {
  id: string;
  code: string;
  title: string;
  status: string;
}

export interface StaffAccess {
  canShare?: boolean;
  canEdit?: boolean;
  canGrade?: boolean;
}

export interface PaperVersionSummary {
  versionNo: number;
  summary: string;
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
  totalMarks: number;
  mcqCount: number;
  descriptiveCount: number;
  sets: string[];
}

export interface Paper extends StaffAccess {
  id: string;
  publicId: string;
  title: string;
  details: PaperDetails;
  templateId: string;
  answerLines?: number;
  answerLayout?: AnswerLayout;
  pageSize?: PageSize;
  selectionMode: "auto" | "manual" | "mixed";
  config?: {
    sets?: number;
    shuffleQuestions?: boolean;
    shuffleOptions?: boolean;
    negativeMarkMode?: "absolute" | "percentage";
    negativeMarkOverride?: number;
    /** Present on papers made with multiple-set generation: every set has its own combination of questions. */
    multiSet?: MultiSetConfig;
  };
  negativeMarkOverride?: number;
  seed: number;
  status: "draft" | "kept" | "finalised";
  revision: number;
  parentPaperId?: string | null;
  totalMarks: number;
  mcqCount: number;
  descriptiveCount: number;
  level?: number;
  generationNotes: string[];
  keptAt?: string | null;
  finalisedAt?: string | null;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  updatedAt: string;
  version: number;
  items?: PaperItem[];
  sets: string[];
  rooms: RoomRef[];
  exportCount: number;
}

export interface Availability {
  mcq: number[];
  descriptive: number[];
  inclusion?: Record<"mcq" | "descriptive", Record<Inclusion, number>>;
}

export interface TemplateSettings {
  artwork: ArtworkSettings;
  display: PaperDisplay;
  letterhead: "standard" | "yuva-brigade";
  institution: string;
  address: string;
  headerLines: string[];
  logoLeftPosition: string;
  logoRightPosition: string;
  logoScale?: number;
  instructions: string;
  sectionAInstructions: string;
  sectionBInstructions: string;
  footer: string;
  pageNumbers: boolean;
  pageSize: PageSize;
  fontSize: number;
  optionLayout: OptionLayout;
  showMarks: boolean;
  candidateFields: string[];
  answerLines: number;
  design: TemplateDesign;
  showExplanationsInKey: boolean;
  showNotesInKey: boolean;
  labelLanguage: LabelLanguage;
  labels: Partial<Record<LabelKey, string>>;
  labelLanguages: Partial<Record<LabelKey, LabelLanguage>>;
  questionBreak: QuestionBreak;
}

export interface Template extends StaffAccess {
  adminCreated: boolean;
  createdBy: string;
  isPersonalDefault: boolean;
  id: string;
  name: string;
  isDefault: boolean;
  hasLogo: { left: boolean; right: boolean };
  logoUrls: { left: string | null; right: string | null };
  footerArtworkUrl: string | null;
  settings: TemplateSettings;
  updatedAt: string;
  version: number;
}

export interface RenderItem {
  number: number;
  text: string;
  marks: number;
  negativeMark?: number;
  multi?: boolean;
  options?: Array<{ label: string; text: string }>;
  /** Options per row (1 = one per line). Older models lack it; then the template's optionLayout decides. */
  optionColumns?: number;
  answerLines?: number;
  /** Blank answer space, in line heights, when lines are switched off. */
  answerSpace?: number;
  /** Start this question on a new sheet. */
  pageBreakBefore?: boolean;
  answer?: { labels?: string[]; text: string; explanation?: string; notes?: string };
}

export interface RenderModel {
  kind: "question_paper" | "answer_key";
  setCode: string;
  publicId: string;
  template: {
    logos: Array<{ url: string; position: string }>;
    logoScale?: number;
    footerArtwork?: string;
    watermarks?: PaperWatermark[];
    letterhead?: string;
    display?: PaperDisplay;
    institution: string;
    address: string;
    headerLines: string[];
    instructions: string;
    footer: string;
    pageNumbers: boolean;
    pageSize: string;
    fontSize: number;
    optionLayout: string;
    showMarks: boolean;
    candidateFields: string[];
    design?: TemplateDesign;
    /** Printed words, already resolved to the paper language. Older models may lack them. */
    labels?: PaperLabels;
    labelLanguage?: string;
    questionBreak?: QuestionBreak;
  };
  paper: { title: string; exam: string; class: string; subject: string; date: string; durationMinutes: number; totalMarks: number; instructions: string };
  /** Multiple-set papers: optional lines such as "Set no. 2 of 500", already in the paper language. */
  setInfo?: string[];
  sections: Array<{ key: string; title: string; instructions: string; totalMarks: number; items: RenderItem[] }>;
}

export interface RoomCounts {
  joined: number;
  writing: number;
  submitted: number;
  graded: number;
  awaitingGrading?: number;
  tabSwitches: number;
}

export interface Room extends StaffAccess {
  paperSets?: string[];
  id: string;
  paperId: string;
  paperPublicId: string;
  paperTitle: string;
  code: string;
  title: string;
  status: string;
  opensAt: string | null;
  closesAt: string | null;
  durationMinutes: number | null;
  openedAt: string | null;
  closedAt: string | null;
  accessMode: "guest_allowed" | "login_required";
  setMode: "single" | "random";
  setCode: string | null;
  maxAttempts: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  negativeMark: number;
  useQuestionDeductions: boolean;
  resultsVisibility: "immediate" | "after_close" | "never";
  showCorrectAnswers: boolean;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  version: number;
  counts: RoomCounts;
  serverTime: string;
}

export interface JoinInfo {
  code: string;
  title: string;
  status: string;
  opensAt: string | null;
  closesAt: string | null;
  durationMinutes: number | null;
  accessMode: string;
  questionCount: number;
  totalMarks: number;
  negativeMark: number;
  hasQuestionDeductions: boolean;
  serverTime: string;
  existingAttemptId?: string;
  attemptsUsed: number;
  maxAttempts: number;
  turnstileSiteKey?: string;
}

export interface StudentQuestion {
  itemId: string;
  number: number;
  section: "mcq" | "descriptive";
  multi: boolean;
  stem: string;
  marks: number;
  negativeMark: number;
  options?: Array<{ value: number; label: string; text: string }>;
}

export interface AnswerValue {
  sel?: number[];
  text?: string;
}

export interface QuestionResult {
  itemId: string;
  awarded: number;
  max: number;
  correct?: boolean;
  correctValues?: number[];
  modelAnswer?: string;
  explanation?: string;
  feedback?: string;
}

export interface Attempt {
  id: string;
  status: string;
  guest: boolean;
  roomCode: string;
  roomTitle: string;
  roomStatus: string;
  serverTime: string;
  startedAt: string;
  deadlineAt: string | null;
  durationMinutes: number | null;
  submittedAt: string | null;
  negativeMark: number;
  maxScore: number;
  questions: StudentQuestion[];
  answers: Record<string, AnswerValue>;
  resultsVisibility: string;
  result?: {
    status: string;
    mcqScore: number;
    descriptiveScore: number;
    totalScore: number;
    maxScore: number;
    pendingGrading: boolean;
    questions: QuestionResult[];
  };
}

export interface Settings {
  difficultyTable: Record<string, number[]>;
  selfRegistrationEnabled: boolean;
  draftRetentionDays: number;
  purgeEnabled: boolean;
  purgeAfterDays: number;
  readOnly: boolean;
  mailMode: string;
  appEnv: string;
  writesToday: number;
  writeLimit: number;
  writeWarning: boolean;
}

export interface PublicConfig {
  selfRegistrationEnabled: boolean;
  turnstileSiteKey: string;
  appEnv: string;
  devMailbox: boolean;
  passwordMin: number;
  passwordMax: number;
  difficultyTable?: Record<string, number[]>;
}
