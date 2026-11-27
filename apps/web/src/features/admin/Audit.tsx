import { useEffect, useState } from "react";
import { Button, Dialog, ErrorState, Field, LoadMore, Loading, PageHead } from "../../components/ui";
import { get, qs } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { Page } from "../../lib/types";

interface AuditRow { id: string; occurredAt: string; actorName?: string; actorRole: string | null; actorId: string | null; action: string; entityType: string | null; entityId: string | null; before?: unknown; after?: unknown; ip?: string }

/** Append-only audit log (spec 12.3). Admins and managers (read only). */
export function Audit(): JSX.Element {
  const [f, setF] = useState({ action: "", entityType: "", from: "", to: "" });
  const df = useDebounced(f, 300);
  const [page, setPage] = useState<Page<AuditRow> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<AuditRow | null>(null);
  useEffect(() => {
    setPage(null);
    get<Page<AuditRow>>(`/audit-logs${qs({ ...df, limit: 50 })}`).then(setPage).catch(setError);
  }, [df]);
  return (
    <>
      <PageHead title="Audit log" />
      <div className="filters even-4">
        <Field label="Action starts with" htmlFor="aa"><input id="aa" value={f.action} placeholder="auth., papers., rooms." onChange={(e) => setF({ ...f, action: e.target.value })} /></Field>
        <Field label="Entity type" htmlFor="ae"><select id="ae" value={f.entityType} onChange={(e) => setF({ ...f, entityType: e.target.value })}>
          <option value="">All</option>{["user", "question", "paper", "room", "attempt", "import_batch", "template", "settings", "mail_sender"].map((x) => <option key={x}>{x}</option>)}
        </select></Field>
        <Field label="From" htmlFor="af"><input id="af" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="To" htmlFor="at"><input id="at" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
      </div>
      {error ? <ErrorState error={error} /> : null}
      {!page && !error ? <Loading /> : null}
      {page ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Entity</th><th /></tr></thead>
            <tbody>
              {page.items.map((r) => (
                <tr key={r.id}>
                  <td data-label="When" className="nowrap">{fmtDateTime(r.occurredAt)}</td>
                  <td data-label="Who">{r.actorName || r.actorId || "system"} <span className="small muted">{r.actorRole}</span></td>
                  <td data-label="Action" className="mono small">{r.action}</td>
                  <td data-label="Entity" className="small">{r.entityType} <span className="mono muted">{r.entityId?.slice(0, 8)}</span></td>
                  <td className="actions" data-label="">{r.before || r.after ? <Button size="sm" onClick={() => setOpen(r)}>Details</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <LoadMore next={page?.nextCursor} onMore={async () => {
        if (!page?.nextCursor) return;
        const n = await get<Page<AuditRow>>(`/audit-logs${qs({ ...df, limit: 50, cursor: page.nextCursor })}`);
        setPage({ ...n, items: [...page.items, ...n.items] });
      }} />
      {open ? (
        <Dialog title={open.action} wide onClose={() => setOpen(null)}>
          <div className="split">
            <div><h3>Before</h3><pre className="small" style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(open.before ?? null, null, 2)}</pre></div>
            <div><h3>After</h3><pre className="small" style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(open.after ?? null, null, 2)}</pre></div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
