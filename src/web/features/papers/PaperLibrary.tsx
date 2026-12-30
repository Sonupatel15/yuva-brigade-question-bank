import { useState } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Empty, ErrorState, Field, Loading, PageHead, Pagination, StatusBadge, useUi } from "../../components/ui";
import { del, errorMessage } from "../../lib/api";
import { fmtDate, fmtMarks } from "../../lib/format";
import { useCursorPage, useDebounced } from "../../lib/hooks";
import { Link } from "../../lib/router";
import { useResourceActions } from "../../lib/staffAccess";
import type { Paper } from "../../lib/types";
import { LanguageFilter } from "../questions/filters";

/** Question Papers library (spec 4.6). */
export function PaperLibrary(): JSX.Element {
  const getActions = useResourceActions("papers");
  const [f, setF] = useState({ q: "", status: "", hasSession: "", from: "", to: "", language: "" });
  const df = useDebounced(f, 300);
  const { data: page, error, loading, reload, controls } = useCursorPage<Paper>("/papers", { ...df, limit: 25 });
  const { confirm, toast } = useUi();
  const remove = async (paper: Paper): Promise<void> => {
    if (!(await confirm({ title: "Delete paper?", message: `${paper.publicId} will be removed from the library. Close or delete any active, scheduled, or draft sessions first.`, confirmLabel: "Delete", danger: true }))) return;
    try {
      await del(`/papers/${paper.id}`);
      reload();
      toast("Paper deleted");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Question papers" actions={<>
        <Link className="btn primary" to="/papers/new"><Icon name="plus" size={18} /> New paper</Link>
        <Link className="btn icon" to="/papers/new-sets" title="Multiple sets: different question combinations per set, with a similarity limit"
          aria-label="New paper with multiple sets (different question combinations)"><Icon name="layers" size={18} /></Link>
      </>} />
      <div className="filters">
        <Field label="Search ID or title" htmlFor="pq"><input id="pq" type="search" value={f.q} placeholder="QP-2026-000123" onChange={(e) => setF({ ...f, q: e.target.value })} /></Field>
        <Field label="Status" htmlFor="ps">
          <select id="ps" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">All</option><option value="draft">Draft</option><option value="kept">Kept</option><option value="finalised">Finalised</option>
          </select>
        </Field>
        <Field label="Online session" htmlFor="ph">
          <select id="ph" value={f.hasSession} onChange={(e) => setF({ ...f, hasSession: e.target.value })}>
            <option value="">Any</option><option value="yes">Has a session</option><option value="no">No session</option>
          </select>
        </Field>
        <Field label="Created from" htmlFor="pf"><input id="pf" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="Created to" htmlFor="pt"><input id="pt" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <LanguageFilter selected={f.language ? f.language.split(",") : []} onChange={(languages) => setF({ ...f, language: languages.join(",") })} />
      </div>
      <Pagination {...controls} />
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {loading ? <Loading /> : null}
      {page?.items.length === 0 ? (
        <div className="card"><Empty icon="paper" title="No question papers yet"><p>Every generated paper is saved here automatically with a unique ID.</p><Link className="btn primary" to="/papers/new">Create a paper</Link></Empty></div>
      ) : null}
      {page?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead>
              <tr><th>ID</th><th>Title</th><th>Mode</th><th>Questions</th><th>Marks</th><th>Level</th><th>Status</th><th>Created</th><th>Sessions</th><th className="actions">Actions</th></tr>
            </thead>
            <tbody>
              {page.items.map((p) => (
                <tr key={p.id}>
                  <td data-label="ID" className="mono nowrap"><Link to={`/papers/${p.id}`}>{p.publicId}</Link></td>
                  <td data-label="Title"><Link to={`/papers/${p.id}`} style={{ color: "inherit" }}>{p.title}</Link></td>
                  <td data-label="Mode">{p.selectionMode}</td>
                  <td data-label="Questions" className="nowrap">{p.mcqCount} MCQ, {p.descriptiveCount} desc.</td>
                  <td data-label="Marks">{fmtMarks(p.totalMarks)}</td>
                  <td data-label="Level">{p.level || "custom"}</td>
                  <td data-label="Status"><StatusBadge status={p.status} /></td>
                  <td data-label="Created" className="nowrap">{fmtDate(p.createdAt)}<div className="small muted">{p.createdByName}</div></td>
                  <td data-label="Sessions">
                    {p.rooms.length ? p.rooms.map((r) => (
                      <div key={r.id}><Link to={`/sessions/${r.id}`} className="mono">{r.code}</Link> <Badge tone={r.status === "open" ? "green" : "gray"}>{r.status}</Badge></div>
                    )) : <span className="muted">-</span>}
                  </td>
                  <td className="actions" data-label="">
                    {getActions(p).canDelete ? <Button size="sm" variant="danger" icon="trash" disabled={p.rooms.some((r) => ["open", "scheduled", "draft"].includes(r.status))} onClick={() => void remove(p)}>Delete</Button> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="small muted" style={{ marginTop: 12 }}>Drafts that are never kept, finalised, exported or linked to a session are cleaned up automatically after the retention period.</p>
      <Button variant="ghost" onClick={() => setF({ q: "", status: "", hasSession: "", from: "", to: "", language: "" })}>Reset filters</Button>
    </>
  );
}
