import { useEffect, useState } from "react";
import { Badge, Button, Empty, ErrorState, Loading, PageHead, StatusBadge, useUi } from "../../components/ui";
import { errorMessage, put } from "../../lib/api";
import { fmtMarks } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import { Link } from "../../lib/router";
import type { PaperItem, Room } from "../../lib/types";

interface GradingAttempt {
  attemptId: string;
  name: string;
  status: string;
  answers: Record<string, string>;
  grades: Record<string, { marks: number; feedback?: string }>;
  pending: number;
  /** Descriptive questions this student wrote an answer for. 0 means there is nothing to grade. */
  answeredCount?: number;
}

interface Queue {
  room: Room;
  items: PaperItem[];
  attempts: GradingAttempt[];
}

const answered = (a: GradingAttempt): number => a.answeredCount ?? Object.keys(a.answers).length;

/** Student answer beside the model answer; marks and feedback per answered question (RM-09). */
export function Grading({ id }: { id: string }): JSX.Element {
  const q = useApi<Queue>(`/rooms/${id}/grading`);
  const [current, setCurrent] = useState<string>("");
  const [draft, setDraft] = useState<Record<string, { marks: string; feedback: string }>>({});
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const attempts = q.data?.attempts ?? [];
  const gradable = attempts.filter((a) => answered(a) > 0);
  const toGrade = gradable.filter((a) => a.pending > 0);
  const graded = gradable.filter((a) => a.pending === 0);
  const nothing = attempts.filter((a) => answered(a) === 0);
  const att = gradable.find((a) => a.attemptId === current) ?? toGrade[0] ?? graded[0];
  useEffect(() => {
    if (!att) return;
    const d: Record<string, { marks: string; feedback: string }> = {};
    for (const it of q.data?.items ?? []) {
      const g = att.grades[it.id];
      d[it.id] = { marks: g ? String(g.marks) : "", feedback: g?.feedback ?? "" };
    }
    setDraft(d);
  }, [att, q.data]);
  if (q.loading && !q.data) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  const items = q.data.items;
  const save = async (): Promise<void> => {
    if (!att) return;
    const grades: Record<string, { marks: number; feedback: string }> = {};
    for (const [itemId, v] of Object.entries(draft)) if (v.marks !== "" && att.answers[itemId] !== undefined) grades[itemId] = { marks: Number(v.marks), feedback: v.feedback };
    setBusy(true);
    try {
      const r = await put<{ totalScore: number; graded: boolean }>(`/attempts/${att.attemptId}/grades`, { grades });
      toast(`Saved. Total ${fmtMarks(r.totalScore)}${r.graded ? " (fully graded)" : ""}`);
      q.reload();
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const person = (a: GradingAttempt): JSX.Element => (
    <Button key={a.attemptId} className="grading-person" variant={a.attemptId === att?.attemptId ? "primary" : "default"}
      aria-pressed={a.attemptId === att?.attemptId} onClick={() => setCurrent(a.attemptId)}>
      <span>{a.name}</span>{a.pending ? <Badge tone="amber">{a.pending} to grade</Badge> : <Badge tone="green">Done</Badge>}
    </Button>
  );
  const answeredItems = att ? items.filter((it) => att.answers[it.id] !== undefined) : [];
  const unanswered = att ? items.map((it, i) => ({ it, n: i + 1 })).filter(({ it }) => att.answers[it.id] === undefined) : [];
  return (
    <>
      <PageHead crumbs={<><Link to="/sessions">Online sessions</Link> / <Link to={`/sessions/${id}`}>{q.data.room.title}</Link> / Grading</>} title="Grade descriptive answers" />
      {items.length === 0 ? <div className="card"><Empty title="This paper has no descriptive questions">MCQs are graded automatically.</Empty></div> : null}
      {items.length > 0 && attempts.length === 0 ? <div className="card"><Empty title="No submitted attempts yet" /></div> : null}
      {items.length > 0 && attempts.length > 0 && !gradable.length ? (
        <div className="card">
          <Empty title="Nothing to grade">
            None of the {attempts.length} submitted {attempts.length === 1 ? "attempt has" : "attempts have"} a descriptive answer. Unanswered questions score 0, so MCQ scores are final.
          </Empty>
        </div>
      ) : null}
      {items.length > 0 && att ? (
        <div className="split aside-main">
          <aside className="card grading-people" aria-label="Participants">
            <h2>Participants</h2>
            {toGrade.length ? <><h3>To grade ({toGrade.length})</h3>{toGrade.map(person)}</> : null}
            {graded.length ? <><h3>Graded ({graded.length})</h3>{graded.map(person)}</> : null}
            {nothing.length ? (
              <details>
                <summary className="small muted">No descriptive answers ({nothing.length})</summary>
                <p className="small muted">These students wrote no descriptive answers, so there is nothing to grade. Their MCQ score is final.</p>
                <ul className="grading-none">{nothing.map((a) => <li key={a.attemptId}>{a.name}</li>)}</ul>
              </details>
            ) : null}
          </aside>
          <section>
            <div className="row" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>{att.name}</h2><StatusBadge status={att.status} /></div>
            {unanswered.length ? (
              <p className="small muted">Not answered (0 marks, nothing to grade): {unanswered.map(({ n }) => `Q${n}`).join(", ")}</p>
            ) : null}
            {answeredItems.map((it) => {
              const n = items.indexOf(it) + 1;
              return (
                <div key={it.id} className="card">
                  <h3>Q{n}. <span className="pre" style={{ fontWeight: 400 }}>{it.stem}</span> <span className="muted">[{fmtMarks(it.marks)}]</span></h3>
                  <div className="split">
                    <div><div className="small muted">Student answer</div><div className="answer-pane">{att.answers[it.id]}</div></div>
                    <div><div className="small muted">Model answer</div><div className="answer-pane model">{it.modelAnswer}</div></div>
                  </div>
                  <div className="grade-inputs">
                    <label className="stack marks" style={{ gap: 4 }}><span className="small">Marks (0-{fmtMarks(it.marks)})</span>
                      <input type="number" min={0} max={it.marks} step={0.5} value={draft[it.id]?.marks ?? ""} onChange={(e) => setDraft({ ...draft, [it.id]: { ...draft[it.id], marks: e.target.value } })} /></label>
                    <label className="stack feedback" style={{ gap: 4 }}><span className="small">Feedback (optional)</span>
                      <input value={draft[it.id]?.feedback ?? ""} onChange={(e) => setDraft({ ...draft, [it.id]: { ...draft[it.id], feedback: e.target.value } })} /></label>
                  </div>
                </div>
              );
            })}
            <div className="row end"><Button variant="primary" busy={busy} onClick={() => void save()}>Save grades</Button></div>
          </section>
        </div>
      ) : null}
    </>
  );
}
