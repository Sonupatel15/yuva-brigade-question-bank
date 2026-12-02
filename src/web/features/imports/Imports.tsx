import { useMemo, useRef, useState, type DragEvent } from "react";
import { Icon } from "../../components/icons";
import { Badge, Button, Empty, ErrorState, HelpTip, Loading, PageHead, Pagination, StatusBadge, Tabs, useUi } from "../../components/ui";
import { errorMessage, get, post } from "../../lib/api";
import { downloadBlob, fmtDateTime, sha256Hex } from "../../lib/format";
import { useApi, useCursorPage, useListPage } from "../../lib/hooks";
import { languageOptions } from "../../lib/languages";
import { Link, navigate } from "../../lib/router";
import { refreshTaxonomy } from "../../lib/taxonomy";
import type { ImportBatch, ImportRowResult } from "../../lib/types";
import { writeXlsx } from "../../lib/xlsx";
import { chunks, parseImportFile, type ParsedFile } from "./parse";

type PreviewTab = "new" | "dups" | "conflicts" | "deleted" | "invalid" | "language";

const tabOf = (s: string): PreviewTab | "done" =>
  s === "new" ? "new" : s === "duplicate" || s === "duplicate_in_file" ? "dups" : s === "answer_conflict" ? "conflicts" : s === "deleted_match" ? "deleted" : s === "invalid" ? "invalid" : "done";

function describe(r: ImportRowResult): string {
  switch (r.status) {
    case "duplicate":
      return "Already in the question bank";
    case "duplicate_in_file":
      return `Same as row ${r.inFileRow} in this file`;
    case "answer_conflict":
      return `Same question, different answer. Bank: ${r.conflict?.existingAnswer}. File: ${r.conflict?.fileAnswer}`;
    case "deleted_match":
      return "Matches a deleted question (restore it instead)";
    case "invalid":
      return (r.errors ?? []).map((e) => `${e.column}: ${e.message}`).join("; ");
    case "inserted":
      return "Added to the bank";
    default:
      return "Will be added";
  }
}

const displayLanguage = (r: ImportRowResult): string =>
  `${languageOptions.find(({ value }) => value === r.language)?.label ?? ""}${r.detectedLanguage ? " (detected)" : ""}`;

async function downloadReport(name: string, rows: ImportRowResult[]): Promise<void> {
  const data = [["Sheet", "Row", "Sl No", "Status", "Message", "Question", "Existing question ID", "Language", "Language review"],
    ...rows.map((r) => [r.sheet === "mcq" ? "MCQ Questions" : "Descriptive Questions", r.row, r.slNo ?? "", r.status, describe(r), r.stem ?? "", r.existingId ?? r.questionId ?? "", displayLanguage(r), r.languageReview ?? ""])];
  downloadBlob(await writeXlsx([{ name: "Import report", rows: data }]), `${name.replace(/\.[^.]+$/, "")}_import_report.xlsx`);
}

function ResultsTable({ rows, onRestore }: { rows: ImportRowResult[]; onRestore?: (id: string) => void }): JSX.Element {
  const page = useListPage(rows, 25);
  if (rows.length === 0) return <p className="muted">No rows in this tab.</p>;
  return (
    <>
    <Pagination {...page.controls} label="Import rows" />
    <div className="table-wrap">
      <table className="rtable">
        <thead>
          <tr>
            <th>Sheet</th>
            <th>Row</th>
            <th>Question</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {page.items.map((r) => (
            <tr key={`${r.sheet}-${r.row}`}>
              <td data-label="Sheet">{r.sheet === "mcq" ? "MCQ" : "Descriptive"}</td>
              <td data-label="Row" className="nowrap">
                {r.slNo ? `Sl No ${r.slNo}` : `Row ${r.row}`}
              </td>
              <td data-label="Question" className="stem">
                {r.stem || <span className="muted">(empty)</span>}
                {r.language ? <div className="small muted">{displayLanguage(r)}</div> : null}
                {r.languageReview ? <div className="small"><Badge tone="amber">Review language</Badge> {r.languageReview}</div> : null}
              </td>
              <td data-label="Result">
                <StatusBadge status={r.status} />
                <div className="small">{describe(r)}</div>
                {r.existingId && r.status !== "deleted_match" ? (
                  <Link className="small" to={`/questions/${r.existingId}`}>
                    Open existing question
                  </Link>
                ) : null}
                {r.status === "deleted_match" && r.existingId && onRestore ? (
                  <Button size="sm" onClick={() => onRestore(r.existingId as string)}>
                    Restore deleted question
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

export function ImportWizard(): JSX.Element {
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [batch, setBatch] = useState<ImportBatch | null>(null);
  const [previous, setPrevious] = useState<ImportBatch[]>([]);
  const [results, setResults] = useState<ImportRowResult[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<PreviewTab>("new");
  const [over, setOver] = useState(false);
  const [committed, setCommitted] = useState<ImportBatch | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const processing = useRef(false);
  const { toast } = useUi();

  const pick = async (f: File): Promise<void> => {
    if (processing.current) return;
    processing.current = true;
    setProgress({ done: 0, total: 1, label: "Reading workbook" });
    setError("");
    setFile(f);
    setParsed(null);
    setResults([]);
    setBatch(null);
    setCommitted(null);
    setPrevious([]);
    try {
      const p = await parseImportFile(f);
      if (p.mcq.length + p.descriptive.length === 0) throw new Error("No question rows were found in the file.");
      setParsed(p);
      const sha = await sha256Hex(await f.arrayBuffer());
      const res = await post<{ batch: ImportBatch; previousImports: ImportBatch[] }>("/imports", {
        fileName: f.name, fileSha256: sha, totalRows: p.mcq.length + p.descriptive.length,
      });
      setBatch(res.batch);
      setPrevious(res.previousImports);
      await validate(res.batch, p);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      processing.current = false;
      setProgress(null);
    }
  };
  const validate = async (b: ImportBatch, p: ParsedFile): Promise<void> => {
    const list = chunks(p);
    const all: ImportRowResult[] = [];
    for (let i = 0; i < list.length; i++) {
      setProgress({ done: i, total: list.length, label: "Checking rows" });
      all.push(...(await post<ImportRowResult[]>(`/imports/${b.id}/rows`, list[i])));
    }
    setProgress(null);
    setResults(all);
    const counts = all.reduce<Record<string, number>>((m, r) => ({ ...m, [tabOf(r.status)]: (m[tabOf(r.status)] ?? 0) + 1 }), {});
    setTab(counts.new ? "new" : (Object.keys(counts)[0] as PreviewTab) ?? "new");
  };
  const commit = async (): Promise<void> => {
    if (!batch || !parsed || processing.current) return;
    processing.current = true;
    setError("");
    try {
      const list = chunks(parsed);
      let last: ImportBatch | null = null;
      for (let i = 0; i < list.length; i++) {
        setProgress({ done: i, total: list.length, label: "Adding questions" });
        last = await post<ImportBatch>(`/imports/${batch.id}/commit`, { ...list[i], final: i === list.length - 1 });
      }
      setProgress(null);
      setCommitted(last);
      void refreshTaxonomy();
      toast(`${last?.insertedRows ?? 0} question(s) added`);
    } catch (e) {
      setProgress(null);
      setError(errorMessage(e));
    } finally {
      processing.current = false;
    }
  };
  const groups = useMemo(() => {
    const g: Record<PreviewTab, ImportRowResult[]> = { new: [], dups: [], conflicts: [], deleted: [], invalid: [], language: [] };
    results.forEach((r) => {
      const t = tabOf(r.status);
      if (t !== "done") g[t].push(r);
      if (r.languageReview) g.language.push(r);
    });
    return g;
  }, [results]);
  const onDrop = (e: DragEvent): void => {
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer.files[0];
    if (f) void pick(f);
  };
  return (
    <>
      <PageHead crumbs={<><Link to="/imports">Imports</Link> / New import</>} title="Import questions from Excel"
        actions={<a className="btn" href="/templates/question_bank_template.xlsx" download><Icon name="download" size={18} /> Download template</a>} />
      {error ? <div className="alert error" role="alert">{error}</div> : null}
      {committed ? (
        <div className="card">
          <h2>Import finished</h2>
          <p>
            <strong>{committed.insertedRows}</strong> question(s) added. {committed.duplicateRows} duplicate(s) and {committed.invalidRows} invalid row(s) were skipped.
          </p>
          <div className="row">
            <Link className="btn primary" to="/questions">Open question bank</Link>
            <Link className="btn" to={`/imports/${committed.id}`}>View import details</Link>
            <Button icon="download" onClick={() => void get<ImportBatch>(`/imports/${committed.id}`).then((b) => downloadReport(committed.fileName, b.rows ?? []))}>
              Download report
            </Button>
          </div>
        </div>
      ) : (
        <>
          <button type="button" className={`drop ${over ? "over" : ""}`} disabled={!!progress} onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            <Icon name="upload" size={36} />
            <span className="drop-title">{file ? `${file.name} - choose another or revised file` : "Drop an .xlsx or .csv file here, or select a file"}</span>
            <span className="small muted">Sheets "MCQ Questions" and "Descriptive Questions". Up to 5 MB and 5,000 rows. The file is read in your browser.</span>
          </button>
          <input ref={input} type="file" accept=".xlsx,.csv" hidden onChange={(e) => {
            const selected = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (selected) void pick(selected);
          }} />
          <div className="row help-row">
            <span className="small muted">Blank marks: 1 per MCQ and 5 per descriptive question.</span>
            <HelpTip topic="Spreadsheet defaults">You can leave the Marks column blank or omit it. Blank difficulty defaults to 3, and blank negative marks mean no deduction.</HelpTip>
          </div>
          {parsed?.warnings.length ? <div className="alert info" style={{ marginTop: 12 }}>{parsed.warnings.join(" ")}</div> : null}
          {previous.length ? (
            <div className="alert warn" style={{ marginTop: 12 }}>
              This exact file was already imported on {fmtDateTime(previous[0].createdAt)} by {previous[0].createdByName || "a user"}. Duplicates are detected and skipped, so importing again adds only new rows.
            </div>
          ) : null}
          {progress ? (
            <div className="card" style={{ marginTop: 12 }}>
              <div className="row between small">
                <span>{progress.label}...</span>
                <span>{progress.done} / {progress.total} chunks</span>
              </div>
              <div className="progress" style={{ marginTop: 6 }}>
                <div style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }} />
              </div>
            </div>
          ) : null}
          {results.length > 0 && !progress ? (
            <div style={{ marginTop: 16 }}>
              {groups.invalid.length || groups.language.length ? (
                <div className="alert warn">
                  Check the flagged rows and upload a corrected file before adding questions. Invalid rows are skipped; unconfirmed languages are imported as Unspecified.
                </div>
              ) : null}
              <div className="grid cols-4" style={{ marginBottom: 16 }}>
                <div className="stat"><div className="n">{results.length}</div><div className="l">Rows checked</div></div>
                <div className="stat"><div className="n">{groups.new.length}</div><div className="l">New questions</div></div>
                <div className="stat"><div className="n">{groups.dups.length + groups.conflicts.length + groups.deleted.length}</div><div className="l">Duplicates (skipped)</div></div>
                <div className="stat"><div className="n">{groups.invalid.length}</div><div className="l">Invalid rows</div></div>
              </div>
              <Tabs value={tab} onChange={setTab} tabs={[
                { value: "new", label: "New", count: groups.new.length },
                { value: "dups", label: "Duplicates", count: groups.dups.length },
                { value: "conflicts", label: "Answer conflicts", count: groups.conflicts.length },
                { value: "deleted", label: "Matches deleted", count: groups.deleted.length },
                { value: "invalid", label: "Invalid", count: groups.invalid.length },
                { value: "language", label: "Language review", count: groups.language.length },
              ]} />
              <ResultsTable key={tab} rows={groups[tab]} onRestore={async (id) => {
                try {
                  await post(`/questions/${id}/restore`);
                  toast("Question restored from the recycle bin");
                } catch (e) {
                  toast(errorMessage(e), { tone: "error" });
                }
              }} />
              <div className="row end" style={{ marginTop: 16 }}>
                <Button icon="download" onClick={() => file && void downloadReport(file.name, results)}>Download report</Button>
                <Button variant="primary" disabled={groups.new.length === 0} onClick={() => void commit()}>
                  Add {groups.new.length} new question(s)
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

export function ImportList(): JSX.Element {
  const list = useCursorPage<ImportBatch>("/imports", { limit: 25 });
  return (
    <>
      <PageHead title="Excel imports" actions={<>
        <a className="btn" href="/templates/question_bank_template.xlsx" download><Icon name="download" size={18} /> Template</a>
        <Link className="btn primary" to="/imports/new"><Icon name="upload" size={18} /> New import</Link>
      </>} />
      <Pagination {...list.controls} />
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {list.data?.items.length === 0 ? <div className="card"><Empty icon="upload" title="No imports yet"><p>Download the template, fill it in and upload it.</p></Empty></div> : null}
      {list.data?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>File</th><th>Status</th><th>Added</th><th>Skipped</th><th>When</th></tr></thead>
            <tbody>
              {list.data.items.map((b) => (
                <tr key={b.id}>
                  <td data-label="File"><Link to={`/imports/${b.id}`}>{b.fileName}</Link></td>
                  <td data-label="Status"><StatusBadge status={b.status} /></td>
                  <td data-label="Added">{b.insertedRows}</td>
                  <td data-label="Skipped">{b.duplicateRows + b.invalidRows}</td>
                  <td data-label="When">{fmtDateTime(b.createdAt)} <span className="muted small">{b.createdByName}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}

export function ImportDetail({ id }: { id: string }): JSX.Element {
  const b = useApi<ImportBatch>(`/imports/${id}`);
  const [tab, setTab] = useState<string>("all");
  const { toast, confirm } = useUi();
  if (b.loading && !b.data) return <Loading />;
  if (b.error || !b.data) return <ErrorState error={b.error} onRetry={b.reload} />;
  const rows = b.data.rows ?? [];
  const shown = tab === "all" ? rows : rows.filter((r) => r.status === tab);
  const statuses = Array.from(new Set(rows.map((r) => r.status)));
  return (
    <>
      <PageHead crumbs={<><Link to="/imports">Imports</Link> / {b.data.fileName}</>} title={b.data.fileName} actions={<>
        <Button icon="download" onClick={() => void downloadReport(b.data?.fileName ?? "import", rows)}>Download report</Button>
        {b.data.status === "committed" ? (
          <Button variant="danger" icon="restore" onClick={async () => {
            if (!(await confirm({ title: "Undo this import?", message: "Questions from this import that are not used in any paper are moved to the recycle bin.", confirmLabel: "Undo import", danger: true }))) return;
            try {
              const r = await post<{ deleted: number; keptBecauseUsed: number }>(`/imports/${id}/undo`);
              toast(`${r.deleted} question(s) removed; ${r.keptBecauseUsed} kept because they are used in papers`);
              b.reload();
            } catch (e) {
              toast(errorMessage(e), { tone: "error" });
            }
          }}>Undo import</Button>
        ) : null}
      </>} />
      <div className="row" style={{ marginBottom: 12 }}>
        <StatusBadge status={b.data.status} />
        <Badge tone="green">{b.data.insertedRows} added</Badge>
        <Badge tone="gray">{b.data.duplicateRows} duplicates</Badge>
        <Badge tone="red">{b.data.invalidRows} invalid</Badge>
        <span className="small muted">{fmtDateTime(b.data.createdAt)} by {b.data.createdByName}</span>
      </div>
      {b.data.status === "validated" ? <div className="alert info">This import was checked but not committed. <Link to="/imports/new">Start a new import</Link> to add the questions.</div> : null}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "all", label: "All", count: rows.length }, ...statuses.map((s) => ({ value: s, label: s.replace(/_/g, " "), count: rows.filter((r) => r.status === s).length }))]} />
      <ResultsTable rows={shown} />
      <div style={{ marginTop: 12 }}>
        <Button variant="ghost" onClick={() => navigate("/imports")}>Back to imports</Button>
      </div>
    </>
  );
}
