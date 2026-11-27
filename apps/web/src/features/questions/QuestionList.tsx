import { useCallback, useEffect, useState } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Dialog, Difficulty, Empty, ErrorState, LoadMore, Loading, PageHead, Tabs, TextField, useUi } from "../../components/ui";
import { del, errorMessage, get, patch, post, qs } from "../../lib/api";
import { fmtMarks } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import { Link, setQuery, useLocation } from "../../lib/router";
import { refreshTaxonomy } from "../../lib/taxonomy";
import type { Page, Question } from "../../lib/types";
import { emptyFilter, filterQuery, QuestionFilters, type QFilter } from "./filters";

export function QuestionStem({ q }: { q: Question }): JSX.Element {
  return (
    <div className="stem">
      <Link to={`/questions/${q.id}`} style={{ color: "inherit", textDecoration: "none" }}>
        {q.stem.length > 220 ? q.stem.slice(0, 220) + "..." : q.stem}
      </Link>
      <div className="row" style={{ gap: 6, marginTop: 4 }}>
        {q.type === "mcq_multi" ? <Badge tone="blue">multiple answers</Badge> : null}
        {q.status === "draft" ? <Badge tone="amber">draft</Badge> : null}
        {q.untagged ? <Badge tone="gray">Untagged (Others)</Badge> : null}
        {q.subjectName ? <Badge>{q.subjectName}</Badge> : null}
        {q.topicName ? <Badge tone="gray">{q.topicName}</Badge> : null}
        {q.tags.slice(0, 4).map((t) => (
          <Badge key={t.id} tone="gray">
            #{t.name}
          </Badge>
        ))}
      </div>
    </div>
  );
}

type BulkAction = "set_subject" | "set_topic" | "add_tags" | "remove_tags" | "set_difficulty" | "set_marks" | "delete";

export function QuestionList(): JSX.Element {
  const { query } = useLocation();
  const tab = query.get("type") === "descriptive" ? "descriptive" : "mcq";
  const [filter, setFilter] = useState<QFilter>({ ...emptyFilter, untagged: query.get("untagged") === "1" });
  const debounced = useDebounced(filter, 300);
  const [page, setPage] = useState<Page<Question> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const { toast, confirm } = useUi();

  const path = `/questions${qs({ type: tab, ...filterQuery(debounced), limit: 50 })}`;
  const load = useCallback(() => {
    setError(null);
    get<Page<Question>>(path)
      .then((p) => {
        setPage(p);
        setSelected(new Set());
      })
      .catch(setError);
  }, [path]);
  useEffect(load, [load]);

  const more = async (): Promise<void> => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    try {
      const next = await get<Page<Question>>(`/questions${qs({ type: tab, ...filterQuery(debounced), limit: 50, cursor: page.nextCursor })}`);
      setPage({ ...next, items: [...page.items, ...next.items], total: page.total });
    } finally {
      setLoadingMore(false);
    }
  };
  const remove = async (q: Question): Promise<void> => {
    const ok = await confirm({ title: "Delete question?", message: "The question moves to the recycle bin. Papers that already use it are not changed.", confirmLabel: "Delete", danger: true });
    if (!ok) return;
    try {
      await del(`/questions/${q.id}`);
      load();
      toast("Question deleted", {
        action: {
          label: "Undo",
          run: () => void post(`/questions/${q.id}/restore`).then(load).catch((e: unknown) => toast(errorMessage(e), { tone: "error" })),
        },
        ms: 10000,
      });
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  const quick = async (q: Question, p: Partial<{ difficulty: number; marks: number }>): Promise<void> => {
    try {
      const updated = await patch<Question>(`/questions/${q.id}`, { ...p, partial: true, version: q.version });
      setPage((cur) => (cur ? { ...cur, items: cur.items.map((x) => (x.id === q.id ? updated : x)) } : cur));
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
      load();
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
            <Link className="btn primary" to={`/questions/new?type=${tab}`}>
              <Icon name="plus" size={18} /> New question
            </Link>
          </>
        }
      />
      <Tabs value={tab} onChange={(v) => setQuery({ type: v === "mcq" ? undefined : v })}
        tabs={[{ value: "mcq", label: "MCQ" }, { value: "descriptive", label: "Descriptive" }]} />
      <QuestionFilters value={filter} onChange={setFilter} />
      {selected.size > 0 ? (
        <div className="bulkbar" role="region" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          <Button size="sm" onClick={() => setBulk("set_subject")}>Set subject</Button>
          <Button size="sm" onClick={() => setBulk("set_topic")}>Set topic</Button>
          <Button size="sm" onClick={() => setBulk("add_tags")}>Add tags</Button>
          <Button size="sm" onClick={() => setBulk("remove_tags")}>Remove tags</Button>
          <Button size="sm" onClick={() => setBulk("set_difficulty")}>Difficulty</Button>
          <Button size="sm" onClick={() => setBulk("set_marks")}>Marks</Button>
          <Button size="sm" variant="danger" onClick={() => setBulk("delete")}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      ) : null}
      {error ? <ErrorState error={error} onRetry={load} /> : null}
      {!page && !error ? <Loading /> : null}
      {page ? (
        page.items.length === 0 ? (
          <div className="card">
            <Empty icon="bank" title="No questions match">
              <p>Change the filters, add a question or import an Excel file.</p>
            </Empty>
          </div>
        ) : (
          <>
            <p className="small muted">{page.total ?? page.items.length} question(s)</p>
            <div className="table-wrap">
              <table className="rtable">
                <thead>
                  <tr>
                    <th style={{ width: 40 }}>
                      <input type="checkbox" aria-label="Select all" checked={allSelected}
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
                        <select aria-label="Difficulty" value={q.difficulty} onChange={(e) => void quick(q, { difficulty: Number(e.target.value) })} style={{ width: 70, minHeight: 36 }}>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>{" "}
                        <Difficulty value={q.difficulty} />
                      </td>
                      <td data-label="Marks">
                        <input aria-label="Marks" type="number" min={0.25} step={0.25} defaultValue={q.marks} style={{ width: 80, minHeight: 36 }}
                          onBlur={(e) => {
                            const v = Number(e.target.value);
                            if (v > 0 && v !== q.marks) void quick(q, { marks: v });
                          }} />
                      </td>
                      <td data-label="Used">{q.usageCount}</td>
                      <td className="actions" data-label="">
                        <Link className="btn sm ghost" to={`/questions/${q.id}`} aria-label="View">
                          <Icon name="eye" size={18} />
                        </Link>
                        <Link className="btn sm ghost" to={`/questions/${q.id}/edit`} aria-label="Edit">
                          <Icon name="edit" size={18} />
                        </Link>
                        <Button size="sm" variant="ghost" iconOnly icon="trash" aria-label="Delete" onClick={() => void remove(q)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <LoadMore next={page.nextCursor} onMore={() => void more()} busy={loadingMore} />
            <p className="small muted" style={{ marginTop: 8 }}>{fmtMarks(page.items.reduce((s, q) => s + q.marks, 0))} marks on this page</p>
          </>
        )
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
    set_difficulty: "Set difficulty", set_marks: "Set marks", delete: "Delete questions",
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
    </Dialog>
  );
}
