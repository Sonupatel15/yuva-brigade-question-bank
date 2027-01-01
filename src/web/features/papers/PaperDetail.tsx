import { useEffect, useMemo, useState, type DragEvent } from "react";
import { paperBranding } from "../../../shared/paper-branding";
import { labelLanguageOptions, type LabelLanguage } from "../../../shared/paper-labels";
import {
  maxAnswerLines, maxPaperFooterLength, optionLayoutOptions, pageSizeNames, pageSizes, questionBreakOptions, startingAnswerLines, type OptionLayout, type PageSize, type QuestionBreak,
} from "../../../shared/paper-layout";
import { maxDistinctSets, setCode, setLimitExplanation } from "../../../shared/paper-sets";
import { allowedCommon, combinationLimitExplanation, maxCombinationSets, type CombinationPlan, type MultiSetConfig } from "../../../shared/paper-combinations";
import { Icon } from "../../components/icons";
import { Badge, Button, Check, Dialog, Difficulty, ErrorState, FormError, Loading, PageHead, Pagination, Segmented, SelectField, StatusBadge, Tabs, TextField, useUi } from "../../components/ui";
import { ApiError, del, errorMessage, get, patch, post, put } from "../../lib/api";
import { downloadBlob, fmtDateTime, fmtMarks } from "../../lib/format";
import { useApi, useListPage, useMediaQuery } from "../../lib/hooks";
import { Link, navigate } from "../../lib/router";
import { useResourceActions } from "../../lib/staffAccess";
import type { Paper, PaperDetails, PaperItem, PaperVersionSummary, Question, RenderModel, Template } from "../../lib/types";
import { buildCombinedAllSets, buildDocx, buildZip, bundleFolders, exportFileName, loadModel, type BundleFormat } from "../exports/docx";
import { PaperPreview } from "../exports/PaperPreview";
import { QuestionForm, type QuestionDraft } from "../questions/QuestionForm";
import { QuestionPicker } from "../questions/QuestionPicker";
import { ShareButton } from "../admin/Sharing";
import { AnswerSpaceFields, answerSpaceError, answerSpacePayload, type AnswerSpaceDraft } from "./AnswerLineFields";

type View = "paper" | "key" | "both" | "edit";

export function PaperDetail({ id, edit }: { id: string; edit?: boolean }): JSX.Element {
  const res = useApi<Paper>(`/papers/${id}`);
  const [paper, setPaper] = useState<Paper | null>(null);
  const [versions, setVersions] = useState<PaperVersionSummary[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [requestedView, setView] = useState<View>(edit ? "edit" : "paper");
  const [set, setSet] = useState("A");
  const [models, setModels] = useState<{ paper?: RenderModel; key?: RenderModel }>({});
  const [busy, setBusy] = useState("");
  const [editItem, setEditItem] = useState<PaperItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [bundling, setBundling] = useState(false);
  const wide = useMediaQuery("(min-width: 1024px)");
  const { toast, confirm } = useUi();
  const getActions = useResourceActions("papers");
  const canEdit = paper ? getActions(paper).canEdit : false;
  const viewingOldVersion = selectedVersion !== null && paper !== null && selectedVersion !== paper.version;
  const view = requestedView === "edit" && (!canEdit || paper?.status === "finalised" || viewingOldVersion) ? "paper" : requestedView;

  const refreshVersions = (paperId: string): void => {
    get<PaperVersionSummary[]>(`/papers/${paperId}/versions`).then(setVersions).catch(() => undefined);
  };
  useEffect(() => {
    if (res.data) {
      setPaper(res.data);
      setSelectedVersion(null);
      refreshVersions(res.data.id);
    }
  }, [res.data]);
  const activeVersion = versions.find((v) => v.versionNo === selectedVersion);
  const activeSets = viewingOldVersion && activeVersion?.sets.length ? activeVersion.sets : (paper?.sets ?? ["A"]);
  useEffect(() => {
    if (activeSets.length && !activeSets.includes(set)) setSet(activeSets[0]!);
  }, [activeSets, set]);
  useEffect(() => {
    if (!paper || view === "edit") return;
    let alive = true;
    const versionParam = viewingOldVersion && selectedVersion !== null ? selectedVersion : undefined;
    Promise.all([
      loadModel(paper.id, set, "question_paper", versionParam),
      view !== "paper" ? loadModel(paper.id, set, "answer_key", versionParam) : Promise.resolve(undefined),
    ])
      .then(([p, k]) => alive && setModels({ paper: p, key: k }))
      .catch((e: unknown) => toast(errorMessage(e), { tone: "error" }));
    return () => {
      alive = false;
    };
  }, [paper, set, view, viewingOldVersion, selectedVersion, toast]);

  if (res.loading && !paper) return <Loading />;
  if (res.error || !paper) return <ErrorState error={res.error} onRetry={res.reload} />;
  const finalised = paper.status === "finalised";
  const { canDelete } = getActions(paper);
  const items = paper.items ?? [];
  const multiSet = paper.config?.multiSet;
  const versionParam = viewingOldVersion && selectedVersion !== null ? selectedVersion : undefined;
  const applyPaperUpdate = (updated: Paper): void => {
    setPaper(updated);
    setSelectedVersion(null);
    refreshVersions(updated.id);
  };
  const run = async (label: string, fn: () => Promise<Paper | void>, msg?: string): Promise<void> => {
    setBusy(label);
    try {
      const p = await fn();
      if (p) applyPaperUpdate(p);
      if (msg) toast(msg);
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy("");
    }
  };
  const download = async (kind: "question_paper" | "answer_key"): Promise<void> => {
    setBusy(`docx-${kind}`);
    try {
      const m = await loadModel(paper.id, set, kind, versionParam);
      downloadBlob(await buildDocx(m), exportFileName(m, "docx"));
      await post(`/papers/${paper.id}/exports`, { setCode: set, kind, format: "docx" });
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy("");
    }
  };
  const pdf = async (kind: "question_paper" | "answer_key"): Promise<void> => {
    await run(`pdf-${kind}`, async () => {
      const [m, { buildPdf }] = await Promise.all([loadModel(paper.id, set, kind, versionParam), import("../exports/pdf")]);
      downloadBlob(await buildPdf(m), exportFileName(m, "pdf"));
      await post(`/papers/${paper.id}/exports`, { setCode: set, kind, format: "pdf" });
    });
  };
  const downloadAllSetsSingle = async (kind: "question_paper" | "answer_key", ext: "pdf" | "docx"): Promise<void> => {
    await run(`all-${ext}-${kind}`, async () => {
      const result = await buildCombinedAllSets(paper.id, activeSets, kind, ext, versionParam);
      downloadBlob(result.blob, result.name);
      await post(`/papers/${paper.id}/exports`, { setCode: "ALL", kind, format: ext });
    }, `Downloaded all ${activeSets.length} sets (${kind === "answer_key" ? "Answer keys" : "Question papers"}) in one ${ext.toUpperCase()}`);
  };
  const restoreVersion = async (versionNo: number): Promise<void> => {
    if (!(await confirm({
      title: `Restore version ${versionNo}?`,
      message: `The paper will be restored to version ${versionNo} and saved as a new latest version (v${paper.version + 1}). Previous versions remain available in history.`,
      confirmLabel: "Restore version",
    }))) return;
    await run(`restore-${versionNo}`, () => post<Paper>(`/papers/${paper.id}/versions/${versionNo}/restore`), `Restored version ${versionNo}`);
    setShowVersions(false);
  };
  const reorder = async (section: "mcq" | "descriptive", ids: string[]): Promise<void> =>
    run("order", () => put<Paper>(`/papers/${paper.id}/order`, { section, itemIds: ids }));
  const move = (it: PaperItem, dir: -1 | 1): void => {
    const sec = items.filter((x) => x.section === it.section);
    const i = sec.findIndex((x) => x.id === it.id);
    const j = i + dir;
    if (j < 0 || j >= sec.length) return;
    const ids = sec.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void reorder(it.section, ids);
  };

  return (
    <>
      <PageHead
        crumbs={<><Link to="/papers">Question papers</Link> / <span className="mono">{paper.publicId}</span></>}
        title={<>{paper.title} <StatusBadge status={paper.status} /></>}
        actions={
          <>
            {paper.canShare ? <ShareButton key={paper.id} resource="papers" id={paper.id} /> : null}
            {canEdit && paper.status === "draft" ? <Button busy={busy === "keep"} onClick={() => void run("keep", () => post<Paper>(`/papers/${paper.id}/keep`), "Paper kept")}>Keep</Button> : null}
            {canEdit ? (!finalised ? (
              <Button busy={busy === "fin"} onClick={async () => {
                if (await confirm({ title: "Finalise paper?", message: "A finalised paper is locked. Later changes create a new revision.", confirmLabel: "Finalise" }))
                  void run("fin", () => post<Paper>(`/papers/${paper.id}/finalise`), "Paper finalised");
              }}>Finalise</Button>
            ) : (
              <Button busy={busy === "rev"} onClick={() => void run("rev", async () => {
                const p = await post<Paper>(`/papers/${paper.id}/revise`);
                navigate(`/papers/${p.id}/edit`);
              }, "New revision created")}>Create revision</Button>
            )) : null}
            <Button busy={busy === "dup"} onClick={() => void run("dup", async () => {
              const p = await post<Paper>(`/papers/${paper.id}/duplicate`);
              navigate(`/papers/${p.id}`);
            }, "Paper duplicated")}>Duplicate</Button>
            {canEdit ? <Link className="btn primary" to={`/sessions/new?paper=${paper.id}`}><Icon name="session" size={18} /> Online session</Link> : null}
            {canDelete ? <Button variant="danger" iconOnly icon="trash" aria-label="Delete paper" onClick={async () => {
              if (!(await confirm({ title: "Delete paper?", message: `${paper.publicId} will be removed from the library. It cannot be deleted while an online session is open or scheduled.`, confirmLabel: "Delete", danger: true }))) return;
              try {
                await del(`/papers/${paper.id}`);
                toast("Paper deleted");
                navigate("/papers");
              } catch (e) {
                toast(errorMessage(e), { tone: "error" });
              }
            }} /> : null}
          </>
        }
      />
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="n mono" style={{ fontSize: "1.1rem" }}>{paper.publicId}</div><div className="l">Paper ID (revision {paper.revision})</div></div>
        {multiSet ? <>
          <div className="stat"><div className="n">{multiSet.mcqPerSet} + {multiSet.descriptivePerSet}</div><div className="l">Per set, from a pool of {paper.mcqCount} + {paper.descriptiveCount}</div></div>
          <div className="stat"><div className="n">{multiSet.maxSimilarity}%</div><div className="l">Maximum similarity between sets</div></div>
        </> : <>
          <div className="stat"><div className="n">{paper.mcqCount} + {paper.descriptiveCount}</div><div className="l">MCQ + descriptive</div></div>
          <div className="stat"><div className="n">{fmtMarks(paper.totalMarks)}</div><div className="l">Total marks</div></div>
        </>}
        <div className="stat"><div className="n">{paper.sets.length}</div><div className="l">{paper.sets.length === 1 ? "Set (A)" : `Sets (A to ${paper.sets.at(-1)})`}</div></div>
      </div>
      {multiSet ? (
        <div className="alert info">
          Multiple sets: each set has its own {multiSet.mcqPerSet + multiSet.descriptivePerSet} questions from this paper&apos;s pool of {items.length}, and any two sets share at most{" "}
          {allowedCommon(multiSet.mcqPerSet + multiSet.descriptivePerSet, multiSet.maxSimilarity)} of them ({multiSet.maxSimilarity}%), whatever their question numbers.
          Total marks are shown on each set.
        </div>
      ) : null}
      {paper.generationNotes.length ? (
        <div className="alert info"><strong>Difficulty substitutions:</strong><ul>{paper.generationNotes.map((n, i) => <li key={i}>{n}</li>)}</ul></div>
      ) : null}
      {paper.rooms.length ? (
        <div className="alert info">
          Online sessions: {paper.rooms.map((r) => <span key={r.id} style={{ marginRight: 12 }}><Link to={`/sessions/${r.id}`}>{r.title}</Link> <span className="mono">{r.code}</span> <StatusBadge status={r.status} /></span>)}
        </div>
      ) : null}
      <section className="card tight download-bar" aria-label="Sets and downloads">
        <div className="download-bar-row">
          <div className="download-set">
            <span className="label" id="set-picker-label">Set</span>
            {activeSets.length <= 8 ? (
              <Segmented label="Set" value={set} onChange={setSet} options={activeSets.map((s) => ({ value: s, label: s }))} />
            ) : (
              <select aria-labelledby="set-picker-label" value={set} onChange={(e) => setSet(e.target.value)} className="set-select">
                {activeSets.map((s) => <option key={s} value={s}>Set {s}</option>)}
              </select>
            )}
          </div>
          <div className="download-group" role="group" aria-label={`Question paper, set ${set}`}>
            <span className="label">Question paper (Set {set})</span>
            <Button size="sm" icon="download" busy={busy === "pdf-question_paper"} onClick={() => void pdf("question_paper")}>PDF</Button>
            <Button size="sm" icon="download" busy={busy === "docx-question_paper"} onClick={() => void download("question_paper")}>DOCX</Button>
          </div>
          <div className="download-group" role="group" aria-label={`Answer key, set ${set}`}>
            <span className="label">Answer key (Set {set})</span>
            <Button size="sm" icon="download" busy={busy === "pdf-answer_key"} onClick={() => void pdf("answer_key")}>PDF</Button>
            <Button size="sm" icon="download" busy={busy === "docx-answer_key"} onClick={() => void download("answer_key")}>DOCX</Button>
          </div>
        </div>
        {activeSets.length > 1 ? (
          <div className="download-bar-row">
            <div className="download-group" role="group" aria-label="All sets question papers in a single file">
              <span className="label">All {activeSets.length} sets — Question papers</span>
              <Button size="sm" icon="download" busy={busy === "all-pdf-question_paper"} onClick={() => void downloadAllSetsSingle("question_paper", "pdf")}>Single PDF</Button>
              <Button size="sm" icon="download" busy={busy === "all-docx-question_paper"} onClick={() => void downloadAllSetsSingle("question_paper", "docx")}>Single DOCX</Button>
            </div>
            <div className="download-group" role="group" aria-label="All sets answer keys in a single file">
              <span className="label">All {activeSets.length} sets — Answer keys</span>
              <Button size="sm" icon="download" busy={busy === "all-pdf-answer_key"} onClick={() => void downloadAllSetsSingle("answer_key", "pdf")}>Single PDF</Button>
              <Button size="sm" icon="download" busy={busy === "all-docx-answer_key"} onClick={() => void downloadAllSetsSingle("answer_key", "docx")}>Single DOCX</Button>
            </div>
            <div className="download-group">
              <Button size="sm" variant="primary" icon="download" disabled={viewingOldVersion} onClick={() => setBundling(true)}>Separate files (ZIP)</Button>
            </div>
          </div>
        ) : null}
      </section>
      {versions.length > 0 ? (
        <section className="card tight version-bar" aria-label="Version history">
          <span className="label" id="version-picker-label">Version</span>
          <select aria-labelledby="version-picker-label" className="version-select"
            value={String(selectedVersion ?? paper.version)}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSelectedVersion(v === paper.version ? null : v);
            }}>
            {versions.map((v) => (
              <option key={v.versionNo} value={String(v.versionNo)}>
                v{v.versionNo}{v.versionNo === paper.version ? " (latest)" : ""} — {v.summary} ({fmtDateTime(v.createdAt)})
              </option>
            ))}
          </select>
          <Button size="sm" onClick={() => setShowVersions(true)}>Version history ({versions.length})</Button>
          {viewingOldVersion ? (
            <>
              <Badge tone="amber">Viewing v{selectedVersion} (previous version)</Badge>
              <Button size="sm" onClick={() => setSelectedVersion(null)}>Back to latest (v{paper.version})</Button>
              {canEdit && !finalised ? (
                <Button size="sm" variant="primary" busy={busy === `restore-${selectedVersion}`} onClick={() => void restoreVersion(selectedVersion!)}>
                  Restore v{selectedVersion}
                </Button>
              ) : null}
            </>
          ) : (
            <span className="small muted">Always showing latest version (v{paper.version}). {!finalised && canEdit ? "Every edit saves a new version until finalised." : ""}</span>
          )}
        </section>
      ) : null}
      <Tabs value={view} onChange={setView} tabs={[
        { value: "paper", label: "Question paper" }, { value: "key", label: "Answer key" },
        ...(wide ? [{ value: "both" as View, label: "Side by side" }] : []),
        ...(canEdit && !finalised && !viewingOldVersion ? [{ value: "edit" as View, label: "Edit paper" }] : []),
      ]} />
      {view === "paper" ? (models.paper ? <PaperPreview model={models.paper} key={`paper-${id}-${set}-${selectedVersion ?? paper.version}`} paginated /> : <Loading />) : null}
      {view === "key" ? (models.key ? <PaperPreview model={models.key} key={`key-${id}-${set}-${selectedVersion ?? paper.version}`} paginated /> : <Loading />) : null}
      {view === "both" ? (
        models.paper && models.key ? <div className="split preview-panes">
          <section aria-label="Question paper preview" tabIndex={0}><PaperPreview model={models.paper} key={`paper-${id}-${set}-${selectedVersion ?? paper.version}`} paginated /></section>
          <section aria-label="Answer key preview" tabIndex={0}><PaperPreview model={models.key} key={`key-${id}-${set}-${selectedVersion ?? paper.version}`} paginated /></section>
        </div> : <Loading />
      ) : null}
      {view === "edit" ? (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <Button icon="plus" onClick={() => setAdding(true)}>Add from bank</Button>
            <Button icon="edit" onClick={() => setEditingDetails(true)}>Edit details &amp; parameters</Button>
            {multiSet ? (
              <Button icon="swap" busy={busy === "reshuffle"} onClick={async () => {
                if (await confirm({ title: "Reshuffle sets?", message: `Every set gets a new combination of questions from the pool, within the ${multiSet.maxSimilarity}% similarity limit. A new version is saved, so you can restore the current sets later.`, confirmLabel: "Reshuffle" }))
                  void run("reshuffle", () => patch<Paper>(`/papers/${paper.id}`, { details: paper.details, templateId: paper.templateId, reshuffle: true }), "Sets reshuffled (new version saved)");
              }}>Reshuffle sets</Button>
            ) : null}
            <span className="small muted">Every edit saves a new version (currently v{paper.version}) so you can revert anytime before finalising.</span>
          </div>
          {(["mcq", "descriptive"] as const).map((sec) => {
            const list = items.filter((x) => x.section === sec);
            if (!list.length) return null;
            return (
              <section key={sec} className="card">
                <h2>{sec === "mcq" ? "Section A - Multiple choice" : "Section B - Descriptive"} ({list.length}, {fmtMarks(list.reduce((s, x) => s + x.marks, 0))} marks){multiSet ? " - question pool" : ""}</h2>
                <ItemList items={list} busy={!!busy} onReorder={(ids) => void reorder(sec, ids)} onMove={move}
                  onEdit={setEditItem}
                  onReplace={(it) => void run("rep", () => post<Paper>(`/papers/${paper.id}/items/${it.id}/replace`, { mode: "random" }), "Question replaced")}
                  onRemove={async (it) => {
                    if (await confirm({ title: "Remove question?", message: "It is removed from this paper only.", confirmLabel: "Remove", danger: true }))
                      void run("rm", () => del<Paper>(`/papers/${paper.id}/items/${it.id}`), "Question removed");
                  }} />
              </section>
            );
          })}
        </>
      ) : null}
      <p className="small muted" style={{ marginTop: 12 }}>
        Created {fmtDateTime(paper.createdAt)} by {paper.createdByName}. Seed {paper.seed}. Version {paper.version}. {paper.exportCount} download(s) recorded.
      </p>
      {editItem ? <EditItemDialog paper={paper} item={editItem} onClose={() => setEditItem(null)} onSaved={(p) => { applyPaperUpdate(p); setEditItem(null); toast("Question updated (new version saved)"); }} /> : null}
      {adding ? <AddDialog paper={paper} onClose={() => setAdding(false)} onSaved={(p) => { applyPaperUpdate(p); setAdding(false); toast("Questions added (new version saved)"); }} /> : null}
      {bundling ? <BundleDialog paper={paper} onClose={() => setBundling(false)} /> : null}
      {editingDetails ? <DetailsDialog paper={paper} onClose={() => setEditingDetails(false)} onSaved={(p) => { applyPaperUpdate(p); setEditingDetails(false); toast("Details and parameters saved (new version saved)"); }} /> : null}
      {showVersions ? (
        <VersionHistoryDialog
          paper={paper}
          versions={versions}
          selectedVersion={selectedVersion ?? paper.version}
          canRestore={canEdit && !finalised}
          busy={busy}
          onClose={() => setShowVersions(false)}
          onPreview={(v) => { setSelectedVersion(v === paper.version ? null : v); setShowVersions(false); }}
          onRestore={(v) => void restoreVersion(v)}
        />
      ) : null}
    </>
  );
}

function ItemList({ items, onReorder, onMove, onEdit, onReplace, onRemove, busy }: {
  items: PaperItem[]; busy: boolean;
  onReorder: (ids: string[]) => void; onMove: (it: PaperItem, dir: -1 | 1) => void;
  onEdit: (it: PaperItem) => void; onReplace: (it: PaperItem) => void; onRemove: (it: PaperItem) => void;
}): JSX.Element {
  const [drag, setDrag] = useState<string | null>(null);
  const pageSize = 10;
  const page = useListPage(items, pageSize);
  const onDrop = (e: DragEvent, target: string): void => {
    e.preventDefault();
    if (!drag || drag === target) return;
    const ids = items.map((x) => x.id).filter((x) => x !== drag);
    ids.splice(ids.indexOf(target), 0, drag);
    setDrag(null);
    onReorder(ids);
  };
  return (
    <div>
      <Pagination {...page.controls} />
      {page.items.map((it, idx) => {
        const i = (page.controls.number - 1) * pageSize + idx;
        return (
        <div key={it.id} className={`item-row ${drag === it.id ? "dragging" : ""}`} draggable={!busy}
          onDragStart={() => setDrag(it.id)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, it.id)}>
          <span className="drag-handle" aria-hidden="true"><Icon name="grip" /></span>
          <div className="body">
            <div><strong>{i + 1}.</strong> <span className="pre">{it.stem}</span></div>
            {it.options ? (
              <ol type="A" className="small" style={{ margin: "4px 0 0", paddingLeft: 22 }}>
                {it.options.map((o, k) => <li key={k} style={{ fontWeight: o.correct ? 700 : 400, color: o.correct ? "var(--success)" : undefined }}>{o.text}</li>)}
              </ol>
            ) : <div className="small muted pre" style={{ marginTop: 4 }}>{it.modelAnswer}</div>}
            <div className="row small" style={{ gap: 8, marginTop: 6 }}>
              <Difficulty value={it.difficulty} /> {fmtMarks(it.marks)} mark(s)
              {it.negativeMark > 0 ? <Badge tone="gray">−{fmtMarks(it.negativeMark)} if wrong</Badge> : null}
              {it.isPinned ? <Badge tone="blue">picked</Badge> : null}
              {it.isEdited ? <Badge tone="amber">edited for this paper</Badge> : null}
            </div>
          </div>
          <div className="tools">
            <Button size="sm" iconOnly icon="up" aria-label="Move up" disabled={i === 0 || busy} onClick={() => onMove(it, -1)} />
            <Button size="sm" iconOnly icon="down" aria-label="Move down" disabled={i === items.length - 1 || busy} onClick={() => onMove(it, 1)} />
            <Button size="sm" icon="edit" onClick={() => onEdit(it)}>Edit</Button>
            <Button size="sm" icon="swap" disabled={busy} onClick={() => onReplace(it)}>Replace</Button>
            <Button size="sm" iconOnly icon="trash" aria-label="Remove" disabled={busy} onClick={() => onRemove(it)} />
          </div>
        </div>
        );
      })}
    </div>
  );
}

function EditItemDialog({ paper, item, onClose, onSaved }: { paper: Paper; item: PaperItem; onClose: () => void; onSaved: (p: Paper) => void }): JSX.Element {
  const [d, setD] = useState<QuestionDraft>({
    type: item.section === "mcq" ? "mcq" : "descriptive", stem: item.stem, language: item.language ?? "und", options: item.options ?? [], modelAnswer: item.modelAnswer ?? "",
    explanation: item.explanation ?? "", notes: item.notes ?? "", marks: String(item.marks), negativeMark: String(item.negativeMark), difficulty: item.difficulty, subject: "", topic: "", tags: "",
    status: "active", scoringMode: "all_or_nothing", inclusion: "optional", source: "",
  });
  const [lines, setLines] = useState(String(item.answerLines));
  const legacyLines = paper.answerLines === undefined && !paper.answerLayout && item.section === "descriptive";
  const [alsoBank, setAlsoBank] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [mode, setMode] = useState<"edit" | "pick">("edit");
  const [pick, setPick] = useState<Map<string, Question>>(new Map());
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "pick") {
        const q = Array.from(pick.values())[0];
        onSaved(await post<Paper>(`/papers/${paper.id}/items/${item.id}/replace`, { mode: "pick", questionId: q.id }));
      } else {
        onSaved(await patch<Paper>(`/papers/${paper.id}/items/${item.id}`, {
          stem: d.stem, options: d.type === "mcq" ? d.options.filter((o) => o.text.trim()) : undefined, modelAnswer: d.modelAnswer,
          explanation: d.explanation, notes: d.notes, marks: Number(d.marks),
          ...(d.type === "mcq" && paper.config?.negativeMarkMode !== "percentage" ? { negativeMark: Number(d.negativeMark) || 0 } : {}),
          difficulty: d.difficulty, language: d.language,
          ...(legacyLines ? { answerLines: Number(lines) } : {}), alsoUpdateBank: alsoBank,
        }));
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  return (
    <Dialog title="Edit question in this paper" wide onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} disabled={mode === "pick" && pick.size !== 1} onClick={() => void save()}>{mode === "pick" ? "Replace with selected" : "Save"}</Button>
    </>}>
      <div style={{ marginBottom: 12 }}>
        <Segmented label="Mode" value={mode} onChange={setMode} options={[{ value: "edit", label: "Edit text" }, { value: "pick", label: "Replace from bank" }]} />
      </div>
      <FormError error={Object.keys(fe).length ? null : error} />
      {mode === "edit" ? (
        <>
          <QuestionForm value={d} onChange={setD} errors={fe} compact />
          {legacyLines ? <TextField label="Blank answer lines in the paper" type="number" min={0} max={maxAnswerLines} value={lines} onChange={setLines} error={fe.answerLines} /> : null}
          <Check label="Also update the question bank" checked={alsoBank} onChange={setAlsoBank} />
        </>
      ) : (
        <QuestionPicker single={item.section} selected={pick} exclude={(paper.items ?? []).map((x) => x.questionId)}
          onToggle={(q) => setPick(pick.has(q.id) ? new Map() : new Map([[q.id, q]]))} />
      )}
    </Dialog>
  );
}

function AddDialog({ paper, onClose, onSaved }: { paper: Paper; onClose: () => void; onSaved: (p: Paper) => void }): JSX.Element {
  const [sel, setSel] = useState<Map<string, Question>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog title="Add questions from the bank" wide onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} disabled={sel.size === 0} onClick={async () => {
        setBusy(true);
        try {
          onSaved(await post<Paper>(`/papers/${paper.id}/items`, { questionIds: Array.from(sel.keys()) }));
        } catch (e) {
          setError(e);
        } finally {
          setBusy(false);
        }
      }}>Add {sel.size}</Button>
    </>}>
      <FormError error={error} />
      <QuestionPicker selected={sel} exclude={(paper.items ?? []).map((x) => x.questionId)} onToggle={(q) => {
        const m = new Map(sel);
        if (m.has(q.id)) m.delete(q.id);
        else m.set(q.id, q);
        setSel(m);
      }} />
    </Dialog>
  );
}

function DetailsDialog({ paper, onClose, onSaved }: { paper: Paper; onClose: () => void; onSaved: (p: Paper) => void }): JSX.Element {
  const [d, setD] = useState<PaperDetails>(paper.details);
  const [tpl, setTpl] = useState(paper.templateId);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [space, setSpace] = useState<AnswerSpaceDraft>(paper.answerLayout
    ? { ...paper.answerLayout, linesPerQuestion: String(paper.answerLayout.linesPerQuestion) }
    : { lines: (paper.answerLines ?? startingAnswerLines) > 0, perPage: 0, linesPerQuestion: String(paper.answerLines || startingAnswerLines) });
  const [pageSize, setPageSize] = useState<PageSize | "">(paper.pageSize ?? "");
  const [useUniformLines, setUseUniformLines] = useState(paper.answerLines !== undefined || !!paper.answerLayout);
  const [sets, setSets] = useState<number>(paper.sets.length || paper.config?.sets || 1);
  const [shuffleQuestions, setShuffleQuestions] = useState<boolean>(paper.config?.shuffleQuestions ?? true);
  const [shuffleOptions, setShuffleOptions] = useState<boolean>(paper.config?.shuffleOptions ?? false);
  const initialNegMode = paper.config?.negativeMarkMode === "percentage"
    ? "percentage"
    : paper.negativeMarkOverride === undefined
      ? (paper.items?.some((x) => x.section === "mcq" && x.negativeMark > 0) ? "question" : "off")
      : paper.negativeMarkOverride === 0 ? "off" : "absolute";
  const [negMode, setNegMode] = useState<"off" | "absolute" | "percentage" | "question">(initialNegMode);
  const [negAmount, setNegAmount] = useState<string>(String(
    paper.config?.negativeMarkMode === "percentage"
      ? (paper.config.negativeMarkOverride ?? 0)
      : (paper.negativeMarkOverride ?? 0),
  ));
  const lineError = useUniformLines ? answerSpaceError(space) : undefined;
  const [multi, setMulti] = useState<MultiSetConfig | undefined>(paper.config?.multiSet);
  const plan: CombinationPlan | undefined = useMemo(() => multi && {
    mcqPool: paper.mcqCount, descriptivePool: paper.descriptiveCount,
    mcqPerSet: multi.mcqPerSet, descriptivePerSet: multi.descriptivePerSet, maxSimilarity: multi.maxSimilarity,
  }, [multi?.mcqPerSet, multi?.descriptivePerSet, multi?.maxSimilarity, paper.mcqCount, paper.descriptiveCount]);
  const setLimit = useMemo(() => plan ? maxCombinationSets(plan) : maxDistinctSets(paper.mcqCount, paper.descriptiveCount), [plan, paper.mcqCount, paper.descriptiveCount]);
  const multiPerSet = multi ? multi.mcqPerSet + multi.descriptivePerSet : 0;
  const multiError = !multi ? undefined
    : !Number.isInteger(multi.maxSimilarity) || multi.maxSimilarity < 0 || multi.maxSimilarity > 100 ? "Enter a whole similarity percentage from 0 to 100."
      : multiPerSet === 0 ? "Each set needs at least one question."
        : multi.mcqPerSet > paper.mcqCount || multi.descriptivePerSet > paper.descriptiveCount
          ? `Questions per set cannot exceed the pool (${paper.mcqCount} MCQs, ${paper.descriptiveCount} descriptive).` : undefined;
  const setsError = multiError ?? (!Number.isInteger(sets) || sets < 1 ? `Enter a whole number from 1 to ${Math.max(1, setLimit)}.`
    : sets > setLimit ? plan
      ? `${setLimit ? `At most ${setLimit} set${setLimit === 1 ? "" : "s"}. ` : ""}${combinationLimitExplanation(plan, setLimit)}`
      : `At most ${setLimit} set${setLimit === 1 ? "" : "s"}. ${setLimitExplanation(paper.mcqCount, paper.descriptiveCount)}` : undefined);
  const template = templates.find((t) => t.id === tpl);
  const templateLanguage = labelLanguageOptions.find((o) => o.value === (template?.settings.labelLanguage ?? "en"))?.label ?? "English";
  const templateBreak: QuestionBreak = template?.settings.questionBreak ?? "keep";
  const templateOptionLayout: OptionLayout = template?.settings.optionLayout ?? "vertical";
  useEffect(() => {
    get<Template[]>("/templates").then(setTemplates).catch(() => undefined);
  }, []);
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const cleanDetails: PaperDetails = {
        ...d,
        mcqInstructions: d.mcqInstructions?.trim() ? d.mcqInstructions : undefined,
        descriptiveInstructions: d.descriptiveInstructions?.trim() ? d.descriptiveInstructions : undefined,
      };
      onSaved(await patch<Paper>(`/papers/${paper.id}`, {
        details: cleanDetails,
        templateId: tpl,
        pageSize,
        sets,
        ...(multi ? { multiSet: multi } : {}),
        shuffleQuestions: sets > 1 && shuffleQuestions,
        shuffleOptions: sets > 1 && shuffleOptions,
        negativeMarkMode: negMode,
        ...(negMode === "absolute" || negMode === "percentage" ? { negativeMarkOverride: Number(negAmount) || 0 } : {}),
        ...(useUniformLines ? { answerLayout: answerSpacePayload(space) } : {}),
      }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Paper details and parameters" wide onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} disabled={!!lineError || !!setsError} onClick={() => void save()}>Save new version</Button>
    </>}>
      <FormError error={error} />
      <TextField label="Title (optional)" value={d.title} onChange={(v) => setD({ ...d, title: v })} />
      <div className="grid cols-2">
        <TextField label="Exam name" value={d.examName} onChange={(v) => setD({ ...d, examName: v })} />
        <TextField label="Class" value={d.className} onChange={(v) => setD({ ...d, className: v })} />
        <TextField label="Subject" value={d.subject} onChange={(v) => setD({ ...d, subject: v })} />
        <TextField label="Date" type="date" value={d.date} onChange={(v) => setD({ ...d, date: v })} />
        <TextField label="Duration (minutes)" type="number" value={String(d.durationMinutes)} onChange={(v) => setD({ ...d, durationMinutes: Number(v) || 0 })} />
        <SelectField label="Template" value={tpl} onChange={setTpl} options={templates.map((t) => ({ value: t.id, label: t.name }))} />
        <SelectField label="Page size" value={pageSize} onChange={setPageSize}
          options={[{ value: "", label: `Template default (${template?.settings.pageSize ?? "A4"})` },
            ...pageSizeNames.map((name) => ({ value: name, label: pageSizes[name].label }))]} />
        <SelectField label="Paper language (headings, instructions and labels)" value={d.labelLanguage ?? ""}
          onChange={(v) => setD({ ...d, labelLanguage: (v || undefined) as LabelLanguage | undefined })}
          options={[{ value: "", label: `Template default (${templateLanguage})` }, ...labelLanguageOptions.map((o) => ({ value: o.value, label: o.label }))]} />
        <SelectField label="Questions near the end of a page" value={d.questionBreak ?? ""}
          onChange={(v) => setD({ ...d, questionBreak: (v || undefined) as QuestionBreak | undefined })}
          options={[{ value: "", label: `Template default (${templateBreak === "keep" ? "keep together" : "allow split"})` },
            ...(Object.keys(questionBreakOptions) as QuestionBreak[]).map((key) => ({ value: key, label: questionBreakOptions[key] }))]} />
        <SelectField label="MCQ option layout" value={d.optionLayout ?? ""}
          onChange={(v) => setD({ ...d, optionLayout: (v || undefined) as OptionLayout | undefined })}
          options={[{ value: "", label: `Template default (${optionLayoutOptions[templateOptionLayout]})` },
            ...(Object.keys(optionLayoutOptions) as OptionLayout[]).map((key) => ({ value: key, label: optionLayoutOptions[key] }))]}
          hint="Compact puts short options side by side; longer options stay one per line." />
      </div>
      <Check label="Show the set number on question papers and answer keys"
        checked={d.showSetNumber ?? template?.settings.display.set === true} onChange={(v) => setD({ ...d, showSetNumber: v })} />
      <Check label="Show marks after each question on the question paper"
        checked={d.showMarks ?? template?.settings.showMarks !== false} onChange={(v) => setD({ ...d, showMarks: v })} />
      <h3>Instructions</h3>
      <TextField label="Additional general instructions" multiline value={d.instructions} onChange={(v) => setD({ ...d, instructions: v })}
        hint="Appended after the template's general instructions. A separator line is added when instructions are present." />
      <div className="grid cols-2">
        <TextField label="MCQ section instructions (optional override)" multiline rows={2} value={d.mcqInstructions ?? ""}
          onChange={(v) => setD({ ...d, mcqInstructions: v })} hint="Leave blank to use the template's MCQ instructions (in the paper language)." />
        <TextField label="Descriptive section instructions (optional override)" multiline rows={2} value={d.descriptiveInstructions ?? ""}
          onChange={(v) => setD({ ...d, descriptiveInstructions: v })} hint="Leave blank to use the template's descriptive instructions (in the paper language)." />
      </div>
      <TextField label="Footer text (optional)" maxLength={maxPaperFooterLength} value={d.footerText ?? ""}
        onChange={(v) => setD({ ...d, footerText: v })} hint="Leave blank to use the template’s footer text. Text appears over the footer image when one is present." />
      <h3>Sets and shuffling</h3>
      {multi ? (
        <div className="grid cols-3 align-start">
          <TextField label="MCQs per set" type="number" min={0} max={paper.mcqCount} value={String(multi.mcqPerSet)}
            onChange={(v) => setMulti({ ...multi, mcqPerSet: Math.max(0, Math.floor(Number(v) || 0)) })} />
          <TextField label="Descriptive questions per set" type="number" min={0} max={paper.descriptiveCount} value={String(multi.descriptivePerSet)}
            onChange={(v) => setMulti({ ...multi, descriptivePerSet: Math.max(0, Math.floor(Number(v) || 0)) })} />
          <TextField label="Maximum similarity (%)" type="number" min={0} max={100} value={String(multi.maxSimilarity)}
            onChange={(v) => setMulti({ ...multi, maxSimilarity: v === "" ? 0 : Math.floor(Number(v)) })}
            hint={multiPerSet > 0 && !multiError ? `Any two sets share at most ${allowedCommon(multiPerSet, multi.maxSimilarity)} of ${multiPerSet} questions.` : undefined} />
          <Check label="Print the set number out of the total" checked={multi.printSetSerial} onChange={(v) => setMulti({ ...multi, printSetSerial: v })} />
          <Check label="Print the similarity limit" checked={multi.printSimilarity} onChange={(v) => setMulti({ ...multi, printSimilarity: v })} />
        </div>
      ) : null}
      <div className="grid cols-2 align-start">
        <TextField label="Number of sets" type="number" min={1} max={setLimit} value={sets ? String(sets) : ""}
          onChange={(v) => setSets(v === "" ? 0 : Math.floor(Number(v)))} error={setsError}
          hint={setsError ? undefined : `${sets <= 1 ? "Set A" : `Sets A to ${setCode(sets - 1)}`}. Up to ${setLimit} for ${paper.mcqCount} MCQ and ${paper.descriptiveCount} descriptive questions${multi ? " in the pool" : ""}.`} />
        <div className="check-group">
          {sets > 1 ? (
            <>
              <Check label={multi ? "Shuffle question order within each set" : "Shuffle question order across sets"} checked={shuffleQuestions} onChange={setShuffleQuestions} />
              <Check label="Shuffle answer options across sets" checked={shuffleOptions} onChange={setShuffleOptions} />
            </>
          ) : <p className="small muted">Increase sets above 1 to shuffle questions or options across sets.</p>}
        </div>
      </div>
      <h3>Negative marking (MCQs)</h3>
      <div className="grid cols-2">
        <SelectField label="Deduction mode" value={negMode} onChange={(v) => setNegMode(v as typeof negMode)} options={[
          { value: "off", label: "Off (0 marks deducted)" },
          { value: "absolute", label: "Fixed amount (marks)" },
          { value: "percentage", label: "Percentage of question marks" },
          { value: "question", label: "Use question bank deductions" },
        ]} />
        {negMode === "absolute" || negMode === "percentage" ? (
          <TextField label={negMode === "percentage" ? "Deduction per wrong answer (%)" : "Deduction per wrong answer (marks)"}
            type="number" min={0} max={100} step="0.01" value={negAmount} onChange={setNegAmount} />
        ) : null}
      </div>
      <h3>Descriptive answer space</h3>
      {paper.answerLines === undefined && !paper.answerLayout ? (
        <Check label="Use one answer-space setting for this paper" checked={useUniformLines} onChange={setUseUniformLines} />
      ) : null}
      {useUniformLines ? (
        <AnswerSpaceFields value={space} onChange={setSpace} pageSize={pageSize || template?.settings.pageSize || "A4"}
          fontSize={template?.settings.fontSize} design={template?.settings.design} hasFooterArtwork={!!template && !!paperBranding(template).footerArtwork} />
      ) : null}
    </Dialog>
  );
}

function VersionHistoryDialog({ paper, versions, selectedVersion, canRestore, busy, onClose, onPreview, onRestore }: {
  paper: Paper; versions: PaperVersionSummary[]; selectedVersion: number; canRestore: boolean; busy: string;
  onClose: () => void; onPreview: (versionNo: number) => void; onRestore: (versionNo: number) => void;
}): JSX.Element {
  return (
    <Dialog title={`Version history — ${paper.publicId}`} wide onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <p className="small muted">
        Every edit saves a version snapshot. You can preview any previous version, or restore it as the new latest version until the paper is finalised.
      </p>
      <div className="table-wrap">
        <table className="rtable">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Change</th>
              <th scope="col">Questions / Marks</th>
              <th scope="col">Sets</th>
              <th scope="col">Saved</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => {
              const isLatest = v.versionNo === paper.version;
              const isSelected = v.versionNo === selectedVersion;
              return (
                <tr key={v.versionNo}>
                  <td data-label="Version">
                    <strong>v{v.versionNo}</strong>{" "}
                    {isLatest ? <Badge tone="blue">latest</Badge> : null}
                    {!isLatest && isSelected ? <Badge tone="amber">viewing</Badge> : null}
                  </td>
                  <td data-label="Change">{v.summary || "Updated paper"}</td>
                  <td data-label="Questions / Marks">{v.mcqCount} MCQ + {v.descriptiveCount} desc ({fmtMarks(v.totalMarks)} marks)</td>
                  <td data-label="Sets">{v.sets.length}</td>
                  <td data-label="Saved">
                    <div>{fmtDateTime(v.createdAt)}</div>
                    {v.createdByName ? <div className="small muted">{v.createdByName}</div> : null}
                  </td>
                  <td data-label="Actions">
                    <div className="row" style={{ gap: 6 }}>
                      <Button size="sm" variant={isSelected ? "primary" : "default"} onClick={() => onPreview(v.versionNo)}>
                        {isLatest ? "View latest" : "Preview"}
                      </Button>
                      {!isLatest && canRestore ? (
                        <Button size="sm" busy={busy === `restore-${v.versionNo}`} onClick={() => onRestore(v.versionNo)}>Restore</Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}

/** Downloads every set and answer key as one ZIP with "Question Papers" and "Answer Keys" folders. */
function BundleDialog({ paper, onClose }: { paper: Paper; onClose: () => void }): JSX.Element {
  const [format, setFormat] = useState<BundleFormat>("pdf");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { toast } = useUi();
  const busy = progress !== null;
  const files = paper.sets.length * (format === "both" ? 2 : 1);
  const start = async (): Promise<void> => {
    setError(null);
    setProgress({ done: 0, total: files * 2 });
    try {
      const z = await buildZip(paper.id, paper.sets, format, (done, total) => setProgress({ done, total }));
      downloadBlob(z.blob, z.name);
      await post(`/papers/${paper.id}/exports`, { setCode: paper.sets[0] ?? "A", kind: "bundle", format: "zip" });
      toast(`Downloaded ${paper.sets.length} sets`);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setProgress(null);
    }
  };
  return (
    <Dialog title={`Download all ${paper.sets.length} sets`} onClose={busy ? () => undefined : onClose} footer={<>
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon="download" busy={busy} onClick={() => void start()}>Download ZIP</Button>
    </>}>
      <FormError error={error} />
      <div className="field">
        <span className="label">File format</span>
        <Segmented label="File format" value={format} onChange={setFormat}
          options={[{ value: "pdf", label: "PDF" }, { value: "docx", label: "Word (DOCX)" }, { value: "both", label: "PDF and DOCX" }]} />
      </div>
      <p className="small muted">The ZIP holds two folders:</p>
      <ul className="bundle-tree small">
        <li><strong>{bundleFolders.question_paper}/</strong> {files} file{files === 1 ? "" : "s"}, one {format === "both" ? "PDF and one DOCX" : format.toUpperCase()} per set</li>
        <li><strong>{bundleFolders.answer_key}/</strong> {files} file{files === 1 ? "" : "s"}, one {format === "both" ? "PDF and one DOCX" : format.toUpperCase()} per set</li>
      </ul>
      {progress ? (
        <div className="bundle-progress" role="status" aria-live="polite">
          <div className="progress" aria-hidden="true"><div style={{ width: `${Math.round(progress.done / Math.max(1, progress.total) * 100)}%` }} /></div>
          <span className="small muted">Preparing file {Math.min(progress.done + 1, progress.total)} of {progress.total}. Keep this tab open.</span>
        </div>
      ) : null}
    </Dialog>
  );
}
