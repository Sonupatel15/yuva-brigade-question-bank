import { useEffect, useMemo, useState } from "react";
import { paperBranding } from "../../../shared/paper-branding";
import { labelLanguageOptions, type LabelLanguage } from "../../../shared/paper-labels";
import {
  defaultAnswerLayout, maxPaperFooterLength, optionLayoutOptions, pageSizeNames, pageSizes, questionBreakOptions, startingAnswerLines,
  type OptionLayout, type PageSize, type QuestionBreak,
} from "../../../shared/paper-layout";
import { maxDistinctSets, maxPaperSets, setCode, setLimitExplanation } from "../../../shared/paper-sets";
import {
  allowedCommon, combinationLimitExplanation, combinationUpperBound, defaultMaxSimilarity, maxCombinationSets, maxMultiSets, type CombinationPlan,
} from "../../../shared/paper-combinations";
import { Badge, Button, Check, Difficulty, Field, FormError, HelpTip, PageHead, Pagination, Segmented, SelectField, TextField, useUi } from "../../components/ui";
import { ApiError, errorMessage, get, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { difficultyLabel, fmtMarks } from "../../lib/format";
import { useDebounced, useListPage } from "../../lib/hooks";
import { Link, navigate } from "../../lib/router";
import { useTaxonomy } from "../../lib/taxonomy";
import type { Availability, Paper, PaperDetails, Question, Template } from "../../lib/types";
import { QuestionPicker } from "../questions/QuestionPicker";
import { FilterChecks, LanguageFilter } from "../questions/filters";
import { ShareAfterSave } from "../admin/Sharing";
import { AnswerSpaceFields, answerSpaceError, answerSpacePayload, answerSpaceSummary, type AnswerSpaceDraft } from "./AnswerLineFields";

const DEFAULT_TABLE: Record<string, number[]> = {
  "1": [50, 30, 15, 5, 0], "2": [30, 35, 20, 10, 5], "3": [10, 20, 40, 20, 10], "4": [5, 10, 20, 35, 30], "5": [0, 5, 15, 30, 50],
};

/** Largest-remainder split, identical to the server (spec 14.2). */
export function distribute(n: number, pct: number[]): number[] {
  const total = pct.reduce((a, b) => a + b, 0);
  if (n <= 0 || total === 0) return [0, 0, 0, 0, 0];
  const exact = pct.map((p) => (n * p) / total);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => ({ i, f: e - Math.floor(e) })).sort((a, b) => b.f - a.f);
  let k = 0;
  while (out.reduce((a, b) => a + b, 0) < n) out[order[k++ % 5].i]++;
  return out;
}

interface Filters {
  languages: string[];
  includeSubjectIds: string[];
  excludeSubjectIds: string[];
  includeTopicIds: string[];
  excludeTopicIds: string[];
  includeTagIds: string[];
  excludeTagIds: string[];
  includeUntagged: boolean;
}

interface Config {
  selectionMode: "auto" | "manual" | "mixed";
  mcqCount: number;
  descriptiveCount: number;
  difficultyMode: "level" | "custom";
  level: number;
  custom: { mcq: Record<string, number>; descriptive: Record<string, number> };
  filters: Filters;
  marksOverride: { mcq: string; descriptive: string };
  useMarksOverride: boolean;
  useNegativeMarking: boolean;
  negativeMarkMode: "absolute" | "percentage" | "question";
  negativeMarkOverride: string;
  answerSpace: AnswerSpaceDraft;
  pageSize: PageSize | "";
  useInclusion: boolean;
  inclusionPercent: string;
  /** Use separate must-include shares for the MCQ and descriptive sections. */
  inclusionSeparate: boolean;
  inclusionMcqPercent: string;
  inclusionDescriptivePercent: string;
  sets: number;
  /** Multiple-set generation only: questions per set, similarity limit and what to print. */
  multi: { mcqPerSet: number; descriptivePerSet: number; maxSimilarity: number; printSetSerial: boolean; printSimilarity: boolean };
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  order: "difficulty" | "random" | "as_picked";
  templateId: string;
  details: PaperDetails;
}

type Blueprint = { id: string; name: string; config: Partial<Omit<Config, "marksOverride">> & {
  marksOverride?: { mcq: string | number; descriptive: string | number };
  /** Blueprints saved before answer layouts existed. */
  includeAnswerLines?: boolean;
  answerLines?: string;
} };

const initial: Config = {
  selectionMode: "auto",
  mcqCount: 20,
  descriptiveCount: 0,
  difficultyMode: "level",
  level: 3,
  custom: { mcq: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 }, descriptive: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 } },
  filters: { languages: [], includeSubjectIds: [], excludeSubjectIds: [], includeTopicIds: [], excludeTopicIds: [], includeTagIds: [], excludeTagIds: [], includeUntagged: true },
  marksOverride: { mcq: "1", descriptive: "5" },
  useMarksOverride: false,
  useNegativeMarking: false,
  negativeMarkMode: "absolute",
  negativeMarkOverride: "0",
  answerSpace: { lines: defaultAnswerLayout.lines, perPage: defaultAnswerLayout.perPage, linesPerQuestion: String(startingAnswerLines), fillPage: true },
  pageSize: "",
  useInclusion: false,
  inclusionPercent: "30",
  inclusionSeparate: false,
  inclusionMcqPercent: "30",
  inclusionDescriptivePercent: "30",
  sets: 1,
  multi: { mcqPerSet: 20, descriptivePerSet: 0, maxSimilarity: defaultMaxSimilarity, printSetSerial: false, printSimilarity: false },
  shuffleQuestions: true,
  shuffleOptions: true,
  order: "difficulty",
  templateId: "",
  details: { title: "", examName: "", className: "", subject: "", date: "", durationMinutes: 60, instructions: "" },
};

/** Multiple-set generation starts with a pool three times the size of each set. */
const initialMulti: Config = { ...initial, mcqCount: 60, sets: 10 };

const STEPS = ["Details", "Composition", "Scope", "Selection", "Review"] as const;
const setRange = (count: number): string => count <= 1 ? "Set A" : `Sets A to ${setCode(count - 1)}`;
const validAmount = (value: number, max: number): boolean =>
  Number.isFinite(value) && value >= 0 && value <= max && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;

function MultiPick({ label, items, value, onChange }: { label: string; items: Array<{ id: string; name: string; context?: string }>; value: string[]; onChange: (v: string[]) => void }): JSX.Element {
  return (
    <FilterChecks label={label} options={items.map((i) => ({ id: i.id, label: i.name, context: i.context }))} selected={value} onChange={onChange}
      emptyLabel={label.startsWith("Exclude") ? "None" : "All"} />
  );
}

/**
 * Five-step paper wizard: details, composition, scope, selection, review (Appendix C.3).
 * With `multiSet`, the questions chosen form a pool and every set gets its own combination of them, with a limit on
 * how many questions any two sets may share. Everything else (template, marking, shuffling, scope) works the same.
 */
export function PaperWizard({ multiSet = false }: { multiSet?: boolean }): JSX.Element {
  const [shareAfterSave, setShareAfterSave] = useState(true);
  const { config: pub } = useAuth();
  const tax = useTaxonomy();
  const [step, setStep] = useState(0);
  const [quickReview, setQuickReview] = useState(false);
  const [c, setC] = useState<Config>(multiSet ? initialMulti : initial);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [avail, setAvail] = useState<Availability | null>(null);
  const [pinned, setPinned] = useState<Map<string, Question>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [blueprints, setBlueprints] = useState<Blueprint[]>([]);
  const { toast } = useUi();
  const table = pub?.difficultyTable ?? DEFAULT_TABLE;

  useEffect(() => {
    get<Template[]>("/templates").then((t) => {
      setTemplates(t);
      setC((cur) => ({ ...cur, templateId: cur.templateId || t.find((x) => x.isPersonalDefault)?.id || t.find((x) => x.isDefault)?.id || t[0]?.id || "" }));
    }).catch((e: unknown) => toast(errorMessage(e), { tone: "error" }));
    get<Blueprint[]>("/blueprints").then(setBlueprints).catch((e: unknown) => toast(errorMessage(e), { tone: "error" }));
    const fromPaper = new URLSearchParams(window.location.search).get("questions");
    if (fromPaper) setC((cur) => ({ ...cur, selectionMode: "manual" }));
  }, [toast]);
  const filters = useDebounced(c.filters, 250);
  useEffect(() => {
    let active = true;
    post<Availability>("/questions/availability", { filters }).then((result) => {
      if (active) setAvail(result);
    }).catch((e: unknown) => {
      if (active) {
        setAvail(null);
        toast(errorMessage(e), { tone: "error" });
      }
    });
    return () => { active = false; };
  }, [filters, toast]);

  const set = (p: Partial<Config>): void => setC((cur) => ({ ...cur, ...p }));
  const setD = (p: Partial<PaperDetails>): void => setC((cur) => ({ ...cur, details: { ...cur.details, ...p } }));
  const setF = (p: Partial<Filters>): void => setC((cur) => ({ ...cur, filters: { ...cur.filters, ...p } }));
  const pinnedList = Array.from(pinned.values());
  const pinnedPageSize = 10;
  const pinnedPage = useListPage(pinnedList, pinnedPageSize);
  const pinnedMCQ = pinnedList.filter((q) => q.type !== "descriptive");
  const pinnedDesc = pinnedList.filter((q) => q.type === "descriptive");
  const targets = (count: number, kind: "mcq" | "descriptive"): number[] =>
    c.difficultyMode === "custom" ? [1, 2, 3, 4, 5].map((d) => c.custom[kind][String(d)] ?? 0) : distribute(count, table[String(c.level)] ?? DEFAULT_TABLE["3"]);
  const tMCQ = targets(c.mcqCount, "mcq");
  const tDesc = targets(c.descriptiveCount, "descriptive");
  const mcqMarks = c.useMarksOverride ? Number(c.marksOverride.mcq) : 0;
  const descMarks = c.useMarksOverride ? Number(c.marksOverride.descriptive) : 0;
  const mcqCount = c.selectionMode === "manual" ? pinnedMCQ.length : c.mcqCount;
  const knownMinMarks = mcqMarks > 0 && mcqCount > 0 ? mcqMarks
    : c.selectionMode !== "auto" && pinnedMCQ.length > 0 ? Math.min(...pinnedMCQ.map((q) => q.marks)) : undefined;
  const deductionAmount = Number(c.negativeMarkOverride);
  const hasDeductionOverride = c.useNegativeMarking && c.negativeMarkMode !== "question";
  const marksError = "Enter marks from 0 to 1,000 with at most two decimal places.";
  const invalidMCQMarks = c.useMarksOverride && (!c.marksOverride.mcq.trim() || !validAmount(mcqMarks, 1000));
  const invalidDescMarks = c.useMarksOverride && (!c.marksOverride.descriptive.trim() || !validAmount(descMarks, 1000));
  const deductionError = !hasDeductionOverride ? undefined
    : !c.negativeMarkOverride.trim() || !validAmount(deductionAmount, 100) ? "Enter a value from 0 to 100 with at most two decimal places."
      : c.negativeMarkMode === "absolute" && knownMinMarks !== undefined && deductionAmount > knownMinMarks
        ? `The deduction cannot exceed ${fmtMarks(knownMinMarks)} marks, the lowest known marks per MCQ.` : undefined;
  const markingError = invalidMCQMarks || invalidDescMarks ? marksError : deductionError;
  const lineError = answerSpaceError(c.answerSpace);
  const inclusionPercent = Number(c.inclusionPercent);
  const inclusionMcqPercent = Number(c.inclusionMcqPercent);
  const inclusionDescriptivePercent = Number(c.inclusionDescriptivePercent);
  const percentError = (value: string): string | undefined => !/^\d+$/.test(value.trim()) || Number(value) < 1 || Number(value) > 100
    ? "Enter a whole percentage from 1 to 100." : undefined;
  const inclusionSharedError = c.useInclusion && !c.inclusionSeparate ? percentError(c.inclusionPercent) : undefined;
  const inclusionMcqError = c.useInclusion && c.inclusionSeparate ? percentError(c.inclusionMcqPercent) : undefined;
  const inclusionDescriptiveError = c.useInclusion && c.inclusionSeparate ? percentError(c.inclusionDescriptivePercent) : undefined;
  const inclusionError = inclusionSharedError ?? inclusionMcqError ?? inclusionDescriptiveError;
  const selectedTemplate = templates.find((t) => t.id === c.templateId);
  const effectivePageSize: PageSize = c.pageSize || selectedTemplate?.settings.pageSize || "A4";
  const templateLanguage = labelLanguageOptions.find((o) => o.value === (selectedTemplate?.settings.labelLanguage ?? "en"))?.label ?? "English";
  const templateBreak: QuestionBreak = selectedTemplate?.settings.questionBreak ?? "keep";
  const templateOptionLayout: OptionLayout = selectedTemplate?.settings.optionLayout ?? "vertical";
  const showSetNumber = c.details.showSetNumber ?? selectedTemplate?.settings.display.set === true;
  const showMarks = c.details.showMarks ?? selectedTemplate?.settings.showMarks !== false;
  const hasFooterArtwork = !!selectedTemplate && !!paperBranding(selectedTemplate).footerArtwork;
  // The set limit counts question orders only: MCQs! x descriptive! (option order is not counted).
  const plannedMCQ = c.selectionMode === "manual" ? pinnedMCQ.length : c.mcqCount;
  const plannedDesc = c.selectionMode === "manual" ? pinnedDesc.length : c.descriptiveCount;
  const countsKnown = c.selectionMode !== "manual" || pinned.size > 0;
  // Multiple sets: the same planner as the server, so the limit shown here is exactly what generation accepts.
  const plan: CombinationPlan = useDebounced(useMemo(() => ({
    mcqPool: plannedMCQ, descriptivePool: plannedDesc, mcqPerSet: c.multi.mcqPerSet,
    descriptivePerSet: c.multi.descriptivePerSet, maxSimilarity: c.multi.maxSimilarity,
  }), [plannedMCQ, plannedDesc, c.multi.mcqPerSet, c.multi.descriptivePerSet, c.multi.maxSimilarity]), 300);
  const combinationMax = useMemo(() => multiSet && countsKnown ? maxCombinationSets(plan) : maxMultiSets, [multiSet, countsKnown, plan]);
  const perSet = c.multi.mcqPerSet + c.multi.descriptivePerSet;
  const multiError = !multiSet ? undefined
    : !Number.isInteger(c.multi.maxSimilarity) || c.multi.maxSimilarity < 0 || c.multi.maxSimilarity > 100 ? "Enter a whole similarity percentage from 0 to 100."
      : perSet === 0 ? "Each set needs at least one question."
        : countsKnown && (c.multi.mcqPerSet > plannedMCQ || c.multi.descriptivePerSet > plannedDesc)
          ? `Questions per set cannot exceed the pool (${plannedMCQ} MCQs, ${plannedDesc} descriptive).` : undefined;
  const setLimit = multiSet ? combinationMax : countsKnown ? maxDistinctSets(plannedMCQ, plannedDesc) : maxPaperSets;
  const setsError = multiError ?? (!Number.isInteger(c.sets) || c.sets < 1 ? `Enter a whole number from 1 to ${Math.max(1, setLimit)}.`
    : c.sets > setLimit ? multiSet
      ? `${setLimit ? `At most ${setLimit} set${setLimit === 1 ? "" : "s"}. ` : ""}${combinationLimitExplanation(plan, setLimit)}`
      : `At most ${setLimit} set${setLimit === 1 ? "" : "s"}. ${setLimitExplanation(plannedMCQ, plannedDesc)}` : undefined);
  const setMultiField = (p: Partial<Config["multi"]>): void => setC((cur) => ({ ...cur, multi: { ...cur.multi, ...p } }));
  const mustAvailable = avail?.inclusion ? { mcq: avail.inclusion.mcq.must_include, descriptive: avail.inclusion.descriptive.must_include,
    preferredMcq: avail.inclusion.mcq.preferred, preferredDescriptive: avail.inclusion.descriptive.preferred } : undefined;
  const deductionSummary = !c.useNegativeMarking ? "Off (0 marks)"
    : c.negativeMarkMode === "question" ? "Use the question bank’s deductions"
      : c.negativeMarkMode === "percentage" ? `${fmtMarks(deductionAmount)}% of each MCQ’s marks`
        : `${fmtMarks(deductionAmount)} ${deductionAmount === 1 ? "mark" : "marks"} per wrong MCQ`;
  const deductionAtFixedMarks = Math.round(Math.round(mcqMarks * 100) * Math.round(deductionAmount * 100) / 10000) / 100;
  const totalMarksEstimate = c.selectionMode === "manual"
    ? pinnedList.reduce((s, q) => s + ((q.type === "descriptive" ? descMarks : mcqMarks) || q.marks), 0)
    : (c.mcqCount === 0 || mcqMarks > 0) && (c.descriptiveCount === 0 || descMarks > 0)
      ? c.mcqCount * mcqMarks + c.descriptiveCount * descMarks : undefined;
  const topics = tax?.topics.map((topic) => {
    const subject = tax.subjects.find((s) => s.id === topic.subjectId);
    return { ...topic, context: subject?.name };
  }) ?? [];

  const togglePin = (q: Question): void => {
    const m = new Map(pinned);
    if (m.has(q.id)) m.delete(q.id);
    else m.set(q.id, q);
    setPinned(m);
  };
  const movePin = (id: string, dir: -1 | 1): void => {
    const arr = Array.from(pinned.entries());
    const i = arr.findIndex(([k]) => k === id);
    const j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    setPinned(new Map(arr));
  };
  const payload = (): Record<string, unknown> => ({
    selectionMode: c.selectionMode,
    pinnedQuestionIds: c.selectionMode === "auto" ? [] : Array.from(pinned.keys()),
    mcqCount: c.selectionMode === "manual" ? pinnedMCQ.length : c.mcqCount,
    descriptiveCount: c.selectionMode === "manual" ? pinnedDesc.length : c.descriptiveCount,
    answerLines: c.answerSpace.lines ? Number(c.answerSpace.linesPerQuestion) || startingAnswerLines : 0,
    answerLayout: answerSpacePayload(c.answerSpace),
    ...(c.pageSize ? { pageSize: c.pageSize } : {}),
    inclusion: c.useInclusion && c.selectionMode !== "manual" ? c.inclusionSeparate
      ? { enabled: true, percent: inclusionMcqPercent, separate: true, mcqPercent: inclusionMcqPercent, descriptivePercent: inclusionDescriptivePercent }
      : { enabled: true, percent: inclusionPercent } : null,
    difficultyMode: c.difficultyMode,
    level: c.level,
    custom: c.custom,
    filters: c.filters,
    marksOverride: c.useMarksOverride ? { mcq: mcqMarks, descriptive: descMarks } : null,
    negativeMarkOverride: !c.useNegativeMarking ? 0 : c.negativeMarkMode === "question" ? null : deductionAmount,
    negativeMarkMode: c.useNegativeMarking && c.negativeMarkMode === "percentage" ? "percentage" : "absolute",
    sets: c.sets,
    ...(multiSet ? { multiSet: c.multi } : {}),
    shuffleQuestions: c.sets > 1 && c.shuffleQuestions,
    shuffleOptions: c.sets > 1 && c.shuffleOptions,
    order: c.selectionMode === "manual" ? "as_picked" : c.order,
    templateId: c.templateId,
    details: { ...c.details, title: c.details.title.trim(), showSetNumber },
  });
  const generate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const p = await post<Paper>("/papers", payload());
      toast(multiSet ? `Paper ${p.publicId} saved with ${p.sets.length} sets` : `Paper ${p.publicId} saved in the Question Papers library`);
      navigate(`/papers/${p.id}${shareAfterSave ? "?share=1" : ""}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const canNext = (): string => {
    if ((step === 1 || step >= 3) && markingError) return markingError;
    if ((step === 1 || step >= 3) && lineError) return lineError;
    if ((step === 1 || step >= 3) && inclusionError) return inclusionError;
    if ((step === 1 || step >= 3) && setsError) return setsError;
    if (step === 1 && c.selectionMode !== "manual" && c.mcqCount + c.descriptiveCount === 0) return "At least one count must be above 0";
    if (step === 1 && c.selectionMode !== "manual" && c.difficultyMode === "custom") {
      const sm = Object.values(c.custom.mcq).reduce((a, b) => a + b, 0);
      const sd = Object.values(c.custom.descriptive).reduce((a, b) => a + b, 0);
      if (sm !== c.mcqCount || sd !== c.descriptiveCount) return `Custom counts must add up to ${c.mcqCount} MCQs and ${c.descriptiveCount} descriptive questions`;
    }
    if (step === 3 && c.selectionMode !== "auto" && pinned.size === 0) return "Pick at least one question";
    if (step === 3 && c.selectionMode === "mixed" && (pinnedMCQ.length > c.mcqCount || pinnedDesc.length > c.descriptiveCount)) return "More questions are pinned than the requested counts";
    return "";
  };
  const shortfall = error instanceof ApiError && error.code === "insufficient_questions" ? (error.details as Array<{ type: string; requested: number; available: number; missing: number }>) : null;

  const availRow = (label: string, have: number[] | undefined, want: number[]): JSX.Element => (
    <tr>
      <th scope="row">{label}</th>
      {[0, 1, 2, 3, 4].map((i) => (
        <td key={i} className={have && want[i] > have[i] ? "short" : ""} title={`Available ${have?.[i] ?? "-"}, target ${want[i]}`}>
          {have?.[i] ?? "-"} <span className="muted small nowrap">/ {want[i]}</span>
        </td>
      ))}
    </tr>
  );

  const nav = (where: "top" | "bottom"): JSX.Element => (
    <div className={`row between wizard-nav wizard-nav-${where}`}>
      <Button onClick={() => {
        if (step === 0) navigate("/papers");
        else setStep(quickReview ? 1 : step - 1);
        setQuickReview(false);
        if (where === "bottom") window.scrollTo(0, 0);
      }}>{step === 0 ? "Cancel" : "Back"}</Button>
      <div className="row wizard-nav-actions">
        {canNext() && where === "top" ? <span className="small wizard-error" role="alert">{canNext()}</span> : null}
        {step === 4 && where === "top" ? <ShareAfterSave checked={shareAfterSave} onChange={setShareAfterSave} /> : null}
        {step === 1 && c.selectionMode === "auto" && c.filters === initial.filters ? (
          <Button disabled={!!canNext()} onClick={() => { setQuickReview(true); setStep(4); }}>Review with default scope</Button>
        ) : null}
        {step < 4 ? (
          <Button variant="primary" disabled={!!canNext()} onClick={() => {
            setStep(step + 1);
            if (where === "bottom") window.scrollTo(0, 0);
          }}>Next</Button>
        ) : (
          <Button variant="primary" busy={busy} disabled={!!markingError || !!lineError || !!inclusionError || !!setsError} onClick={() => void generate()}>{multiSet ? `Generate ${c.sets} set${c.sets === 1 ? "" : "s"}` : "Generate paper"}</Button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <PageHead crumbs={<><Link to="/papers">Question papers</Link> / {multiSet ? "New paper with multiple sets" : "New paper"}</>}
        title={multiSet ? "Create multiple question paper sets" : "Create a question paper"} />
      {multiSet ? (
        <div className="alert info">
          Each set gets its own combination of questions from a common pool, and no two sets share more than the similarity limit you choose.
          A question counts as shared even when its number differs between sets. <Link to="/papers/new">Use the standard generator instead</Link>
        </div>
      ) : null}
      <nav className="steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <button key={s} type="button" aria-current={i === step ? "step" : undefined} className={i < step ? "done" : ""}
            disabled={i > step + 1 || (i === step + 1 && !!canNext())} onClick={() => {
              setQuickReview(false);
              setStep(i);
            }}>
            <span className="n">{i + 1}</span>
            {s}
          </button>
        ))}
      </nav>
      {nav("top")}

      {step === 0 ? (
        <section className="card">
          <h2>Paper details</h2>
          <div className="grid cols-2">
            <TextField label="Title (optional)" value={c.details.title} onChange={(v) => setD({ title: v })} autoFocus />
            <TextField label="Exam name" value={c.details.examName} onChange={(v) => setD({ examName: v })} placeholder="Mid-term examination" />
            <TextField label="Class or course" value={c.details.className} onChange={(v) => setD({ className: v })} />
            <TextField label="Subject" value={c.details.subject} onChange={(v) => setD({ subject: v })} />
            <TextField label="Date" type="date" value={c.details.date} onChange={(v) => setD({ date: v })} />
            <TextField label="Duration (minutes)" type="number" min={0} value={String(c.details.durationMinutes)} onChange={(v) => setD({ durationMinutes: Number(v) || 0 })} />
          </div>
          <TextField label="Additional instructions (optional)" multiline rows={3} value={c.details.instructions} onChange={(v) => setD({ instructions: v })} hint="Printed after the template's general instructions." />
          <h3 className="form-section">Layout and printing</h3>
          <div className="grid cols-3 align-start">
            <SelectField label="Template" value={c.templateId} onChange={(v) => set({ templateId: v })} options={templates.map((t) => ({ value: t.id, label: t.name + (t.isPersonalDefault ? " (my default)" : t.isDefault ? " (platform default)" : "") }))} />
            <SelectField label="Page size" value={c.pageSize} onChange={(v) => set({ pageSize: v })}
              options={[{ value: "", label: `Template default (${selectedTemplate?.settings.pageSize ?? "A4"})` },
                ...pageSizeNames.map((name) => ({ value: name, label: pageSizes[name].label }))]} />
            <SelectField label={c.sets > 1 ? "Set A question order" : "Question order"} value={c.selectionMode === "manual" ? "as_picked" : c.order}
              disabled={c.selectionMode === "manual"} onChange={(v) => set({ order: v })}
              options={[{ value: "difficulty", label: "Easy first, then by topic" }, { value: "random", label: "Random order" }, { value: "as_picked", label: "As picked (manual)" }]} />
            <SelectField label="Paper language (headings and labels)" value={c.details.labelLanguage ?? ""}
              onChange={(v) => setD({ labelLanguage: (v || undefined) as LabelLanguage | undefined })}
              options={[{ value: "", label: `Template default (${templateLanguage})` }, ...labelLanguageOptions.map((o) => ({ value: o.value, label: o.label }))]}
              hint="Words such as General instructions, Class and Maximum marks. Change single labels or their wording in the template." />
            <SelectField label="Questions near the end of a page" value={c.details.questionBreak ?? ""}
              onChange={(v) => setD({ questionBreak: (v || undefined) as QuestionBreak | undefined })}
              options={[{ value: "", label: `Template default (${templateBreak === "keep" ? "keep together" : "allow split"})` },
                ...(Object.keys(questionBreakOptions) as QuestionBreak[]).map((key) => ({ value: key, label: questionBreakOptions[key] }))]}
              hint="Keeping a question together moves it, with all its options, to the next page when it does not fit." />
            <SelectField label="MCQ option layout" value={c.details.optionLayout ?? ""}
              onChange={(v) => setD({ optionLayout: (v || undefined) as OptionLayout | undefined })}
              options={[{ value: "", label: `Template default (${optionLayoutOptions[templateOptionLayout]})` },
                ...(Object.keys(optionLayoutOptions) as OptionLayout[]).map((key) => ({ value: key, label: optionLayoutOptions[key] }))]}
              hint="Compact puts short options (years, single words) side by side to fit more questions on a page; longer options stay one per line." />
          </div>
          <Check label="Show marks after each question on the question paper" checked={showMarks} onChange={(v) => setD({ showMarks: v })} />
          <TextField label="Footer text (optional)" maxLength={maxPaperFooterLength} value={c.details.footerText ?? ""}
            onChange={(v) => setD({ footerText: v })} hint="Leave blank to use the template’s footer text. Text appears over the footer image when one is present." />
        </section>
      ) : null}

      {step === 1 ? (
        <section className="card">
          <h2>Composition</h2>
          <div className="field">
            <span className="label">How should questions be chosen?</span>
            <Segmented label="Selection mode" value={c.selectionMode} onChange={(v) => set({ selectionMode: v })} options={[
              { value: "auto", label: "Automatic" }, { value: "manual", label: "Manual pick" }, { value: "mixed", label: "Mixed (pin + fill)" }]} />
            <span className="hint">
              {c.selectionMode === "auto" ? "The system picks questions to match the counts and difficulty." : c.selectionMode === "manual" ? "You pick every question from the bank." : "Pinned questions are always included; the system fills the rest."}
            </span>
          </div>
          {blueprints.length ? (
            <Field label="Start from a saved blueprint" htmlFor="bp">
              <select id="bp" defaultValue="" onChange={(e) => {
                const b = blueprints.find((x) => x.id === e.target.value);
                if (b) setC((cur) => ({
                  ...cur, ...b.config, details: cur.details, templateId: cur.templateId,
                  marksOverride: b.config.marksOverride ? {
                    mcq: String(b.config.marksOverride.mcq),
                    descriptive: String(b.config.marksOverride.descriptive),
                  } : cur.marksOverride,
                  shuffleQuestions: b.config.shuffleQuestions ?? initial.shuffleQuestions,
                  useNegativeMarking: b.config.useNegativeMarking ?? true,
                  negativeMarkMode: b.config.negativeMarkMode ?? (b.config.negativeMarkOverride ? "absolute" : "question"),
                  negativeMarkOverride: b.config.negativeMarkOverride || "0",
                  answerSpace: b.config.answerSpace ?? (b.config.includeAnswerLines !== undefined
                    ? { lines: b.config.includeAnswerLines, perPage: 0, linesPerQuestion: b.config.answerLines ?? String(startingAnswerLines) }
                    : initial.answerSpace),
                  pageSize: b.config.pageSize ?? "",
                  useInclusion: b.config.useInclusion ?? false,
                  inclusionPercent: b.config.inclusionPercent ?? initial.inclusionPercent,
                  inclusionSeparate: b.config.inclusionSeparate ?? false,
                  inclusionMcqPercent: b.config.inclusionMcqPercent ?? initial.inclusionMcqPercent,
                  inclusionDescriptivePercent: b.config.inclusionDescriptivePercent ?? initial.inclusionDescriptivePercent,
                }));
              }}>
                <option value="">Choose...</option>
                {blueprints.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
          ) : null}
          {c.selectionMode !== "manual" ? (
            <>
              <div className="grid cols-2 align-start">
                <TextField label={multiSet ? "MCQs in the question pool" : "Number of MCQs"} type="number" min={0} value={String(c.mcqCount)}
                  onChange={(v) => set({ mcqCount: Math.max(0, Number(v) || 0) })}
                  hint={multiSet ? "Sets draw their MCQs from this pool. A larger pool allows more sets and less similarity." : undefined} />
                <TextField label={multiSet ? "Descriptive questions in the pool" : "Number of descriptive questions"} type="number" min={0} value={String(c.descriptiveCount)}
                  onChange={(v) => set({ descriptiveCount: Math.max(0, Number(v) || 0) })} />
              </div>
              <div className="field">
                <div className="row help-row">
                  <span className="label">Difficulty</span>
                  <HelpTip topic="Difficulty">Paper level uses a mix of difficulties. Exact counts lets you enter how many questions you want at each level.</HelpTip>
                </div>
                <Segmented label="Difficulty mode" value={c.difficultyMode} onChange={(v) => set({ difficultyMode: v })} options={[{ value: "level", label: "Paper level" }, { value: "custom", label: "Exact counts" }]} />
              </div>
              {c.difficultyMode === "level" ? (
                <SelectField label="Paper level" value={String(c.level)} onChange={(v) => set({ level: Number(v) })}
                  options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} - ${difficultyLabel[n]} (${(table[String(n)] ?? []).join("/")}%)` }))} />
              ) : (
                <div className="grid cols-2">
                  {(["mcq", "descriptive"] as const).map((k) => (
                    <div key={k}>
                      <strong>{k === "mcq" ? "MCQs" : "Descriptive"} per difficulty</strong>
                      <div className="row" style={{ marginTop: 8 }}>
                        {[1, 2, 3, 4, 5].map((d) => (
                          <label key={d} className="stack" style={{ gap: 2, width: 64 }}>
                            <span className="small muted">Level {d}</span>
                            <input type="number" min={0} value={c.custom[k][String(d)]} onChange={(e) => setC((cur) => ({ ...cur, custom: { ...cur.custom, [k]: { ...cur.custom[k], [String(d)]: Math.max(0, Number(e.target.value) || 0) } } }))} />
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
          {multiSet ? <>
            <div className="row help-row">
              <h3>Multiple sets</h3>
              <HelpTip topic="Multiple sets">Every set prints its own combination of questions from the pool. Similarity is the share of one set&apos;s questions that also appear in another set, in any position: question 1 in Set A and question 15 in Set B count as the same question. Before generating, the platform works out how many sets it can build within your limit and refuses more; it never raises the limit by itself.</HelpTip>
            </div>
            <div className="grid cols-2 align-start">
              <TextField label="MCQs per set" type="number" min={0} max={plannedMCQ} value={String(c.multi.mcqPerSet)}
                onChange={(v) => setMultiField({ mcqPerSet: Math.max(0, Math.floor(Number(v) || 0)) })} />
              <TextField label="Descriptive questions per set" type="number" min={0} max={plannedDesc} value={String(c.multi.descriptivePerSet)}
                onChange={(v) => setMultiField({ descriptivePerSet: Math.max(0, Math.floor(Number(v) || 0)) })} />
              <TextField label="Maximum similarity between any two sets (%)" type="number" min={0} max={100} value={String(c.multi.maxSimilarity)}
                onChange={(v) => setMultiField({ maxSimilarity: v === "" ? 0 : Math.floor(Number(v)) })}
                hint={perSet > 0 && c.multi.maxSimilarity >= 0 && c.multi.maxSimilarity <= 100
                  ? c.multi.maxSimilarity >= 100 ? `Sets only need to differ by at least one question.`
                    : `Any two sets share at most ${allowedCommon(perSet, c.multi.maxSimilarity)} of their ${perSet} questions.`
                  : undefined} />
              <TextField label="Number of sets" type="number" min={1} max={Math.max(1, setLimit)} value={c.sets ? String(c.sets) : ""}
                onChange={(v) => set({ sets: v === "" ? 0 : Math.floor(Number(v)) })} error={setsError}
                hint={setsError ? undefined : countsKnown
                  ? `${setRange(c.sets)}. Up to ${setLimit} set${setLimit === 1 ? "" : "s"} with this pool and limit${combinationUpperBound(plan) > setLimit ? ` (theoretical upper limit ${combinationUpperBound(plan)})` : ""}; at most ${maxMultiSets}.`
                  : "Pick your questions first; the maximum depends on the pool."} />
            </div>
            <div className="check-group">
              <span className="label">Print on each question paper and answer key</span>
              <Check label="Set code (for example “Set B”)" checked={showSetNumber} onChange={(v) => setD({ showSetNumber: v })} />
              <Check label="Set number out of the total (for example “Set no. 2 of 50”)" checked={c.multi.printSetSerial} onChange={(v) => setMultiField({ printSetSerial: v })} />
              <Check label="Similarity limit (for example “Max. similarity between sets: 30%”)" checked={c.multi.printSimilarity} onChange={(v) => setMultiField({ printSimilarity: v })} />
              {c.sets > 1 ? <>
                <span className="label">Shuffling</span>
                <Check label="Shuffle question order within each set" checked={c.shuffleQuestions} onChange={(v) => set({ shuffleQuestions: v })} />
                <Check label="Shuffle answer options across sets" checked={c.shuffleOptions} onChange={(v) => set({ shuffleOptions: v })} />
              </> : null}
            </div>
          </> : <>
          <div className="row help-row">
            <h3>Sets</h3>
            <HelpTip topic="Sets">Every set has the same questions and its own answer key. MCQs always come before descriptive questions; each set gets a different question order within those sections. The maximum is the number of different question orders (MCQs! x descriptive!), capped at {maxPaperSets}. Shuffled options do not count towards the maximum.</HelpTip>
          </div>
          <div className="grid cols-2 align-start">
            <TextField label="Number of sets" type="number" min={1} max={setLimit} value={c.sets ? String(c.sets) : ""}
              onChange={(v) => set({ sets: v === "" ? 0 : Math.floor(Number(v)) })} error={setsError}
              hint={setsError ? undefined : countsKnown
                ? `${setRange(c.sets)}. Up to ${setLimit} for ${plannedMCQ} MCQ and ${plannedDesc} descriptive questions.`
                : "Pick your questions first; the maximum depends on how many you pick."} />
            <div className="check-group">
              <Check label="Show the set number on question papers and answer keys" checked={showSetNumber}
                onChange={(v) => setD({ showSetNumber: v })} />
              {c.sets > 1 ? <>
                <Check label="Shuffle question order across sets" checked={c.shuffleQuestions} onChange={(v) => set({ shuffleQuestions: v })} />
                <Check label="Shuffle answer options across sets" checked={c.shuffleOptions} onChange={(v) => set({ shuffleOptions: v })} />
                {!c.shuffleQuestions ? <p className="small muted check-hint">Without shuffled questions, every set has the same question order.</p> : null}
              </> : null}
            </div>
          </div>
          </>}
          <h3>Descriptive answer space</h3>
          <AnswerSpaceFields value={c.answerSpace} onChange={(answerSpace) => set({ answerSpace })} pageSize={effectivePageSize}
            fontSize={selectedTemplate?.settings.fontSize} design={selectedTemplate?.settings.design} hasFooterArtwork={hasFooterArtwork} />
          {c.selectionMode !== "manual" ? <>
            <div className="row help-row">
              <h3>Must-include questions</h3>
              <HelpTip topic="Must-include questions">Questions marked "Must include" in the question bank are picked first, up to this share of each section. If there are not enough, "Preferred" questions fill the gap, then any other question. Difficulty targets still apply. Keep the sections separate to give MCQs and descriptive questions their own share.</HelpTip>
            </div>
            <Check label="Prioritise must-include questions" checked={c.useInclusion} onChange={(useInclusion) => set({ useInclusion })} />
            {c.useInclusion ? <>
              <Check label="Keep separate shares for MCQs and descriptive questions" checked={c.inclusionSeparate}
                onChange={(inclusionSeparate) => set({ inclusionSeparate })} />
              <div className="grid cols-2 align-end">
                {c.inclusionSeparate ? <>
                  <TextField label="MCQ share (%)" type="number" min={1} max={100} value={c.inclusionMcqPercent}
                    onChange={(inclusionMcqPercent) => set({ inclusionMcqPercent })} error={inclusionMcqError}
                    hint={!inclusionMcqError ? `About ${Math.ceil(c.mcqCount * inclusionMcqPercent / 100)} of ${c.mcqCount} MCQs.` : undefined} />
                  <TextField label="Descriptive share (%)" type="number" min={1} max={100} value={c.inclusionDescriptivePercent}
                    onChange={(inclusionDescriptivePercent) => set({ inclusionDescriptivePercent })} error={inclusionDescriptiveError}
                    hint={!inclusionDescriptiveError ? `About ${Math.ceil(c.descriptiveCount * inclusionDescriptivePercent / 100)} of ${c.descriptiveCount} descriptive questions.` : undefined} />
                </> : (
                  <TextField label="Share of each section (%)" type="number" min={1} max={100} value={c.inclusionPercent}
                    onChange={(inclusionPercent) => set({ inclusionPercent })} error={inclusionSharedError}
                    hint={!inclusionSharedError ? `About ${Math.ceil(c.mcqCount * inclusionPercent / 100)} MCQs and ${Math.ceil(c.descriptiveCount * inclusionPercent / 100)} descriptive questions.` : undefined} />
                )}
                {mustAvailable ? (
                  <p className="small muted">
                    In the current scope: {mustAvailable.mcq} must-include and {mustAvailable.preferredMcq} preferred MCQs;{" "}
                    {mustAvailable.descriptive} must-include and {mustAvailable.preferredDescriptive} preferred descriptive questions.
                  </p>
                ) : null}
              </div>
            </> : null}
          </> : null}
          <div className="row help-row">
            <h3>Marking</h3>
            <HelpTip topic="Paper marking">These settings apply to this paper, not the question bank. Negative marking applies only to wrong MCQ answers; unanswered questions lose no marks.</HelpTip>
          </div>
          <Check label="Use fixed marks per question" checked={c.useMarksOverride} onChange={(v) => set({ useMarksOverride: v })} />
          {c.useMarksOverride ? (
            <div className="grid cols-2">
              <TextField label="Marks per MCQ" type="number" min={0} max={1000} step="0.01" value={c.marksOverride.mcq} onChange={(v) => set({ marksOverride: { ...c.marksOverride, mcq: v } })}
                error={invalidMCQMarks ? marksError : undefined} hint="0 keeps each question’s original marks." />
              <TextField label="Marks per descriptive question" type="number" min={0} max={1000} step="0.01" value={c.marksOverride.descriptive} onChange={(v) => set({ marksOverride: { ...c.marksOverride, descriptive: v } })}
                error={invalidDescMarks ? marksError : undefined} hint="0 keeps each question’s original marks." />
            </div>
          ) : null}
          <Check label="Enable negative marking for MCQs" checked={c.useNegativeMarking} onChange={(v) => set({ useNegativeMarking: v })} />
          {!c.useNegativeMarking ? <p className="small muted">Off (0 marks deducted for a wrong answer).</p> : (
            <div className="grid cols-2">
              <SelectField label="Deduction type" value={c.negativeMarkMode} onChange={(v) => set({ negativeMarkMode: v })}
                options={[{ value: "absolute", label: "Fixed amount (marks)" }, { value: "percentage", label: "Percentage of question marks" }, { value: "question", label: "Use question bank deductions" }]} />
              {c.negativeMarkMode !== "question" ? (
                <TextField label={c.negativeMarkMode === "percentage" ? "Deduction per wrong answer (%)" : "Deduction per wrong answer (marks)"}
                  type="number" min={0} max={100} step="0.01" value={c.negativeMarkOverride} error={deductionError}
                  onChange={(v) => set({ negativeMarkOverride: v })}
                  hint={c.negativeMarkMode === "percentage"
                    ? mcqMarks > 0 && !invalidMCQMarks && !deductionError
                      ? `A wrong answer loses ${fmtMarks(deductionAtFixedMarks)} out of ${fmtMarks(mcqMarks)}.`
                      : "Example: 25% of a 4-mark question deducts 1 mark."
                    : "The deduction can’t exceed the marks for any selected MCQ."} />
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {step === 2 ? (
        <section className="card">
          <h2>Scope</h2>
          <p className="muted">Everything is included by default. An empty include list means all; exclusions always win.</p>
          <div className="stack">
            <div className="grid cols-3">
              <MultiPick label="Include subjects" items={tax?.subjects ?? []} value={c.filters.includeSubjectIds} onChange={(v) => setF({ includeSubjectIds: v })} />
              <MultiPick label="Include topics" items={topics} value={c.filters.includeTopicIds} onChange={(v) => setF({ includeTopicIds: v })} />
              <MultiPick label="Include tags" items={tax?.tags ?? []} value={c.filters.includeTagIds} onChange={(v) => setF({ includeTagIds: v })} />
            </div>
            <div className="grid cols-3">
              <MultiPick label="Exclude subjects" items={tax?.subjects ?? []} value={c.filters.excludeSubjectIds} onChange={(v) => setF({ excludeSubjectIds: v })} />
              <MultiPick label="Exclude topics" items={topics} value={c.filters.excludeTopicIds} onChange={(v) => setF({ excludeTopicIds: v })} />
              <MultiPick label="Exclude tags" items={tax?.tags ?? []} value={c.filters.excludeTagIds} onChange={(v) => setF({ excludeTagIds: v })} />
            </div>
            <Check label="Include untagged questions" checked={c.filters.includeUntagged} onChange={(v) => setF({ includeUntagged: v })} />
            <LanguageFilter selected={c.filters.languages ?? []} onChange={(languages) => setF({ languages })} />
          </div>
          <h3 style={{ marginTop: 16 }}>Available active questions per difficulty</h3>
          <table className="avail" aria-label="Availability">
            <thead>
              <tr><th scope="col">Type</th>{[1, 2, 3, 4, 5].map((d) => <th key={d} scope="col" aria-label={`Difficulty level ${d}`}>L{d}</th>)}</tr>
            </thead>
            <tbody>
              {availRow("MCQ", avail?.mcq, c.selectionMode === "manual" ? [0, 0, 0, 0, 0] : tMCQ)}
              {availRow("Descriptive", avail?.descriptive, c.selectionMode === "manual" ? [0, 0, 0, 0, 0] : tDesc)}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 6 }}>
            Shown as available / target. Highlighted levels are short: the shortfall is taken from one level harder first, then one easier, and so on. Generation stops only if the total is not enough.
          </p>
        </section>
      ) : null}

      {step === 3 ? (
        c.selectionMode === "auto" ? (
          <section className="card">
            <h2>Selection</h2>
            <p>Automatic mode picks all questions for you. Continue to review, or switch to mixed mode to pin must-have questions.</p>
            <Button onClick={() => set({ selectionMode: "mixed" })}>Switch to mixed mode</Button>
          </section>
        ) : (
          <div className="split main-aside">
            <section className="card">
              <h2>{c.selectionMode === "manual" ? "Pick questions" : "Pin must-have questions"}</h2>
              <QuestionPicker selected={pinned} onToggle={togglePin} />
            </section>
            <aside className="card tray">
              <h2>Selected ({pinned.size})</h2>
              <p className="small muted">
                {pinnedMCQ.length} MCQ, {pinnedDesc.length} descriptive, {fmtMarks(pinnedList.reduce((s, q) => s + q.marks, 0))} marks
                {c.selectionMode === "mixed" ? ` - the system fills ${Math.max(0, c.mcqCount - pinnedMCQ.length)} MCQ and ${Math.max(0, c.descriptiveCount - pinnedDesc.length)} descriptive` : ""}
              </p>
              <div className="row small" style={{ gap: 6, marginBottom: 8 }}>
                {[1, 2, 3, 4, 5].map((d) => <Badge key={d} tone="gray">L{d}: {pinnedList.filter((q) => q.difficulty === d).length}</Badge>)}
              </div>
              <Pagination {...pinnedPage.controls} />
              {pinnedPage.items.map((q, i) => (
                <div key={q.id} className="item-row" style={{ padding: 8 }}>
                  <div className="body small">
                    <strong>{(pinnedPage.controls.number - 1) * pinnedPageSize + i + 1}.</strong> {q.stem.slice(0, 90)}{q.stem.length > 90 ? "..." : ""}
                    <div><Difficulty value={q.difficulty} /> {q.type === "descriptive" ? "Desc." : "MCQ"}</div>
                  </div>
                  <div className="tools">
                    <Button size="sm" iconOnly icon="up" aria-label="Move up" onClick={() => movePin(q.id, -1)} />
                    <Button size="sm" iconOnly icon="down" aria-label="Move down" onClick={() => movePin(q.id, 1)} />
                    <Button size="sm" iconOnly icon="close" aria-label="Remove" onClick={() => togglePin(q)} />
                  </div>
                </div>
              ))}
            </aside>
          </div>
        )
      ) : null}

      {step === 4 ? (
        <section className="card">
          <h2>Review</h2>
          <dl className="kv kv-2col">
            <dt>Title</dt><dd>{c.details.title.trim() || "Not set"}</dd>
            <dt>Mode</dt><dd>{c.selectionMode}</dd>
            <dt>{multiSet ? "Questions in the pool" : "Questions"}</dt>
            <dd>{c.selectionMode === "manual" ? `${pinnedMCQ.length} MCQ, ${pinnedDesc.length} descriptive` : `${c.mcqCount} MCQ, ${c.descriptiveCount} descriptive`}</dd>
            {c.selectionMode !== "manual" ? (<><dt>Difficulty</dt><dd>{c.difficultyMode === "level" ? `Level ${c.level} - ${difficultyLabel[c.level]}` : "Exact counts"}</dd></>) : null}
            {c.selectionMode === "mixed" ? (<><dt>Pinned</dt><dd>{pinned.size} question(s)</dd></>) : null}
            {multiSet ? <>
              <dt>Question pool</dt><dd>{plannedMCQ} MCQ, {plannedDesc} descriptive</dd>
              <dt>Each set</dt><dd>{c.multi.mcqPerSet} MCQ, {c.multi.descriptivePerSet} descriptive</dd>
              <dt>Maximum similarity</dt><dd>{c.multi.maxSimilarity}% (at most {allowedCommon(perSet, c.multi.maxSimilarity)} of {perSet} questions shared by any two sets)</dd>
              <dt>Printed</dt><dd>{[showSetNumber && "set code", c.multi.printSetSerial && "set number of total", c.multi.printSimilarity && "similarity limit"].filter(Boolean).join(", ") || "No set details"}</dd>
            </> : null}
            <dt>Sets</dt><dd>{c.sets} ({setRange(c.sets)}){multiSet ? "" : showSetNumber ? ", set number printed" : ", set number hidden"}</dd>
            {c.sets > 1 ? <><dt>Shuffle in later sets</dt><dd>{[c.shuffleQuestions && "Question order", c.shuffleOptions && "Answer options"].filter(Boolean).join(" and ") || "None"}</dd></> : null}
            <dt>Marks per question</dt><dd>{c.useMarksOverride ? `MCQ: ${mcqMarks || "original"}; descriptive: ${descMarks || "original"}` : "Use original marks"}</dd>
            <dt>Negative marking</dt><dd>{deductionSummary}</dd>
            <dt>Descriptive answer space</dt><dd>{answerSpaceSummary(c.answerSpace)}</dd>
            <dt>Page size</dt><dd>{pageSizes[effectivePageSize].label}</dd>
            {c.selectionMode !== "manual" ? <><dt>Must-include questions</dt><dd>{!c.useInclusion ? "Not prioritised"
              : c.inclusionSeparate ? `MCQs: up to ${c.inclusionMcqPercent}%; descriptive: up to ${c.inclusionDescriptivePercent}%`
                : `Up to ${c.inclusionPercent}% of each section`}</dd></> : null}
            <dt>Template</dt><dd>{templates.find((t) => t.id === c.templateId)?.name ?? "Default"}</dd>
            <dt>Paper language</dt><dd>{labelLanguageOptions.find((o) => o.value === c.details.labelLanguage)?.label ?? `Template default (${templateLanguage})`}</dd>
            <dt>Page breaks</dt><dd>{questionBreakOptions[c.details.questionBreak ?? templateBreak]}</dd>
            <dt>Marks after each question</dt><dd>{showMarks ? "Shown, at the right margin" : "Hidden"}</dd>
            <dt>MCQ option layout</dt><dd>{optionLayoutOptions[c.details.optionLayout ?? templateOptionLayout]}</dd>
            {c.details.footerText?.trim() ? <><dt>Footer text</dt><dd>{c.details.footerText.trim()}</dd></> : null}
            {totalMarksEstimate !== undefined && !multiSet ? (<><dt>Total marks</dt><dd>{fmtMarks(totalMarksEstimate)}</dd></>) : null}
            {multiSet && c.useMarksOverride && mcqMarks > 0 && (c.multi.descriptivePerSet === 0 || descMarks > 0) ? (
              <><dt>Marks per set</dt><dd>{fmtMarks(c.multi.mcqPerSet * mcqMarks + c.multi.descriptivePerSet * descMarks)}</dd></>
            ) : null}
          </dl>
          {shortfall ? (
            <div className="alert error" style={{ marginTop: 16 }}>
              <strong>Not enough questions match the selected scope.</strong>
              <ul>{shortfall.map((s) => <li key={s.type}>{s.type}: requested {s.requested}, available {s.available} (short by {s.missing})</li>)}</ul>
              Widen the scope, include untagged questions, or reduce the counts.
            </div>
          ) : (
            <div style={{ marginTop: 16 }}><FormError error={error} /></div>
          )}
          {error instanceof ApiError && error.fieldErrors().negativeMarkOverride ? <Button onClick={() => { setError(null); setStep(1); }}>Edit marking</Button> : null}
          <div className="row" style={{ marginTop: 16 }}>
            <Button onClick={async () => {
              const name = window.prompt("Blueprint name");
              if (!name) return;
              try {
                await post("/blueprints", { name, config: { ...c, details: undefined, templateId: undefined } });
                toast("Blueprint saved");
              } catch (e) {
                toast(errorMessage(e), { tone: "error" });
              }
            }}>Save settings as blueprint</Button>
          </div>
        </section>
      ) : null}

      {nav("bottom")}
    </>
  );
}
