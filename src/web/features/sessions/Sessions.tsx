import { useEffect, useState } from "react";
import { Icon } from "../../components/icons";
import { QrCode } from "../../components/QrCode";
import { Badge, Button, Check, Empty, ErrorState, FormError, HelpTip, Loading, PageHead, Pagination, SelectField, StatusBadge, TextField, useUi } from "../../components/ui";
import { ApiError, del, errorMessage, get, patch, post } from "../../lib/api";
import { fmtDateTime, fmtMarks, fromLocalInput, toLocalInput } from "../../lib/format";
import { useApi, useCursorPage, useVisiblePolling } from "../../lib/hooks";
import { Link, navigate, useQueryParam } from "../../lib/router";
import { useResourceActions } from "../../lib/staffAccess";
import type { Paper, Room } from "../../lib/types";
import { ShareAfterSave, ShareButton } from "../admin/Sharing";

export function SessionList(): JSX.Element {
  const getActions = useResourceActions("rooms");
  const [status, setStatus] = useState("");
  const list = useCursorPage<Room>("/rooms", { limit: 25, status });
  const { confirm, toast } = useUi();
  const remove = async (room: Room): Promise<void> => {
    if (!(await confirm({ title: "Delete session?", message: "Attempts are kept in the database but the session is hidden.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await del(`/rooms/${room.id}`);
      list.reload();
      toast("Session deleted");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Online sessions" actions={<Link className="btn primary" to="/papers"><Icon name="plus" size={18} /> New session from a paper</Link>} />
      <div className="row" style={{ marginBottom: 12 }}>
        <label className="row small">Status
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: "auto" }}>
            <option value="">All</option><option value="draft">Draft</option><option value="scheduled">Scheduled</option>
            <option value="open">Open</option><option value="closed">Closed</option><option value="archived">Archived</option>
          </select>
        </label>
      </div>
      <Pagination {...list.controls} />
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <Loading /> : null}
      {list.data?.items.length === 0 ? (
        <div className="card"><Empty icon="session" title="No online sessions"><p>Open a paper in the library and choose "Online session".</p></Empty></div>
      ) : null}
      {list.data?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>Session</th><th>Code</th><th>Status</th><th>Window</th><th>Participants</th><th>Paper</th><th className="actions">Actions</th></tr></thead>
            <tbody>
              {list.data.items.map((r) => (
                <tr key={r.id}>
                  <td data-label="Session"><Link to={`/sessions/${r.id}`}>{r.title}</Link></td>
                  <td data-label="Code" className="mono">{r.code}</td>
                  <td data-label="Status"><StatusBadge status={r.status} /></td>
                  <td data-label="Window" className="small">{r.opensAt ? fmtDateTime(r.opensAt) : "Manual open"} - {r.closesAt ? fmtDateTime(r.closesAt) : "manual close"}</td>
                  <td data-label="Participants">{r.counts.joined} joined, {r.counts.submitted} submitted</td>
                  <td data-label="Paper"><Link to={`/papers/${r.paperId}`} className="mono">{r.paperPublicId}</Link></td>
                  <td className="actions" data-label="">
                    {getActions(r).canDelete ? <Button size="sm" variant="danger" icon="trash" disabled={r.status === "open"} onClick={() => void remove(r)}>Delete</Button> : null}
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

interface FormState {
  paperId: string;
  title: string;
  opensAt: string;
  closesAt: string;
  durationMinutes: string;
  accessMode: "guest_allowed" | "login_required";
  setMode: "single" | "random";
  setCode: string;
  maxAttempts: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  negativeMark: string;
  useQuestionDeductions: boolean;
  resultsVisibility: "immediate" | "after_close" | "never";
  showCorrectAnswers: boolean;
}

/** Create or edit a session. No late-join setting: joiners always get the remaining time (spec 5). */
export function SessionForm({ id }: { id?: string }): JSX.Element {
  const [shareAfterSave, setShareAfterSave] = useState(true);
  const paperParam = useQueryParam("paper");
  const room = useApi<Room>(id ? `/rooms/${id}` : null);
  const [paper, setPaper] = useState<Paper | null>(null);
  const [f, setF] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { toast } = useUi();
  const getActions = useResourceActions("rooms");
  const existingRoom = room.data;
  const canEdit = existingRoom ? getActions(existingRoom).canEdit : false;
  const legacyPaperId = canEdit && existingRoom?.canEdit === undefined ? existingRoom?.paperId : undefined;
  const paperIdToLoad = id ? legacyPaperId : paperParam;
  useEffect(() => {
    if (paperIdToLoad) get<Paper>(`/papers/${paperIdToLoad}`).then(setPaper).catch(setError);
  }, [paperIdToLoad]);
  useEffect(() => {
    if (id && room.data && !f) {
      const r = room.data;
      setF({ paperId: r.paperId, title: r.title, opensAt: toLocalInput(r.opensAt), closesAt: toLocalInput(r.closesAt), durationMinutes: r.durationMinutes ? String(r.durationMinutes) : "",
        accessMode: r.accessMode, setMode: r.setMode, setCode: r.setCode ?? "A", maxAttempts: String(r.maxAttempts), shuffleQuestions: r.shuffleQuestions,
        shuffleOptions: r.shuffleOptions, negativeMark: String(r.negativeMark), useQuestionDeductions: !!r.useQuestionDeductions,
        resultsVisibility: r.resultsVisibility, showCorrectAnswers: r.showCorrectAnswers });
    }
    if (!id && paper && !f) {
      setF({ paperId: paper.id, title: paper.title, opensAt: "", closesAt: "", durationMinutes: paper.details.durationMinutes ? String(paper.details.durationMinutes) : "",
        accessMode: "guest_allowed", setMode: "single", setCode: "A", maxAttempts: "1", shuffleQuestions: true, shuffleOptions: true, negativeMark: "0", useQuestionDeductions: true,
        resultsVisibility: "after_close", showCorrectAnswers: false });
    }
  }, [id, room.data, paper, f]);
  if (!id && !paperParam) {
    return (
      <>
        <PageHead title="New online session" />
        <div className="card"><p>Sessions are created from a paper. Open the <Link to="/papers">Question Papers library</Link>, pick a paper and choose "Online session".</p></div>
      </>
    );
  }
  if (room.error) return <ErrorState error={room.error} onRetry={room.reload} />;
  if (id && existingRoom && !canEdit) {
    return <><PageHead title="Edit session" /><div className="alert info">You do not have permission to edit this session. <Link to={`/sessions/${id}`}>Back to session</Link></div></>;
  }
  if (legacyPaperId && !paper) return error ? <ErrorState error={error} /> : <Loading />;
  if (!f) return error ? <ErrorState error={error} /> : <Loading />;
  const sets = existingRoom?.paperSets ?? paper?.sets ?? [];
  const status = room.data?.status ?? "draft";
  const setupLocked = !!id && status !== "draft" && status !== "scheduled";
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  const set = (p: Partial<FormState>): void => setF({ ...f, ...p });
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const body = {
      paperId: f.paperId, title: f.title,
      opensAt: setupLocked ? undefined : fromLocalInput(f.opensAt),
      closesAt: status === "closed" || status === "archived" ? undefined : fromLocalInput(f.closesAt),
      durationMinutes: f.durationMinutes ? Number(f.durationMinutes) : undefined, clearDuration: !f.durationMinutes,
      accessMode: f.accessMode, setMode: f.setMode, setCode: f.setCode, maxAttempts: Number(f.maxAttempts) || 1,
      shuffleQuestions: f.shuffleQuestions, shuffleOptions: f.shuffleOptions,
      useQuestionDeductions: setupLocked ? undefined : f.useQuestionDeductions,
      negativeMark: setupLocked || f.useQuestionDeductions ? undefined : Number(f.negativeMark),
      resultsVisibility: f.resultsVisibility, showCorrectAnswers: f.showCorrectAnswers, version: room.data?.version,
    };
    try {
      const r = id ? await patch<Room>(`/rooms/${id}`, body) : await post<Room>("/rooms", body);
      toast(id ? "Session updated" : "Session created");
      navigate(`/sessions/${r.id}${!id && shareAfterSave ? "?share=1" : ""}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHead crumbs={<><Link to="/sessions">Online sessions</Link> / {id ? "Edit" : "New"}</>} title={id ? "Edit session" : "New online session"} />
      {id && existingRoom ? (
        <div className="alert info">Paper <span className="mono">{existingRoom.paperPublicId}</span> - {existingRoom.paperTitle}</div>
      ) : paper ? (
        <div className="alert info">
          Paper <Link to={`/papers/${paper.id}`} className="mono">{paper.publicId}</Link> - {paper.title} ({paper.mcqCount} MCQ, {paper.descriptiveCount} descriptive, {fmtMarks(paper.totalMarks)} marks).
          {!id && paper.status !== "finalised" ? " Creating a session finalises the paper so the test cannot change." : ""}
        </div>
      ) : null}
      {error && !Object.keys(fe).length ? <FormError error={error} /> : null}
      <section className="card">
        <TextField label="Session title" value={f.title} onChange={(v) => set({ title: v })} />
        <div className="grid cols-3">
          <TextField label="Opening time (optional)" type="datetime-local" value={f.opensAt} onChange={(v) => set({ opensAt: v })} error={fe.opensAt}
            hint="Empty = stays closed until you select Open now" disabled={setupLocked} />
          <TextField label="Closing time (optional)" type="datetime-local" value={f.closesAt} onChange={(v) => set({ closesAt: v })} error={fe.closesAt}
            hint="Empty = stays open until you select Close now" disabled={status === "closed" || status === "archived"} />
          <TextField label="Time limit per student (minutes, optional)" type="number" min={1} max={600} value={f.durationMinutes} onChange={(v) => set({ durationMinutes: v })}
            error={fe.durationMinutes} hint="Never beyond the closing time" />
        </div>
        <div className="alert info small">
          A student's deadline is the earliest of start time + time limit and the closing time. Someone who joins 20 minutes before closing gets 20 minutes. There is no late-join setting.
        </div>
        <div className="grid cols-3">
          <SelectField label="Access" value={f.accessMode} disabled={setupLocked} onChange={(v) => set({ accessMode: v })} options={[{ value: "guest_allowed", label: "Guests allowed (name required)" }, { value: "login_required", label: "Login required" }]} />
          <SelectField label="Question set" value={f.setMode === "random" ? "random" : f.setCode} disabled={setupLocked} onChange={(v) => (v === "random" ? set({ setMode: "random" }) : set({ setMode: "single", setCode: v }))}
            options={[...sets.map((s) => ({ value: s, label: `Set ${s} for everyone` })), ...(sets.length > 1 ? [{ value: "random", label: "Random set per student" }] : [])]} />
          <TextField label="Attempts per student" type="number" min={1} value={f.maxAttempts} disabled={setupLocked} onChange={(v) => set({ maxAttempts: v })} />
        </div>
        <div className="grid cols-3">
          <div className="stack">
            <SelectField label="Negative marking" value={f.useQuestionDeductions ? "question" : "session"} disabled={setupLocked}
              options={[{ value: "question", label: "Use the paper’s deductions" }, { value: "session", label: "Use a fixed deduction for this session" }]}
              onChange={(v) => set({ useQuestionDeductions: v === "question" })} />
            {!f.useQuestionDeductions ? <TextField label="Deduction per wrong answer (marks)" type="number" step="0.01" min={0} max={100}
              value={f.negativeMark} onChange={(v) => set({ negativeMark: v })} disabled={setupLocked} error={fe.negativeMark} hint="0 turns deductions off." /> : null}
          </div>
          <SelectField label="Show results" value={f.resultsVisibility} onChange={(v) => set({ resultsVisibility: v })}
            options={[{ value: "immediate", label: "Immediately after submission" }, { value: "after_close", label: "After the session closes" }, { value: "never", label: "Never" }]} />
          <div className="field">
            <div className="row help-row">
              <span className="label">Test delivery</span>
              <HelpTip topic="Test delivery">These settings can shuffle the selected set again for each student. Leave them off to use the exact order of the paper set.</HelpTip>
            </div>
            <Check label="Shuffle question order" checked={f.shuffleQuestions} onChange={(v) => set({ shuffleQuestions: v })} disabled={setupLocked} />
            <Check label="Shuffle answer options" checked={f.shuffleOptions} onChange={(v) => set({ shuffleOptions: v })} disabled={setupLocked} />
            <Check label="Show correct answers with results" checked={f.showCorrectAnswers} onChange={(v) => set({ showCorrectAnswers: v })} disabled={f.resultsVisibility === "never"} />
          </div>
        </div>
      </section>
      <div className="row end">
        {!id ? <ShareAfterSave checked={shareAfterSave} onChange={setShareAfterSave} /> : null}
        <Link className="btn" to={id ? `/sessions/${id}` : `/papers/${f.paperId}`}>Cancel</Link>
        <Button variant="primary" busy={busy} onClick={() => void save()}>{id ? "Save" : "Create session"}</Button>
      </div>
    </>
  );
}

export function SessionDetail({ id, monitor }: { id: string; monitor?: boolean }): JSX.Element {
  const r = useApi<Room>(`/rooms/${id}`);
  const [room, setRoom] = useState<Room | null>(null);
  const [busy, setBusy] = useState("");
  const { toast, confirm } = useUi();
  const getActions = useResourceActions("rooms");
  useEffect(() => {
    if (r.data) setRoom(r.data);
  }, [r.data]);
  useVisiblePolling(() => {
    get<Room>(`/rooms/${id}/monitor`).then(setRoom).catch(() => undefined);
  }, 30000, !!room && (room.status === "open" || room.status === "scheduled" || !!monitor));
  if (r.loading && !room) return <Loading />;
  if (r.error || !room) return <ErrorState error={r.error} onRetry={r.reload} />;
  const { canEdit, canDelete, canGrade } = getActions(room);
  const link = `${window.location.origin}/join/${room.code}`;
  const act = async (label: string, fn: () => Promise<Room>, msg: string): Promise<void> => {
    setBusy(label);
    try {
      setRoom(await fn());
      toast(msg);
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy("");
    }
  };
  return (
    <>
      <PageHead crumbs={<><Link to="/sessions">Online sessions</Link> / {room.title}</>} title={<>{room.title} <StatusBadge status={room.status} /></>} actions={<>
        {room.canShare ? <ShareButton key={id} resource="rooms" id={id} /> : null}
        {canEdit && (room.status === "draft" || room.status === "scheduled") ? (
          <Button variant="primary" icon="play" busy={busy === "open"} onClick={() => void act("open", () => post<Room>(`/rooms/${id}/open`), "Session is open")}>Open now</Button>
        ) : null}
        {canEdit && (room.status === "open" || room.status === "scheduled") ? (
          <Button variant="danger" icon="stop" busy={busy === "close"} onClick={async () => {
            if (await confirm({ title: "Close the session now?", message: `${room.counts.writing} student(s) are writing. Their saved answers are submitted automatically.`, confirmLabel: "Close now", danger: true }))
              void act("close", () => post<Room>(`/rooms/${id}/close`), "Session closed; attempts submitted");
          }}>Close now</Button>
        ) : null}
        {canEdit && room.status === "closed" ? <Button busy={busy === "arch"} onClick={() => void act("arch", () => post<Room>(`/rooms/${id}/archive`), "Session archived")}>Archive</Button> : null}
        {canEdit ? <Link className="btn" to={`/sessions/${id}/edit`}><Icon name="edit" size={18} /> Edit session</Link> : null}
        {canDelete && room.status !== "open" ? (
          <Button variant="danger" iconOnly icon="trash" aria-label="Delete session" onClick={async () => {
            if (!(await confirm({ title: "Delete session?", message: "Attempts are kept in the database but the session is hidden.", confirmLabel: "Delete", danger: true }))) return;
            try {
              await del(`/rooms/${id}`);
              navigate("/sessions");
            } catch (e) {
              toast(errorMessage(e), { tone: "error" });
            }
          }} />
        ) : null}
      </>} />
      <div className="split">
        <section className="card">
          <h2>Join details</h2>
          <div className="row" style={{ alignItems: "flex-start", gap: 24 }}>
            <div className="qr-box"><QrCode text={link} label={`QR code for ${link}`} /></div>
            <div className="stack">
              <div><div className="small muted">Session code</div><div className="big-code">{room.code}</div></div>
              <div className="small mono" style={{ wordBreak: "break-all" }}>{link}</div>
              <div className="row">
                <Button size="sm" icon="copy" onClick={() => void navigator.clipboard.writeText(link).then(() => toast("Link copied"))}>Copy link</Button>
                <Button size="sm" icon="copy" onClick={() => void navigator.clipboard.writeText(room.code).then(() => toast("Code copied"))}>Copy code</Button>
              </div>
            </div>
          </div>
        </section>
        <section className="card">
          <h2>Monitor</h2>
          <div className="grid cols-3">
            <div className="stat"><div className="n">{room.counts.joined}</div><div className="l">Joined</div></div>
            <div className="stat"><div className="n">{room.counts.writing}</div><div className="l">Writing</div></div>
            <div className="stat"><div className="n">{room.counts.submitted}</div><div className="l">Submitted</div></div>
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>
            {room.counts.graded} graded. Tab switches recorded: {room.counts.tabSwitches} (informational). Refreshes every 30 seconds while this page is visible.
          </p>
          <div className="row">
            {canGrade && (room.counts.awaitingGrading ?? room.counts.submitted - room.counts.graded) > 0 ? (
              <Link className="btn" to={`/sessions/${id}/grading`}>
                Grade descriptive answers ({room.counts.awaitingGrading ?? room.counts.submitted - room.counts.graded})
              </Link>
            ) : canGrade && room.counts.submitted > 0 ? <span className="small muted">Nothing to grade: no descriptive answers are waiting.</span> : null}
            <Link className="btn primary" to={`/sessions/${id}/results`}>Results</Link>
          </div>
        </section>
      </div>
      <section className="card">
        <h2>Settings</h2>
        <dl className="kv">
          <dt>Paper</dt><dd><Link to={`/papers/${room.paperId}`} className="mono">{room.paperPublicId}</Link> {room.paperTitle}</dd>
          <dt>Opens</dt><dd>{room.opensAt ? fmtDateTime(room.opensAt) : "When you select Open now"}{room.openedAt ? ` (opened ${fmtDateTime(room.openedAt)})` : ""}</dd>
          <dt>Closes</dt><dd>{room.closesAt ? fmtDateTime(room.closesAt) : "When you select Close now"}{room.closedAt ? ` (closed ${fmtDateTime(room.closedAt)})` : ""}</dd>
          <dt>Time limit</dt><dd>{room.durationMinutes ? `${room.durationMinutes} minutes per student` : "None"}</dd>
          <dt>Access</dt><dd>{room.accessMode === "guest_allowed" ? "Guests allowed" : "Login required"}</dd>
          <dt>Set</dt><dd>{room.setMode === "random" ? "Random set per student" : `Set ${room.setCode}`}</dd>
          <dt>Attempts</dt><dd>{room.maxAttempts}</dd>
          <dt>Negative marking</dt><dd>{room.useQuestionDeductions ? "Uses question deductions from the paper" : room.negativeMark > 0 ? `${room.negativeMark} per wrong MCQ` : "Off"}</dd>
          <dt>Results</dt><dd>{room.resultsVisibility.replace("_", " ")}{room.showCorrectAnswers ? ", with correct answers" : ""}</dd>
          <dt>Shuffle</dt><dd>{[room.shuffleQuestions && "questions", room.shuffleOptions && "options"].filter(Boolean).join(" and ") || "None"}</dd>
        </dl>
        {room.status === "open" ? <p className="small muted" style={{ marginTop: 8 }}>While open, you can add, change or remove the closing time in Settings. Deadlines of students who are writing are recalculated.</p> : null}
        <Badge tone="gray">Server time {fmtDateTime(room.serverTime)}</Badge>
      </section>
    </>
  );
}
