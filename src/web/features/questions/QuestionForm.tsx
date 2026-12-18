import { Button, SelectField, Segmented, TextField } from "../../components/ui";
import { difficultyLabel } from "../../lib/format";
import { languageOptions } from "../../lib/languages";
import type { Inclusion, Option, Question } from "../../lib/types";
import { inclusionOptions } from "./filters";

export interface QuestionDraft {
  type: "mcq" | "descriptive";
  stem: string;
  language: string;
  options: Option[];
  modelAnswer: string;
  explanation: string;
  notes: string;
  marks: string;
  negativeMark: string;
  difficulty: number;
  subject: string;
  topic: string;
  tags: string;
  status: "active" | "draft";
  scoringMode: "all_or_nothing" | "partial";
  inclusion: Inclusion;
  source: string;
}

export function emptyDraft(type: "mcq" | "descriptive" = "mcq"): QuestionDraft {
  return {
    type,
    stem: "",
    language: "auto",
    options: [
      { text: "", correct: true },
      { text: "", correct: false },
      { text: "", correct: false },
      { text: "", correct: false },
    ],
    modelAnswer: "",
    explanation: "",
    notes: "",
    marks: type === "mcq" ? "1" : "5",
    negativeMark: "0",
    difficulty: 3,
    subject: "",
    topic: "",
    tags: "",
    status: "active",
    scoringMode: "all_or_nothing",
    inclusion: "optional",
    source: "",
  };
}

export function draftFromQuestion(q: Question): QuestionDraft {
  return {
    type: q.type === "descriptive" ? "descriptive" : "mcq",
    stem: q.stem,
    language: q.language ?? "und",
    options: q.options ?? [],
    modelAnswer: q.modelAnswer ?? "",
    explanation: q.explanation ?? "",
    notes: q.notes ?? "",
    marks: String(q.marks),
    negativeMark: String(q.negativeMark),
    difficulty: q.difficulty,
    subject: q.subjects.join("; "),
    topic: q.topics.join("; "),
    tags: q.tags.map((t) => t.name).join("; "),
    status: q.status,
    scoringMode: q.scoringMode,
    inclusion: q.inclusion ?? "optional",
    source: q.source ?? "",
  };
}

export function draftToPayload(d: QuestionDraft, version?: number): Record<string, unknown> {
  return {
    type: d.type,
    stem: d.stem,
    language: d.language,
    options: d.type === "mcq" ? d.options.filter((o) => o.text.trim() !== "") : undefined,
    modelAnswer: d.modelAnswer,
    explanation: d.explanation,
    notes: d.notes,
    marks: Number(d.marks) || 0,
    negativeMark: d.type === "mcq" ? Number(d.negativeMark) : undefined,
    difficulty: d.difficulty,
    subject: d.subject,
    topic: d.topic,
    tags: d.tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean),
    status: d.status,
    scoringMode: d.scoringMode,
    inclusion: d.inclusion,
    source: d.source,
    version,
  };
}

interface Props {
  value: QuestionDraft;
  onChange: (d: QuestionDraft) => void;
  errors?: Record<string, string>;
  allowTypeChange?: boolean;
  compact?: boolean;
}

/** The MCQ/descriptive editor used by the bank and the paper editor (QB-04, ED-02). */
export function QuestionForm({ value: d, onChange, errors = {}, allowTypeChange, compact }: Props): JSX.Element {
  const set = (patch: Partial<QuestionDraft>): void => onChange({ ...d, ...patch });
  const setOpt = (i: number, patch: Partial<Option>): void => set({ options: d.options.map((o, k) => (k === i ? { ...o, ...patch } : o)) });
  const move = (i: number, dir: -1 | 1): void => {
    const j = i + dir;
    if (j < 0 || j >= d.options.length) return;
    const next = [...d.options];
    [next[i], next[j]] = [next[j], next[i]];
    set({ options: next });
  };
  const correctCount = d.options.filter((o) => o.correct && o.text.trim()).length;
  return (
    <div>
      {allowTypeChange ? (
        <div className="field">
          <span className="label">Question type</span>
          <Segmented label="Question type" value={d.type} onChange={(t) => onChange({ ...emptyDraft(t), stem: d.stem, language: d.language })}
            options={[{ value: "mcq", label: "Multiple choice" }, { value: "descriptive", label: "Descriptive" }]} />
        </div>
      ) : null}
      <TextField label="Question" multiline rows={compact ? 3 : 4} value={d.stem} onChange={(v) => set({ stem: v })} error={errors.stem} required />
      <SelectField label="Language (optional)" value={d.language} onChange={(language) => set({ language })} options={[{ value: "auto", label: "Detect automatically" }, ...languageOptions]} error={errors.language} hint="Detects the language on save and leaves unclear results Unspecified. You can also choose a language yourself." />
      {d.type === "mcq" ? (
        <fieldset className="field" style={{ border: 0, padding: 0, margin: "0 0 16px" }}>
          <legend className="label" style={{ fontWeight: 600, marginBottom: 6 }}>
            Options <span className="muted small">(tick every correct option; two or more ticks make a multiple-answer question)</span>
          </legend>
          {d.options.map((o, i) => (
            <div className="option-row" key={i}>
              <input type="checkbox" aria-label={`Option ${i + 1} is correct`} checked={o.correct} onChange={(e) => setOpt(i, { correct: e.target.checked })}
                style={{ width: 22, height: 22, accentColor: "var(--primary)" }} />
              <input type="text" aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} />
              <div className="ctl">
                <Button size="sm" iconOnly icon="up" aria-label={`Move option ${i + 1} up`} onClick={() => move(i, -1)} disabled={i === 0} />
                <Button size="sm" iconOnly icon="down" aria-label={`Move option ${i + 1} down`} onClick={() => move(i, 1)} disabled={i === d.options.length - 1} />
                <Button size="sm" iconOnly icon="trash" aria-label={`Remove option ${i + 1}`} onClick={() => set({ options: d.options.filter((_, k) => k !== i) })}
                  disabled={d.options.length <= 2} />
              </div>
            </div>
          ))}
          <div className="row">
            <Button size="sm" icon="plus" onClick={() => set({ options: [...d.options, { text: "", correct: false }] })} disabled={d.options.length >= 6}>
              Add option
            </Button>
            <span className="small muted">{correctCount > 1 ? `Multiple-answer question (${correctCount} correct)` : correctCount === 1 ? "Single-answer question" : "Tick the correct option"}</span>
          </div>
          {errors.options ? <span className="error">{errors.options}</span> : null}
          {correctCount > 1 ? (
            <SelectField label="Scoring for multiple answers" value={d.scoringMode} onChange={(v) => set({ scoringMode: v })}
              options={[{ value: "all_or_nothing", label: "All or nothing (default)" }, { value: "partial", label: "Partial credit" }]} />
          ) : null}
        </fieldset>
      ) : (
        <TextField label="Model answer or marking points" multiline rows={5} value={d.modelAnswer} onChange={(v) => set({ modelAnswer: v })}
          error={errors.modelAnswer} hint="Printed only in the answer key." required />
      )}
      <div className="grid cols-3">
        <SelectField label="Difficulty" value={String(d.difficulty)} onChange={(v) => set({ difficulty: Number(v) })} error={errors.difficulty}
          options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} - ${difficultyLabel[n]}` }))} />
        <TextField label="Marks" type="number" step="0.25" min={0.25} value={d.marks} onChange={(v) => set({ marks: v })} error={errors.marks} />
        {!compact && d.type === "mcq" ? <TextField label="Deduction per wrong answer (marks)" type="number" step="0.01" min={0} max={100}
          value={d.negativeMark} onChange={(v) => set({ negativeMark: v })} error={errors.negativeMark} hint="Applies when a paper uses question bank deductions. 0 means no deduction." /> : null}
        {!compact ? <SelectField label="Status" value={d.status} onChange={(v) => set({ status: v })}
          options={[{ value: "active", label: "Active (used for papers)" }, { value: "draft", label: "Draft (excluded)" }]} /> : null}
        {!compact ? <SelectField label="Include in question paper" value={d.inclusion} onChange={(v) => set({ inclusion: v })}
          options={inclusionOptions.map((o) => ({ value: o.value, label: o.label }))} error={errors.inclusion}
          hint="Must include questions are picked first when a paper prioritises them; preferred ones fill any gap." /> : null}
      </div>
      {!compact ? <fieldset className="stack question-classifications">
        <legend>Classifications</legend>
        <p className="small muted">Separate entries with semicolons. Use <strong>Subject &gt; Topic</strong> to link a topic to a subject, or <strong>&gt; Topic</strong> for a shared topic.</p>
        <div className="grid cols-3">
          <TextField label="Subjects" value={d.subject} onChange={(v) => set({ subject: v })} error={errors.subject} />
          <TextField label="Topics" value={d.topic} onChange={(v) => set({ topic: v })} error={errors.topic} />
          <TextField label="Tags" value={d.tags} onChange={(v) => set({ tags: v })} />
        </div>
      </fieldset> : null}
      <div className="grid cols-2">
        <TextField label="Explanation (optional)" multiline rows={2} value={d.explanation} onChange={(v) => set({ explanation: v })} />
        <TextField label="Notes / comment (internal)" multiline rows={2} value={d.notes} onChange={(v) => set({ notes: v })} />
      </div>
    </div>
  );
}
