import { useState } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Difficulty, ErrorState, Loading, PageHead, useUi } from "../../components/ui";
import { del, errorMessage, post } from "../../lib/api";
import { difficultyLabel, fmtDateTime, fmtMarks } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import { Link, navigate } from "../../lib/router";
import type { Question } from "../../lib/types";
import { inclusionLabel } from "./filters";

interface Version {
  versionNo: number;
  snapshot: { stem: string; options?: Array<{ text: string; correct: boolean }>; modelAnswer?: string; marks: number; difficulty: number };
  createdAt: string;
  createdByName: string;
}

export function QuestionView({ id }: { id: string }): JSX.Element {
  const q = useApi<Question>(`/questions/${id}`);
  const versions = useApi<Version[]>(`/questions/${id}/versions`);
  const [busy, setBusy] = useState(false);
  const { toast, confirm } = useUi();
  if (q.loading && !q.data) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  const d = q.data;
  const deleted = !!d.deletedAt;
  const restoreVersion = async (n: number): Promise<void> => {
    if (!(await confirm({ title: `Restore version ${n}?`, message: "The current content is kept in the history.", confirmLabel: "Restore" }))) return;
    try {
      await post(`/questions/${id}/versions/${n}/restore`);
      q.reload();
      versions.reload();
      toast(`Version ${n} restored`);
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link to="/questions">Question bank</Link> / Question
          </>
        }
        title={d.type === "descriptive" ? "Descriptive question" : d.type === "mcq_multi" ? "MCQ (multiple answers)" : "MCQ"}
        actions={
          deleted ? (
            <Button variant="primary" icon="restore" busy={busy} onClick={async () => {
              setBusy(true);
              try {
                await post(`/questions/${id}/restore`);
                q.reload();
                toast("Question restored");
              } catch (e) {
                toast(errorMessage(e), { tone: "error" });
              } finally {
                setBusy(false);
              }
            }}>
              Restore
            </Button>
          ) : (
            <>
              <Button variant="danger" icon="trash" onClick={async () => {
                if (!(await confirm({ title: "Delete question?", message: "It moves to the recycle bin.", confirmLabel: "Delete", danger: true }))) return;
                await del(`/questions/${id}`);
                toast("Question deleted");
                navigate("/questions");
              }}>
                Delete
              </Button>
              <Link className="btn primary" to={`/questions/${id}/edit`}>
                <Icon name="edit" size={18} /> Edit
              </Link>
            </>
          )
        }
      />
      {deleted ? <div className="alert warn">This question is in the recycle bin.</div> : null}
      <div className="split">
        <section className="card">
          <p className="pre" style={{ fontSize: "1.08rem" }}>{d.stem}</p>
          {d.options ? (
            <ol type="A" style={{ paddingLeft: 24 }}>
              {d.options.map((o, i) => (
                <li key={i} style={{ marginBottom: 6, fontWeight: o.correct ? 700 : 400, color: o.correct ? "var(--success)" : undefined }}>
                  {o.text} {o.correct ? <Badge tone="green">correct</Badge> : null}
                </li>
              ))}
            </ol>
          ) : null}
          {d.modelAnswer ? (
            <>
              <h3>Model answer</h3>
              <p className="pre">{d.modelAnswer}</p>
            </>
          ) : null}
          {d.explanation ? (
            <>
              <h3>Explanation</h3>
              <p className="pre">{d.explanation}</p>
            </>
          ) : null}
          {d.notes ? (
            <div className="alert info">
              <strong>Internal note:</strong> {d.notes}
            </div>
          ) : null}
        </section>
        <section className="card">
          <dl className="kv">
            <dt>Difficulty</dt>
            <dd>
              <Difficulty value={d.difficulty} /> {d.difficulty} - {difficultyLabel[d.difficulty]}
            </dd>
            <dt>Marks</dt>
            <dd>{fmtMarks(d.marks)}</dd>
            {d.type !== "descriptive" ? <><dt>Deduction per wrong answer</dt><dd>{fmtMarks(d.negativeMark)}</dd></> : null}
            <dt>Subjects</dt>
            <dd>{d.subjects.join("; ") || "-"}</dd>
            <dt>Topics</dt>
            <dd>{d.topics.map((topic) => topic.replace(/^>\s*/, "")).join("; ") || "-"}</dd>
            <dt>Tags</dt>
            <dd>{d.tags.length ? d.tags.map((t) => t.name).join(", ") : "-"}</dd>
            <dt>Status</dt>
            <dd>{d.status}</dd>
            <dt>Include in paper</dt>
            <dd>{inclusionLabel(d.inclusion)}</dd>
            {d.type === "mcq_multi" ? (
              <>
                <dt>Scoring</dt>
                <dd>{d.scoringMode === "partial" ? "Partial credit" : "All or nothing"}</dd>
              </>
            ) : null}
            <dt>Used in</dt>
            <dd>{d.usedInPapers ?? 0} paper(s), counted {d.usageCount} time(s)</dd>
            <dt>Created</dt>
            <dd>
              {fmtDateTime(d.createdAt)} {d.createdByName ? `by ${d.createdByName}` : ""}
            </dd>
            <dt>Version</dt>
            <dd>{d.version}</dd>
          </dl>
          <h3 style={{ marginTop: 20 }}>History</h3>
          {versions.data?.length ? (
            <ul style={{ listStyle: "none", padding: 0 }}>
              {versions.data.map((v) => (
                <li key={v.versionNo} style={{ borderTop: "1px solid var(--border)", padding: "10px 0" }}>
                  <div className="row between">
                    <strong>Version {v.versionNo}</strong>
                    {!deleted ? (
                      <Button size="sm" icon="restore" onClick={() => void restoreVersion(v.versionNo)}>
                        Restore
                      </Button>
                    ) : null}
                  </div>
                  <div className="small muted">
                    {fmtDateTime(v.createdAt)} {v.createdByName ? `by ${v.createdByName}` : ""}
                  </div>
                  <div className="small pre">{v.snapshot.stem.slice(0, 200)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">No earlier versions.</p>
          )}
        </section>
      </div>
    </>
  );
}
