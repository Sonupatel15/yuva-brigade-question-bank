import { Button, Empty, ErrorState, Loading, PageHead, Pagination, useUi } from "../../components/ui";
import { errorMessage, post } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { useCursorPage } from "../../lib/hooks";
import { Link } from "../../lib/router";
import type { Question } from "../../lib/types";
import { QuestionStem } from "./QuestionList";

export function RecycleBin(): JSX.Element {
  const list = useCursorPage<Question>("/questions/deleted", { limit: 25 });
  const { toast } = useUi();
  return (
    <>
      <PageHead crumbs={<><Link to="/questions">Question bank</Link> / Recycle bin</>} title="Recycle bin" />
      <p className="muted">Deleted questions are never removed from the database. Restore one to use it again. Restore is blocked if an active duplicate was added in the meantime.</p>
      <Pagination {...list.controls} />
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {list.data && list.data.items.length === 0 ? (
        <div className="card">
          <Empty icon="trash" title="The recycle bin is empty" />
        </div>
      ) : null}
      {list.data?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead>
              <tr>
                <th>Question</th>
                <th>Type</th>
                <th>Deleted</th>
                <th className="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((q) => (
                <tr key={q.id}>
                  <td data-label="Question">
                    <QuestionStem q={q} />
                  </td>
                  <td data-label="Type">{q.type === "descriptive" ? "Descriptive" : "MCQ"}</td>
                  <td data-label="Deleted">{fmtDateTime(q.deletedAt)}</td>
                  <td className="actions" data-label="">
                    <Button size="sm" icon="restore" onClick={async () => {
                      try {
                        await post(`/questions/${q.id}/restore`);
                        toast("Question restored");
                        list.reload();
                      } catch (e) {
                        toast(errorMessage(e), { tone: "error" });
                      }
                    }}>
                      Restore
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
