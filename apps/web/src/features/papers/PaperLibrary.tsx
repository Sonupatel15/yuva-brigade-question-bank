import { useEffect, useState } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Empty, ErrorState, Field, LoadMore, Loading, PageHead, StatusBadge } from "../../components/ui";
import { get, qs } from "../../lib/api";
import { fmtDate, fmtMarks } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import { Link } from "../../lib/router";
import { useTaxonomy } from "../../lib/taxonomy";
import type { Page, Paper } from "../../lib/types";

/** Question Papers library (spec 4.6). */
export function PaperLibrary(): JSX.Element {
  const tax = useTaxonomy();
  const [f, setF] = useState({ q: "", status: "", hasSession: "", subject: "", from: "", to: "" });
  const df = useDebounced(f, 300);
  const [page, setPage] = useState<Page<Paper> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const base = { ...df, limit: 30 };
  const key = JSON.stringify(base);
  const load = (): void => {
    setError(null);
    get<Page<Paper>>(`/papers${qs(base)}`).then(setPage).catch(setError);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [key]);
  return (
    <>
      <PageHead title="Question papers" actions={<Link className="btn primary" to="/papers/new"><Icon name="plus" size={18} /> New paper</Link>} />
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
        <Field label="Subject" htmlFor="psub">
          <select id="psub" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })}>
            <option value="">All</option>
            {tax?.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Created from" htmlFor="pf"><input id="pf" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
      </div>
      {error ? <ErrorState error={error} onRetry={load} /> : null}
      {!page && !error ? <Loading /> : null}
      {page?.items.length === 0 ? (
        <div className="card"><Empty icon="paper" title="No question papers yet"><p>Every generated paper is saved here automatically with a unique ID.</p><Link className="btn primary" to="/papers/new">Create a paper</Link></Empty></div>
      ) : null}
      {page?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead>
              <tr><th>ID</th><th>Title</th><th>Mode</th><th>Questions</th><th>Marks</th><th>Level</th><th>Status</th><th>Created</th><th>Sessions</th></tr>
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <LoadMore next={page?.nextCursor} busy={busy} onMore={async () => {
        if (!page?.nextCursor) return;
        setBusy(true);
        const n = await get<Page<Paper>>(`/papers${qs({ ...base, cursor: page.nextCursor })}`);
        setPage({ ...n, items: [...page.items, ...n.items] });
        setBusy(false);
      }} />
      <p className="small muted" style={{ marginTop: 12 }}>Drafts that are never kept, finalised, exported or linked to a session are cleaned up automatically after the retention period.</p>
      <Button variant="ghost" onClick={() => setF({ q: "", status: "", hasSession: "", subject: "", from: "", to: "" })}>Reset filters</Button>
    </>
  );
}
