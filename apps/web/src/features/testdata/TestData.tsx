import { Fragment, useEffect, useState } from "react";
import { Button, ErrorState, Loading, PageHead, Tabs, useUi } from "../../components/ui";
import { del, errorMessage, get, patch, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { Link } from "../../lib/router";
import { refreshTaxonomy } from "../../lib/taxonomy";
import type { RowError } from "../../lib/types";

type Kind = "mcq" | "descriptive";
type Row = Record<string, string | number | null | undefined | RowError[]> & { id: string; version: number; errors?: RowError[]; promotedQuestionId?: string | null };

const columns: Record<Kind, Array<{ key: string; label: string; wide?: boolean; num?: boolean }>> = {
  mcq: [
    { key: "slNo", label: "Sl No", num: true },
    { key: "question", label: "Questions", wide: true },
    { key: "option1", label: "Option 1" },
    { key: "option2", label: "Option 2" },
    { key: "option3", label: "Option 3" },
    { key: "option4", label: "Option 4" },
    { key: "correctAnswer", label: "Correct Answer" },
    { key: "difficulty", label: "Difficulty (1-5)", num: true },
    { key: "marks", label: "Marks", num: true },
    { key: "notes", label: "Notes/Comment" },
    { key: "option5", label: "Option 5" },
    { key: "option6", label: "Option 6" },
    { key: "subject", label: "Subject" },
    { key: "topic", label: "Topic" },
    { key: "tags", label: "Tags" },
    { key: "explanation", label: "Explanation" },
    { key: "source", label: "Source" },
  ],
  descriptive: [
    { key: "slNo", label: "Sl No", num: true },
    { key: "question", label: "Questions", wide: true },
    { key: "answer", label: "Answers", wide: true },
    { key: "difficulty", label: "Difficulty (1-5)", num: true },
    { key: "marks", label: "Marks", num: true },
    { key: "notes", label: "Notes/Comment" },
    { key: "subject", label: "Subject" },
    { key: "topic", label: "Topic" },
    { key: "tags", label: "Tags" },
    { key: "source", label: "Source" },
  ],
};

function toBody(kind: Kind, r: Row): Record<string, unknown> {
  const body: Record<string, unknown> = { version: r.version };
  for (const c of columns[kind]) {
    const v = r[c.key];
    body[c.key] = c.num ? (v === "" || v === null || v === undefined ? null : Number(v)) : (v ?? "");
  }
  return body;
}

/** Editable practice tables with the same columns as the Excel sheets (spec 3.6). */
export function TestData(): JSX.Element {
  const [kind, setKind] = useState<Kind>("mcq");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState("");
  const { can } = useAuth();
  const { toast, confirm } = useUi();
  const canEdit = can("questions.edit");
  const load = (): void => {
    setRows(null);
    setDirty(new Set());
    setSelected(new Set());
    get<Row[]>(`/test-data/${kind}`).then(setRows).catch(setError);
  };
  useEffect(load, [kind]);

  const edit = (id: string, key: string, value: string): void => {
    setRows((rs) => rs?.map((r) => (r.id === id ? { ...r, [key]: value } : r)) ?? null);
    setDirty((d) => new Set(d).add(id));
  };
  const save = async (r: Row): Promise<void> => {
    setBusy(r.id);
    try {
      const saved = r.id.startsWith("new-") ? await post<Row>(`/test-data/${kind}`, toBody(kind, r)) : await patch<Row>(`/test-data/${kind}/${r.id}`, toBody(kind, r));
      setRows((rs) => rs?.map((x) => (x.id === r.id ? saved : x)) ?? null);
      setDirty((d) => {
        const n = new Set(d);
        n.delete(r.id);
        return n;
      });
      toast(saved.errors?.length ? "Saved with validation errors (shown below the row)" : "Row saved");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy("");
    }
  };
  const addRow = (): void => {
    const id = `new-${Date.now()}`;
    const r: Row = { id, version: 0 };
    columns[kind].forEach((c) => (r[c.key] = ""));
    setRows((rs) => [r, ...(rs ?? [])]);
    setDirty((d) => new Set(d).add(id));
  };
  const promote = async (): Promise<void> => {
    try {
      const res = await post<Array<{ id: string; status: string; message?: string }>>("/test-data/promote", { kind, ids: Array.from(selected) });
      const inserted = res.filter((x) => x.status === "inserted").length;
      toast(`${inserted} copied to the question bank; ${res.length - inserted} skipped (duplicates or invalid)`);
      void refreshTaxonomy();
      load();
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Test data" actions={<>
        {canEdit ? <Button icon="plus" onClick={addRow}>Add row</Button> : null}
        {can("testdata.reset") ? (
          <Button variant="danger" icon="restore" onClick={async () => {
            if (!(await confirm({ title: "Reset test data?", message: "All test rows are replaced with the original sample rows. The real question bank is not affected.", confirmLabel: "Reset", danger: true }))) return;
            try {
              await post("/test-data/reset");
              toast("Test data reloaded");
              load();
            } catch (e) {
              toast(errorMessage(e), { tone: "error" });
            }
          }}>Reset test data</Button>
        ) : null}
      </>} />
      <p className="muted">Practice tables with the same columns as the Excel sheets. They are separate from the real question bank and are never used for papers or online sessions. Every save runs the import validation.</p>
      <Tabs value={kind} onChange={setKind} tabs={[{ value: "mcq", label: "MCQ" }, { value: "descriptive", label: "Descriptive" }]} />
      {selected.size > 0 && canEdit ? (
        <div className="bulkbar">
          <strong>{selected.size} selected</strong>
          <Button size="sm" variant="primary" onClick={() => void promote()}>Copy to question bank</Button>
        </div>
      ) : null}
      {error ? <ErrorState error={error} onRetry={load} /> : null}
      {!rows && !error ? <Loading /> : null}
      {rows ? (
        <div className="table-wrap">
          <table className="rtable grid-edit">
            <thead>
              <tr>
                <th />
                {columns[kind].map((c) => <th key={c.key}>{c.label}</th>)}
                <th className="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.id}>
                  <tr className={selected.has(r.id) ? "selected" : ""}>
                    <td data-label="">
                      <input type="checkbox" aria-label="Select row" disabled={r.id.startsWith("new-")} checked={selected.has(r.id)} onChange={() => {
                        const s = new Set(selected);
                        if (s.has(r.id)) s.delete(r.id);
                        else s.add(r.id);
                        setSelected(s);
                      }} />
                    </td>
                    {columns[kind].map((c) => (
                      <td key={c.key} data-label={c.label} className={c.wide ? "q" : ""}>
                        {c.wide ? (
                          <textarea aria-label={c.label} rows={2} value={String(r[c.key] ?? "")} readOnly={!canEdit} onChange={(e) => edit(r.id, c.key, e.target.value)} />
                        ) : (
                          <input aria-label={c.label} value={String(r[c.key] ?? "")} readOnly={!canEdit} onChange={(e) => edit(r.id, c.key, e.target.value)} />
                        )}
                      </td>
                    ))}
                    <td className="actions" data-label="">
                      {dirty.has(r.id) ? <Button size="sm" variant="primary" busy={busy === r.id} onClick={() => void save(r)}>Save</Button> : null}
                      {r.promotedQuestionId ? <Link className="btn sm ghost" to={`/questions/${r.promotedQuestionId}`}>In bank</Link> : null}
                      {canEdit ? (
                        <Button size="sm" variant="ghost" iconOnly icon="trash" aria-label="Delete row" onClick={async () => {
                          if (r.id.startsWith("new-")) {
                            setRows((rs) => rs?.filter((x) => x.id !== r.id) ?? null);
                            return;
                          }
                          await del(`/test-data/${kind}/${r.id}`);
                          setRows((rs) => rs?.filter((x) => x.id !== r.id) ?? null);
                        }} />
                      ) : null}
                    </td>
                  </tr>
                  {r.errors?.length ? (
                    <tr>
                      <td colSpan={columns[kind].length + 2} data-label="">
                        <span className="small" style={{ color: "var(--danger)" }}>{r.errors.map((e) => `${e.column}: ${e.message}`).join("; ")}</span>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
