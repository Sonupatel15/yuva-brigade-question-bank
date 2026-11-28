import { Empty, ErrorState, Loading, PageHead, Pagination, StatusBadge } from "../../components/ui";
import { fmtDateTime, fmtMarks } from "../../lib/format";
import { useApi, useListPage } from "../../lib/hooks";
import { Link } from "../../lib/router";

interface MyAttempt { attemptId: string; roomTitle: string; roomCode: string; status: string; startedAt: string; submittedAt: string | null; totalScore: number | null; maxScore: number; released: boolean }

export function MyTests(): JSX.Element {
  const list = useApi<MyAttempt[]>("/me/attempts");
  const page = useListPage(list.data ?? [], 20);
  return (
    <>
      <PageHead title="My tests" actions={<Link className="btn primary" to="/join">Join a test</Link>} />
      <Pagination {...page.controls} />
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {list.data?.length === 0 ? <div className="card"><Empty icon="list" title="No tests yet"><p>Ask your teacher for a session code.</p></Empty></div> : null}
      {list.data?.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>Test</th><th>Status</th><th>Score</th><th>Started</th><th className="actions" /></tr></thead>
            <tbody>
              {page.items.map((a) => (
                <tr key={a.attemptId}>
                  <td data-label="Test">{a.roomTitle} <span className="mono small muted">{a.roomCode}</span></td>
                  <td data-label="Status"><StatusBadge status={a.status} /></td>
                  <td data-label="Score">{a.released && a.totalScore !== null ? `${fmtMarks(a.totalScore)} / ${fmtMarks(a.maxScore)}` : a.status === "in_progress" ? "-" : "Not released yet"}</td>
                  <td data-label="Started">{fmtDateTime(a.startedAt)}</td>
                  <td className="actions" data-label=""><Link className="btn sm" to={`/test/${a.attemptId}`}>{a.status === "in_progress" ? "Continue" : "View"}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
