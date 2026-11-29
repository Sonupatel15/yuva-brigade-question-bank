import { useEffect, useState } from "react";
import { Badge, Button, Empty, ErrorState, Loading, PageHead, StatusBadge, useUi } from "../../components/ui";
import { errorMessage, put } from "../../lib/api";
import { fmtMarks } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import { Link } from "../../lib/router";
import type { PaperItem, Room } from "../../lib/types";

interface Queue {
  room: Room;
  items: PaperItem[];
  attempts: Array<{ attemptId: string; name: string; status: string; answers: Record<string, string>; grades: Record<string, { marks: number; feedback?: string }>; pending: number }>;
}

/** Student answer beside the model answer; marks and feedback per question (RM-09). */
export function Grading({ id }: { id: string }): JSX.Element {
  const q = useApi<Queue>(`/rooms/${id}/grading`);
  const [current, setCurrent] = useState<string>("");
  const [draft, setDraft] = useState<Record<string, { marks: string; feedback: string }>>({});
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const att = q.data?.attempts.find((a) => a.attemptId === current) ?? q.data?.attempts[0];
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
  return (
    <>
      <PageHead crumbs={<><Link to="/sessions">Online sessions</Link> / <Link to={`/sessions/${id}`}>{q.data.room.title}</Link> / Grading</>} title="Grade descriptive answers" />
      {q.data.items.length === 0 ? <div className="card"><Empty title="This paper has no descriptive questions">MCQs are graded automatically.</Empty></div> : null}
      {q.data.items.length > 0 && q.data.attempts.length === 0 ? <div className="card"><Empty title="No submitted attempts yet" /></div> : null}
      {q.data.items.length > 0 && att ? (
        <div className="split aside-main">
          <aside className="card">
            <h2>Participants</h2>
            {q.data.attempts.map((a) => (
              <button key={a.attemptId} className={`btn ${a.attemptId === att.attemptId ? "primary" : ""}`} style={{ width: "100%", justifyContent: "space-between", marginBottom: 6 }} onClick={() => setCurrent(a.attemptId)}>
                <span>{a.name}</span>{a.pending ? <Badge tone="amber">{a.pending} to grade</Badge> : <Badge tone="green">done</Badge>}
              </button>
            ))}
          </aside>
          <section>
            <div className="row" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>{att.name}</h2><StatusBadge status={att.status} /></div>
            {q.data.items.map((it, i) => (
              <div key={it.id} className="card">
                <h3>Q{i + 1}. <span className="pre" style={{ fontWeight: 400 }}>{it.stem}</span> <span className="muted">[{fmtMarks(it.marks)}]</span></h3>
                <div className="split">
                  <div><div className="small muted">Student answer</div><div className="pre" style={{ background: "#f6f9fa", padding: 10, borderRadius: 8, minHeight: 60 }}>{att.answers[it.id] ?? <em className="muted">Not answered (scores 0)</em>}</div></div>
                  <div><div className="small muted">Model answer</div><div className="pre" style={{ background: "var(--success-50)", padding: 10, borderRadius: 8, minHeight: 60 }}>{it.modelAnswer}</div></div>
                </div>
                {att.answers[it.id] !== undefined ? (
                  <div className="row" style={{ marginTop: 10, alignItems: "flex-end" }}>
                    <label className="stack" style={{ gap: 4, width: 120 }}><span className="small">Marks (0-{fmtMarks(it.marks)})</span>
                      <input type="number" min={0} max={it.marks} step={0.5} value={draft[it.id]?.marks ?? ""} onChange={(e) => setDraft({ ...draft, [it.id]: { ...draft[it.id], marks: e.target.value } })} /></label>
                    <label className="stack" style={{ gap: 4, flex: 1, minWidth: 200 }}><span className="small">Feedback (optional)</span>
                      <input value={draft[it.id]?.feedback ?? ""} onChange={(e) => setDraft({ ...draft, [it.id]: { ...draft[it.id], feedback: e.target.value } })} /></label>
                  </div>
                ) : null}
              </div>
            ))}
            <div className="row end"><Button variant="primary" busy={busy} onClick={() => void save()}>Save grades</Button></div>
          </section>
        </div>
      ) : null}
    </>
  );
}
