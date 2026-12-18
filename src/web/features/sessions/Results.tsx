import { Button, Empty, ErrorState, Loading, PageHead, Pagination, StatusBadge } from "../../components/ui";
import { downloadBlob, fmtDateTime, fmtDuration, fmtMarks, safeFileName } from "../../lib/format";
import { useApi, useListPage } from "../../lib/hooks";
import { Link } from "../../lib/router";
import type { Room } from "../../lib/types";
import { writeXlsx } from "../../lib/xlsx";

interface ResultRow {
  attemptId: string; name: string; email?: string; rollNumber?: string; guest: boolean; attemptNo: number; setCode: string; status: string;
  startedAt: string; submittedAt: string | null; timeTakenSeconds: number | null; mcqScore: number | null; descriptiveScore: number | null;
  totalScore: number | null; maxScore: number; tabSwitches: number;
}
interface Stat { itemId: string; number: number; section: string; stem: string; marks: number; answered: number; correct: number; accuracy: number; averageMarks: number }

/** Results with per-question accuracy; Excel is built in the browser (RM-10). */
export function Results({ id }: { id: string }): JSX.Element {
  const r = useApi<{ room: Room; rows: ResultRow[]; questions: Stat[] }>(`/rooms/${id}/results`);
  const participants = useListPage(r.data?.rows ?? [], 25);
  const accuracy = useListPage(r.data?.questions ?? [], 20);
  if (r.loading && !r.data) return <Loading />;
  if (r.error || !r.data) return <ErrorState error={r.error} onRetry={r.reload} />;
  const { room, rows, questions } = r.data;
  const exportExcel = async (): Promise<void> => {
    const blob = await writeXlsx([
      { name: "Results", rows: [["Name", "Email", "Roll number", "Guest", "Attempt", "Set", "Status", "Started", "Submitted", "Time taken (min)", "MCQ score", "Descriptive score", "Total", "Maximum", "Tab switches"],
        ...rows.map((x) => [x.name, x.email ?? "", x.rollNumber ?? "", x.guest ? "yes" : "no", x.attemptNo, x.setCode, x.status, x.startedAt, x.submittedAt ?? "",
          x.timeTakenSeconds !== null ? Math.round(x.timeTakenSeconds / 6) / 10 : "", x.mcqScore ?? "", x.descriptiveScore ?? "", x.totalScore ?? "", x.maxScore, x.tabSwitches])] },
      { name: "Per question", rows: [["No", "Section", "Question", "Marks", "Answered", "Correct / graded", "Accuracy %", "Average marks"],
        ...questions.map((q) => [q.number, q.section, q.stem, q.marks, q.answered, q.correct, q.section === "mcq" ? q.accuracy : "", q.section === "descriptive" ? q.averageMarks : ""])] },
    ]);
    downloadBlob(blob, `${safeFileName(room.title)}_results.xlsx`);
  };
  const graded = rows.filter((x) => x.totalScore !== null);
  const avg = graded.length ? graded.reduce((s, x) => s + (x.totalScore ?? 0), 0) / graded.length : 0;
  return (
    <>
      <PageHead crumbs={<><Link to="/sessions">Online sessions</Link> / <Link to={`/sessions/${id}`}>{room.title}</Link> / Results</>} title="Results"
        actions={<Button icon="download" onClick={() => void exportExcel()} disabled={!rows.length}>Export to Excel</Button>} />
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="n">{rows.length}</div><div className="l">Participants</div></div>
        <div className="stat"><div className="n">{room.counts.submitted}</div><div className="l">Submitted</div></div>
        <div className="stat"><div className="n">{fmtMarks(Math.round(avg * 100) / 100)}</div><div className="l">Average score</div></div>
        <div className="stat"><div className="n">{room.counts.awaitingGrading ?? room.counts.submitted - room.counts.graded}</div><div className="l">Awaiting grading</div></div>
      </div>
      <Pagination {...participants.controls} label="Participants pagination" />
      {rows.length === 0 ? <div className="card"><Empty title="No participants yet" /></div> : (
        <div className="table-wrap" style={{ marginBottom: 16 }}>
          <table className="rtable">
            <thead><tr><th>Name</th><th>Status</th><th>Score</th><th>Time taken</th><th>Submitted</th><th>Set</th><th>Tab switches</th></tr></thead>
            <tbody>
              {participants.items.map((x) => (
                <tr key={x.attemptId}>
                  <td data-label="Name">{x.name}{x.guest ? <span className="muted small"> (guest)</span> : null}<div className="small muted">{x.rollNumber || x.email}</div></td>
                  <td data-label="Status"><StatusBadge status={x.status} /></td>
                  <td data-label="Score">{x.totalScore !== null ? `${fmtMarks(x.totalScore)} / ${fmtMarks(x.maxScore)}` : "-"}</td>
                  <td data-label="Time taken">{x.timeTakenSeconds !== null ? fmtDuration(x.timeTakenSeconds) : "-"}</td>
                  <td data-label="Submitted">{fmtDateTime(x.submittedAt)}</td>
                  <td data-label="Set">{x.setCode}</td>
                  <td data-label="Tab switches">{x.tabSwitches}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <section className="card">
        <h2>Per-question accuracy</h2>
        <Pagination {...accuracy.controls} label="Question accuracy pagination" />
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>No</th><th>Question</th><th>Answered</th><th>Result</th></tr></thead>
            <tbody>
              {accuracy.items.map((q) => (
                <tr key={q.itemId}>
                  <td data-label="No">{q.number}</td>
                  <td data-label="Question" className="stem">{q.stem}</td>
                  <td data-label="Answered">{q.answered}</td>
                  <td data-label="Result" style={{ minWidth: 160 }}>
                    {q.section === "mcq" ? (
                      <><div className="progress"><div style={{ width: `${q.accuracy}%` }} /></div><span className="small">{q.accuracy}% correct</span></>
                    ) : <span className="small">Average {fmtMarks(q.averageMarks)} / {fmtMarks(q.marks)} ({q.correct} graded)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
