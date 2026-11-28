import { useEffect, useState } from "react";
import { Badge, Button, Check, Difficulty, Field, FormError, PageHead, Pagination, Segmented, SelectField, TextField, useUi } from "../../components/ui";
import { ApiError, errorMessage, get, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { difficultyLabel, fmtMarks } from "../../lib/format";
import { useDebounced, useListPage } from "../../lib/hooks";
import { Link, navigate } from "../../lib/router";
import { useTaxonomy } from "../../lib/taxonomy";
import type { Availability, Paper, PaperDetails, Question, Template } from "../../lib/types";
import { QuestionPicker } from "../questions/QuestionPicker";
import { FilterChecks, LanguageFilter } from "../questions/filters";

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
  marksOverride: { mcq: number; descriptive: number };
  useMarksOverride: boolean;
  negativeMarkOverride: string;
  sets: number;
  shuffleOptions: boolean;
  order: "difficulty" | "random" | "as_picked";
  templateId: string;
  details: PaperDetails;
}

const initial: Config = {
  selectionMode: "auto",
  mcqCount: 20,
  descriptiveCount: 3,
  difficultyMode: "level",
  level: 3,
  custom: { mcq: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 }, descriptive: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 } },
  filters: { languages: [], includeSubjectIds: [], excludeSubjectIds: [], includeTopicIds: [], excludeTopicIds: [], includeTagIds: [], excludeTagIds: [], includeUntagged: true },
  marksOverride: { mcq: 1, descriptive: 5 },
  useMarksOverride: false,
  negativeMarkOverride: "",
  sets: 1,
  shuffleOptions: true,
  order: "difficulty",
  templateId: "",
  details: { title: "", examName: "", className: "", subject: "", date: "", durationMinutes: 60, instructions: "" },
};

const STEPS = ["Details", "Composition", "Scope", "Selection", "Review"] as const;

function MultiPick({ label, items, value, onChange }: { label: string; items: Array<{ id: string; name: string; context?: string }>; value: string[]; onChange: (v: string[]) => void }): JSX.Element {
  return (
    <FilterChecks label={label} options={items.map((i) => ({ id: i.id, label: i.name, context: i.context }))} selected={value} onChange={onChange}
      emptyLabel={label.startsWith("Exclude") ? "None" : "All"} />
  );
}

/** Five-step paper wizard: details, composition, scope, selection, review (Appendix C.3). */
export function PaperWizard(): JSX.Element {
  const [shareAfterSave, setShareAfterSave] = useState(false);
  const { config: pub } = useAuth();
  const tax = useTaxonomy();
  const [step, setStep] = useState(0);
  const [quickReview, setQuickReview] = useState(false);
  const [c, setC] = useState<Config>(initial);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [avail, setAvail] = useState<Availability | null>(null);
  const [pinned, setPinned] = useState<Map<string, Question>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [blueprints, setBlueprints] = useState<Array<{ id: string; name: string; config: Config }>>([]);
  const { toast } = useUi();
  const table = pub?.difficultyTable ?? DEFAULT_TABLE;

  useEffect(() => {
    get<Template[]>("/templates").then((t) => {
      setTemplates(t);
      setC((cur) => ({ ...cur, templateId: cur.templateId || t.find((x) => x.isPersonalDefault)?.id || t.find((x) => x.isDefault)?.id || t[0]?.id || "" }));
    }).catch((e: unknown) => toast(errorMessage(e), { tone: "error" }));
    get<Array<{ id: string; name: string; config: Config }>>("/blueprints").then(setBlueprints).catch((e: unknown) => toast(errorMessage(e), { tone: "error" }));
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
  const mcqMarks = c.useMarksOverride ? c.marksOverride.mcq : 0;
  const descMarks = c.useMarksOverride ? c.marksOverride.descriptive : 0;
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
    difficultyMode: c.difficultyMode,
    level: c.level,
    custom: c.custom,
    filters: c.filters,
    marksOverride: c.useMarksOverride ? c.marksOverride : null,
    negativeMarkOverride: c.negativeMarkOverride === "" ? null : Number(c.negativeMarkOverride),
    sets: c.sets,
    shuffleOptions: c.shuffleOptions,
    order: c.selectionMode === "manual" ? "as_picked" : c.order,
    templateId: c.templateId,
    details: { ...c.details, title: c.details.title.trim() },
  });
  const generate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const p = await post<Paper>("/papers", payload());
      toast(`Paper ${p.publicId} saved in the Question Papers library`);
      navigate(`/papers/${p.id}${shareAfterSave ? "?share=1" : ""}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const canNext = (): string => {
    if (step === 0 && !c.details.title.trim()) return "Enter a title";
    if (step === 1 && c.selectionMode !== "manual" && c.mcqCount + c.descriptiveCount === 0) return "At least one count must be above 0";
    if (step === 1 && c.difficultyMode === "custom") {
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

  return (
    <>
      <PageHead crumbs={<><Link to="/papers">Question papers</Link> / New paper</>} title="Create a question paper" />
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
      <div className="row between wizard-nav">
        <Button onClick={() => {
          if (step === 0) navigate("/papers");
          else setStep(quickReview ? 1 : step - 1);
          setQuickReview(false);
        }}>{step === 0 ? "Cancel" : "Back"}</Button>
        <div className="row">
          {canNext() ? <span className="small" style={{ color: "var(--danger)" }}>{canNext()}</span> : null}
          {step === 4 ? <Check label="Set sharing access after saving" checked={shareAfterSave} onChange={setShareAfterSave} /> : null}
          {step === 1 && c.selectionMode === "auto" && c.filters === initial.filters ? (
            <Button disabled={!!canNext()} onClick={() => { setQuickReview(true); setStep(4); }}>Review with default scope</Button>
          ) : null}
          {step < 4 ? (
            <Button variant="primary" disabled={!!canNext()} onClick={() => setStep(step + 1)}>Next</Button>
          ) : (
            <Button variant="primary" busy={busy} onClick={() => void generate()}>Generate paper</Button>
          )}
        </div>
      </div>

      {step === 0 ? (
        <section className="card">
          <h2>Paper details</h2>
          <div className="grid cols-2">
            <TextField label="Title" value={c.details.title} onChange={(v) => setD({ title: v })} required autoFocus />
            <TextField label="Exam name" value={c.details.examName} onChange={(v) => setD({ examName: v })} placeholder="Mid-term examination" />
            <TextField label="Class or course" value={c.details.className} onChange={(v) => setD({ className: v })} />
            <TextField label="Subject" value={c.details.subject} onChange={(v) => setD({ subject: v })} />
            <TextField label="Date" type="date" value={c.details.date} onChange={(v) => setD({ date: v })} />
            <TextField label="Duration (minutes)" type="number" min={0} value={String(c.details.durationMinutes)} onChange={(v) => setD({ durationMinutes: Number(v) || 0 })} />
          </div>
          <TextField label="Additional instructions (optional)" multiline rows={3} value={c.details.instructions} onChange={(v) => setD({ instructions: v })} hint="Printed after the template's general instructions." />
          <div className="grid cols-3">
            <SelectField label="Template" value={c.templateId} onChange={(v) => set({ templateId: v })} options={templates.map((t) => ({ value: t.id, label: t.name + (t.isPersonalDefault ? " (my default)" : t.isDefault ? " (platform default)" : "") }))} />
            <SelectField label="Number of sets" value={String(c.sets)} onChange={(v) => set({ sets: Number(v) })}
              options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n === 1 ? "1 (Set A)" : `${n} (Sets A-${"ABCDE"[n - 1]})` }))} hint="Each set has shuffled order and its own answer key." />
            <SelectField label="Question order" value={c.order} onChange={(v) => set({ order: v })}
              options={[{ value: "difficulty", label: "Easy first, then by topic" }, { value: "random", label: "Random order" }, { value: "as_picked", label: "As picked (manual)" }]} />
          </div>
          {c.sets > 1 ? <Check label="Also shuffle options in sets B-E" checked={c.shuffleOptions} onChange={(v) => set({ shuffleOptions: v })} /> : null}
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
                if (b) setC((cur) => ({ ...cur, ...b.config, details: cur.details, templateId: cur.templateId }));
              }}>
                <option value="">Choose...</option>
                {blueprints.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
          ) : null}
          {c.selectionMode !== "manual" ? (
            <>
              <div className="grid cols-2">
                <TextField label="Number of MCQs" type="number" min={0} value={String(c.mcqCount)} onChange={(v) => set({ mcqCount: Math.max(0, Number(v) || 0) })} />
                <TextField label="Number of descriptive questions" type="number" min={0} value={String(c.descriptiveCount)} onChange={(v) => set({ descriptiveCount: Math.max(0, Number(v) || 0) })} />
              </div>
              <div className="field">
                <span className="label">Difficulty</span>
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
          <Check label="Use fixed marks per question instead of each question's own marks" checked={c.useMarksOverride} onChange={(v) => set({ useMarksOverride: v })} />
          {c.useMarksOverride ? (
            <div className="grid cols-2">
              <TextField label="Marks per MCQ" type="number" min={0} step="0.25" value={String(c.marksOverride.mcq)} onChange={(v) => set({ marksOverride: { ...c.marksOverride, mcq: Math.max(0, Number(v)) } })} hint="0 keeps the question's own marks." />
              <TextField label="Marks per descriptive question" type="number" min={0} step="0.5" value={String(c.marksOverride.descriptive)} onChange={(v) => set({ marksOverride: { ...c.marksOverride, descriptive: Math.max(0, Number(v)) } })} hint="0 keeps the question's own marks." />
            </div>
          ) : null}
          <TextField label="Override MCQ deduction" type="number" min={0} max={100} step="0.01" value={c.negativeMarkOverride}
            onChange={(v) => set({ negativeMarkOverride: v.startsWith("-") ? "0" : v })}
            hint="Leave blank to keep each question's deduction. Enter 0 to turn deductions off for this paper." />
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
          <dl className="kv">
            <dt>Title</dt><dd>{c.details.title}</dd>
            <dt>Mode</dt><dd>{c.selectionMode}</dd>
            <dt>Questions</dt>
            <dd>{c.selectionMode === "manual" ? `${pinnedMCQ.length} MCQ, ${pinnedDesc.length} descriptive` : `${c.mcqCount} MCQ, ${c.descriptiveCount} descriptive`}</dd>
            {c.selectionMode !== "manual" ? (<><dt>Difficulty</dt><dd>{c.difficultyMode === "level" ? `Level ${c.level} - ${difficultyLabel[c.level]}` : "Exact counts"}</dd></>) : null}
            {c.selectionMode === "mixed" ? (<><dt>Pinned</dt><dd>{pinned.size} question(s)</dd></>) : null}
            <dt>Sets</dt><dd>{c.sets}</dd>
            <dt>Template</dt><dd>{templates.find((t) => t.id === c.templateId)?.name ?? "Default"}</dd>
            {totalMarksEstimate !== undefined ? (<><dt>Total marks</dt><dd>{fmtMarks(totalMarksEstimate)}</dd></>) : null}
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

    </>
  );
}
