import { useState } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Dialog, Difficulty, Empty, ErrorState, Loading, PageHead, Pagination, SelectField, Tabs, TextField, useUi } from "../../components/ui";
import { del, errorMessage, post } from "../../lib/api";
import { fmtMarks } from "../../lib/format";
import { useCursorPage, useDebounced } from "../../lib/hooks";
import { Link, setQuery, useLocation } from "../../lib/router";
import { refreshTaxonomy } from "../../lib/taxonomy";
import type { Question } from "../../lib/types";
import { ExportDialog } from "./ExportDialog";
import { emptyFilter, filterQuery, inclusionOptions, QuestionFilters, type QFilter } from "./filters";

export function QuestionStem({ q }: { q: Question }): JSX.Element {
  return (
    <div className="stem">
      <Link to={`/questions/${q.id}`} style={{ color: "inherit", textDecoration: "none" }}>
        {q.stem.length > 220 ? q.stem.slice(0, 220) + "..." : q.stem}
      </Link>
      <div className="row" style={{ gap: 6, marginTop: 4 }}>
        {q.type === "mcq_multi" ? <Badge tone="blue">multiple answers</Badge> : null}
        {q.status === "draft" ? <Badge tone="amber">draft</Badge> : null}
        {q.inclusion === "must_include" ? <Badge tone="green">must include</Badge> : q.inclusion === "preferred" ? <Badge tone="gray">preferred</Badge> : null}
      </div>
    </div>
  );
}

type BulkAction = "set_subject" | "set_topic" | "add_tags" | "remove_tags" | "set_difficulty" | "set_marks" | "set_inclusion" | "delete";

export function QuestionList(): JSX.Element {
  const { query } = useLocation();
  const tab = query.get("type") === "descriptive" ? "descriptive" : "mcq";
  const [filter, setFilter] = useState<QFilter>(query.get("untagged") === "1"
    ? { ...emptyFilter, subject: ["other"], topic: ["other"], tag: ["other"] } : emptyFilter);
  const debounced = useDebounced(filter, 300);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [exporting, setExporting] = useState(false);
  const { toast, confirm } = useUi();

  const { data: page, error, loading, reload, controls } = useCursorPage<Question>("/questions", { type: tab, ...filterQuery(debounced), limit: 25 });
  const clearSelection = (): void => setSelected(new Set());
  const load = (): void => {
    clearSelection();
    reload();
  };
  const remove = async (q: Question): Promise<void> => {
    const ok = await confirm({ title: "Delete question?", message: "The question moves to the recycle bin. Papers that already use it are not changed.", confirmLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      await del(`/questions/${q.id}`);
      void refreshTaxonomy();
      load();
      toast("Question deleted", {
        action: {
          label: "Undo",
          run: () => void post(`/questions/${q.id}/restore`).then(() => { void refreshTaxonomy(); load(); }).catch((e: unknown) => toast(errorMessage(e), { tone: "error" })),
        },
        ms: 10000,
      });
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  const allSelected = !!page?.items.length && page.items.every((q) => selected.has(q.id));
  const toggle = (id: string): void => {
    const s = new Set(selected);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSelected(s);
  };
  return (
    <>
      <PageHead
        title="Question bank"
        actions={
          <>
            <Link className="btn" to="/questions/deleted">
              <Icon name="trash" size={18} /> Recycle bin
            </Link>
            <Link className="btn" to="/imports/new">
              <Icon name="upload" size={18} /> Import
            </Link>
            <Button icon="download" onClick={() => setExporting(true)}>Export</Button>
            <Link className="btn primary" to={`/questions/new?type=${tab}`}>
              <Icon name="plus" size={18} /> New question
            </Link>
          </>
        }
      />
      <Tabs value={tab} onChange={(v) => { clearSelection(); setQuery({ type: v === "mcq" ? undefined : v }); }}
        tabs={[{ value: "mcq", label: "MCQ" }, { value: "descriptive", label: "Descriptive" }]} />
      <QuestionFilters value={filter} onChange={(f) => { clearSelection(); setFilter(f); }} />
      <Pagination {...controls} previous={() => { clearSelection(); controls.previous(); }} next={() => { clearSelection(); controls.next(); }} />
      {selected.size > 0 ? (
        <div className="bulkbar" role="region" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          <Button size="sm" onClick={() => setBulk("set_subject")}>Set subject</Button>
          <Button size="sm" onClick={() => setBulk("set_topic")}>Set topic</Button>
          <Button size="sm" onClick={() => setBulk("add_tags")}>Add tags</Button>
          <Button size="sm" onClick={() => setBulk("remove_tags")}>Remove tags</Button>
          <Button size="sm" onClick={() => setBulk("set_difficulty")}>Difficulty</Button>
          <Button size="sm" onClick={() => setBulk("set_marks")}>Marks</Button>
          <Button size="sm" onClick={() => setBulk("set_inclusion")}>Include in paper</Button>
          <Button size="sm" icon="download" onClick={() => setExporting(true)}>Export</Button>
          <Button size="sm" variant="danger" onClick={() => setBulk("delete")}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      ) : null}
      {error ? <ErrorState error={error} onRetry={load} /> : null}
      {loading ? <Loading /> : null}
      {page ? (
        page.items.length === 0 ? (
          <div className="card">
            <Empty icon="bank" title="No questions match">
              <p>Change the filters, add a question or import an Excel file.</p>
            </Empty>
          </div>
        ) : (
          <>
            <p className="small muted">{page.items.length} on this page{page.total !== undefined ? ` · ${page.total} matching` : ""}</p>
            <div className="table-wrap">
              <table className="rtable">
                <thead>
                  <tr>
                    <th style={{ width: 40 }}>
                      <input type="checkbox" aria-label="Select all on this page" checked={allSelected}
                        onChange={(e) => setSelected(e.target.checked ? new Set(page.items.map((q) => q.id)) : new Set())} />
                    </th>
                    <th>Question</th>
                    <th>Difficulty</th>
                    <th>Marks</th>
                    <th>Used</th>
                    <th className="actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((q) => (
                    <tr key={q.id} className={selected.has(q.id) ? "selected" : ""}>
                      <td data-label="">
                        <input type="checkbox" aria-label="Select question" checked={selected.has(q.id)} onChange={() => toggle(q.id)} />
                      </td>
                      <td data-label="Question">
                        <QuestionStem q={q} />
                      </td>
                      <td data-label="Difficulty">
                        <Difficulty value={q.difficulty} />
                      </td>
                      <td data-label="Marks">
                        {fmtMarks(q.marks)}
                      </td>
                      <td data-label="Used">{q.usageCount}</td>
                      <td className="actions" data-label="">
                        <Link className="btn sm ghost" to={`/questions/${q.id}`} aria-label="View">
                          <Icon name="eye" size={18} /> View
                        </Link>
                        <Link className="btn sm ghost" to={`/questions/${q.id}/edit`} aria-label="Edit">
                          <Icon name="edit" size={18} /> Edit
                        </Link>
                        <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(q)}>Delete</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )
      ) : null}
      {exporting ? (
        <ExportDialog filter={filter} selected={page?.items.filter((q) => selected.has(q.id)) ?? []} onClose={() => setExporting(false)} />
      ) : null}
      {bulk ? (
        <BulkDialog action={bulk} ids={Array.from(selected)} onClose={() => setBulk(null)} onDone={(n) => {
          setBulk(null);
          toast(`${n} question(s) updated`);
          void refreshTaxonomy();
          load();
        }} />
      ) : null}
    </>
  );
}

function BulkDialog({ action, ids, onClose, onDone }: { action: BulkAction; ids: string[]; onClose: () => void; onDone: (n: number) => void }): JSX.Element {
  const [value, setValue] = useState("");
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const titles: Record<BulkAction, string> = {
    set_subject: "Set subject", set_topic: "Set topic", add_tags: "Add tags", remove_tags: "Remove tags",
    set_difficulty: "Set difficulty", set_marks: "Set marks", set_inclusion: "Set include in paper", delete: "Delete questions",
  };
  const run = async (): Promise<void> => {
    setBusy(true);
    setError("");
    const body: Record<string, unknown> = { ids, action };
    if (action === "set_subject") body.subject = value;
    if (action === "set_topic") Object.assign(body, { topic: value, subject });
    if (action === "add_tags" || action === "remove_tags") body.tags = value.split(/[;,]/).map((t) => t.trim()).filter(Boolean);
    if (action === "set_difficulty") body.difficulty = Number(value);
    if (action === "set_marks") body.marks = Number(value);
    if (action === "set_inclusion") body.inclusion = value || "optional";
    try {
      const r = await post<{ updated: number }>("/questions/bulk", body);
      onDone(r.updated);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={titles[action]} onClose={onClose} footer={
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant={action === "delete" ? "danger" : "primary"} className={action === "delete" ? "solid" : ""} busy={busy} onClick={() => void run()}>
          Apply to {ids.length}
        </Button>
      </>
    }>
      {error ? <div className="alert error">{error}</div> : null}
      {action === "delete" ? <p>{ids.length} question(s) will move to the recycle bin.</p> : null}
      {action === "set_topic" ? <TextField label="Subject (optional)" value={subject} onChange={setSubject} /> : null}
      {action === "set_subject" || action === "set_topic" ? <TextField label={action === "set_subject" ? "Subject" : "Topic"} value={value} onChange={setValue} hint="Leave empty to clear" /> : null}
      {action === "add_tags" || action === "remove_tags" ? <TextField label="Tags" value={value} onChange={setValue} hint="Separate with semicolons" /> : null}
      {action === "set_difficulty" ? (
        <TextField label="Difficulty (1-5)" type="number" min={1} max={5} value={value} onChange={setValue} />
      ) : null}
      {action === "set_marks" ? <TextField label="Marks" type="number" step="0.25" value={value} onChange={setValue} /> : null}
      {action === "set_inclusion" ? <SelectField label="Include in question paper" value={value || "optional"} onChange={setValue}
        options={inclusionOptions.map((o) => ({ value: o.value, label: o.label }))} /> : null}
    </Dialog>
  );
}
