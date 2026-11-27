import { useId } from "react";
import { Button, Check, Field, SelectField, Segmented, TextField } from "../../components/ui";
import { difficultyLabel } from "../../lib/format";
import { useTaxonomy } from "../../lib/taxonomy";
import type { Option, Question } from "../../lib/types";

export interface QuestionDraft {
  type: "mcq" | "descriptive";
  stem: string;
  options: Option[];
  modelAnswer: string;
  explanation: string;
  notes: string;
  marks: string;
  difficulty: number;
  subject: string;
  topic: string;
  tags: string;
  status: "active" | "draft";
  scoringMode: "all_or_nothing" | "partial";
  source: string;
}

export function emptyDraft(type: "mcq" | "descriptive" = "mcq"): QuestionDraft {
  return {
    type,
    stem: "",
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
    difficulty: 3,
    subject: "",
    topic: "",
    tags: "",
    status: "active",
    scoringMode: "all_or_nothing",
    source: "",
  };
}

export function draftFromQuestion(q: Question): QuestionDraft {
  return {
    type: q.type === "descriptive" ? "descriptive" : "mcq",
    stem: q.stem,
    options: q.options ?? [],
    modelAnswer: q.modelAnswer ?? "",
    explanation: q.explanation ?? "",
    notes: q.notes ?? "",
    marks: String(q.marks),
    difficulty: q.difficulty,
    subject: q.subjectName ?? "",
    topic: q.topicName ?? "",
    tags: q.tags.map((t) => t.name).join("; "),
    status: q.status,
    scoringMode: q.scoringMode,
    source: q.source ?? "",
  };
}

export function draftToPayload(d: QuestionDraft, version?: number): Record<string, unknown> {
  return {
    type: d.type,
    stem: d.stem,
    options: d.type === "mcq" ? d.options.filter((o) => o.text.trim() !== "") : undefined,
    modelAnswer: d.modelAnswer,
    explanation: d.explanation,
    notes: d.notes,
    marks: Number(d.marks) || 0,
    difficulty: d.difficulty,
    subject: d.subject,
    topic: d.topic,
    tags: d.tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean),
    status: d.status,
    scoringMode: d.scoringMode,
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
  const tax = useTaxonomy();
  const listId = useId();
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
          <Segmented label="Question type" value={d.type} onChange={(t) => onChange({ ...emptyDraft(t), stem: d.stem })}
            options={[{ value: "mcq", label: "Multiple choice" }, { value: "descriptive", label: "Descriptive" }]} />
        </div>
      ) : null}
      <TextField label="Question" multiline rows={compact ? 3 : 4} value={d.stem} onChange={(v) => set({ stem: v })} error={errors.stem} required />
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
        <SelectField label="Status" value={d.status} onChange={(v) => set({ status: v })}
          options={[{ value: "active", label: "Active (used for papers)" }, { value: "draft", label: "Draft (excluded)" }]} />
      </div>
      <div className="grid cols-3">
        <Field label="Subject" htmlFor={`${listId}-s`} hint="Blank = Untagged (Others)">
          <input id={`${listId}-s`} list={`${listId}-subjects`} value={d.subject} onChange={(e) => set({ subject: e.target.value })} />
        </Field>
        <Field label="Topic" htmlFor={`${listId}-t`}>
          <input id={`${listId}-t`} list={`${listId}-topics`} value={d.topic} onChange={(e) => set({ topic: e.target.value })} />
        </Field>
        <Field label="Tags" htmlFor={`${listId}-g`} hint="Separate with semicolons">
          <input id={`${listId}-g`} value={d.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="savarkar; 1857" />
        </Field>
      </div>
      <datalist id={`${listId}-subjects`}>{tax?.subjects.map((s) => <option key={s.id} value={s.name} />)}</datalist>
      <datalist id={`${listId}-topics`}>{tax?.topics.map((s) => <option key={s.id} value={s.name} />)}</datalist>
      {d.type === "mcq" ? (
        <TextField label="Explanation (optional)" multiline rows={2} value={d.explanation} onChange={(v) => set({ explanation: v })} hint="Why the answer is correct; optional in the answer key and results." />
      ) : null}
      <div className="grid cols-2">
        <TextField label="Notes / comment (internal)" multiline rows={2} value={d.notes} onChange={(v) => set({ notes: v })} hint="Never printed on the question paper." />
        {!compact ? <TextField label="Source (optional)" value={d.source} onChange={(v) => set({ source: v })} /> : <div />}
      </div>
      {!compact ? <Check label="Show this question as a draft only" checked={d.status === "draft"} onChange={(v) => set({ status: v ? "draft" : "active" })} /> : null}
    </div>
  );
}
