import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ErrorState, Loading, useUi } from "../../components/ui";
import { ApiError, errorMessage, get, patch, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDuration, fmtMarks } from "../../lib/format";
import { Link } from "../../lib/router";
import type { AnswerValue, Attempt } from "../../lib/types";

type SaveState = "saved" | "saving" | "pending" | "offline";

/** Distraction-free test player (UI-05, spec 20.3). */
export function Player({ attemptId }: { attemptId: string }): JSX.Element {
  const [att, setAtt] = useState<Attempt | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [idx, setIdx] = useState(0);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<string>("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const pending = useRef<Record<string, AnswerValue>>({});
  const tabSwitches = useRef(0);
  const submitting = useRef(false);
  const { confirm, toast } = useUi();
  const { user } = useAuth();
  const backupKey = `qp-attempt-${attemptId}`;

  const load = useCallback(async (): Promise<void> => {
    try {
      const a = await get<Attempt>(`/attempts/${attemptId}`);
      setOffset(new Date(a.serverTime).getTime() - Date.now());
      const local = JSON.parse(localStorage.getItem(backupKey) ?? "{}") as Record<string, AnswerValue>;
      const merged = a.status === "in_progress" ? { ...a.answers, ...local } : a.answers;
      if (a.status === "in_progress" && Object.keys(local).length) pending.current = { ...local };
      setAnswers(merged);
      setAtt(a);
      if (a.status !== "in_progress") localStorage.removeItem(backupKey);
    } catch (e) {
      setError(e);
    }
  }, [attemptId, backupKey]);
  useEffect(() => {
    void load();
  }, [load]);

  const flush = useCallback(async (): Promise<boolean> => {
    const batch = pending.current;
    if (!Object.keys(batch).length) return true;
    pending.current = {};
    setSaveState("saving");
    try {
      const r = await patch<{ savedAt: string }>(`/attempts/${attemptId}/answers`, { answers: batch });
      setSavedAt(new Date(r.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      setSaveState(Object.keys(pending.current).length ? "pending" : "saved");
      if (!Object.keys(pending.current).length) localStorage.removeItem(backupKey);
      return true;
    } catch (e) {
      pending.current = { ...batch, ...pending.current };
      if (e instanceof ApiError && (e.code === "attempt_closed" || e.code === "deadline_passed")) {
        localStorage.removeItem(backupKey);
        void load();
        return false;
      }
      setSaveState("offline");
      return false;
    }
  }, [attemptId, backupKey, load]);

  // Autosave changed answers at most every 15 seconds (spec 7.5, 20.3).
  useEffect(() => {
    const t = setInterval(() => void flush(), 15000);
    return () => clearInterval(t);
  }, [flush]);
  useEffect(() => {
    const onVis = (): void => {
      if (document.visibilityState === "hidden" && att?.status === "in_progress") {
        tabSwitches.current++;
        void flush();
        void post(`/attempts/${attemptId}/events`, { type: "tab_switch", count: 1 }).catch(() => undefined);
      }
    };
    const onHide = (): void => void flush();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onHide);
    };
  }, [att, attemptId, flush]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const submit = useCallback(async (auto = false): Promise<void> => {
    if (submitting.current || !att) return;
    if (!auto) {
      const unanswered = att.questions.filter((q) => !isAnswered(answers[q.itemId])).length;
      const ok = await confirm({ title: "Submit the test?", message: unanswered ? `${unanswered} question(s) are not answered. You cannot change answers after submitting.` : "You cannot change answers after submitting.", confirmLabel: "Submit" });
      if (!ok) return;
    }
    submitting.current = true;
    await flush();
    try {
      const a = await post<Attempt>(`/attempts/${attemptId}/submit`);
      localStorage.removeItem(backupKey);
      setAtt(a);
      setAnswers(a.answers);
      if (auto) toast("Time is up. Your answers were submitted.");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
      void load();
    } finally {
      submitting.current = false;
    }
  }, [att, answers, attemptId, backupKey, confirm, flush, load, toast]);

  const deadline = att?.deadlineAt ? new Date(att.deadlineAt).getTime() : null;
  const remaining = deadline !== null ? Math.max(0, Math.floor((deadline - (now + offset)) / 1000)) : null;
  useEffect(() => {
    if (att?.status === "in_progress" && remaining === 0) void submit(true);
  }, [remaining, att, submit]);

  if (error) {
    return (
      <div className="content">
        {error instanceof ApiError && (error.status === 401 || error.status === 404) ? (
          <div className="alert error">This attempt could not be opened on this device. Use your resume key on the join page, or log in with the account you started with. <Link to="/join">Join page</Link></div>
        ) : <ErrorState error={error} onRetry={() => void load()} />}
      </div>
    );
  }
  if (!att) return <Loading label="Loading your test" />;

  if (att.status !== "in_progress") return <ResultView att={att} answers={answers} loggedIn={!!user} />;

  const q = att.questions[idx];
  const setAnswer = (v: AnswerValue): void => {
    setAnswers((a) => ({ ...a, [q.itemId]: v }));
    pending.current = { ...pending.current, [q.itemId]: v };
    localStorage.setItem(backupKey, JSON.stringify({ ...(JSON.parse(localStorage.getItem(backupKey) ?? "{}") as object), [q.itemId]: v }));
    setSaveState("pending");
  };
  const go = (i: number): void => {
    void flush();
    setIdx(Math.max(0, Math.min(att.questions.length - 1, i)));
    setPaletteOpen(false);
    window.scrollTo(0, 0);
  };
  const cur = answers[q.itemId];
  const answeredCount = att.questions.filter((x) => isAnswered(answers[x.itemId])).length;
  const saveText = saveState === "saving" ? "Saving..." : saveState === "pending" ? "Unsaved changes" : saveState === "offline" ? "Offline - will retry" : savedAt ? `Saved ${savedAt}` : "All answers saved";
  return (
    <div className="player">
      <header className="player-top">
        <div className="title">{att.roomTitle}</div>
        <span className="save-state" aria-live="polite">{saveText}</span>
        {remaining !== null ? (
          <span className={`timer ${remaining < 300 ? "low" : ""}`} role="timer" aria-label="Time remaining">{fmtDuration(remaining)}</span>
        ) : <span className="small">No time limit - the session closes when the teacher ends it</span>}
        <Button size="sm" className="palette-toggle" onClick={() => setPaletteOpen(!paletteOpen)}>{answeredCount}/{att.questions.length}</Button>
      </header>
      <div className="player-body">
        <main>
          <div className="qcard">
            <div className="row between small muted" style={{ marginBottom: 8 }}>
              <span>Question {q.number} of {att.questions.length} {q.section === "descriptive" ? "(descriptive)" : q.multi ? "(select all that apply)" : ""}</span>
              <span>{fmtMarks(q.marks)} mark(s)</span>
            </div>
            <div className="stem">{q.stem}</div>
            {q.options ? (
              <div role={q.multi ? "group" : "radiogroup"} aria-label="Options">
                {q.options.map((o) => {
                  const selected = (cur?.sel ?? []).includes(o.value);
                  return (
                    <label key={o.value} className={`choice ${selected ? "selected" : ""}`}>
                      <input type={q.multi ? "checkbox" : "radio"} name={q.itemId} checked={selected} onChange={() => {
                        const prev = cur?.sel ?? [];
                        setAnswer({ sel: q.multi ? (selected ? prev.filter((v) => v !== o.value) : [...prev, o.value]) : [o.value] });
                      }} />
                      <span className="lab">{o.label}.</span><span>{o.text}</span>
                    </label>
                  );
                })}
                {(cur?.sel ?? []).length ? <Button size="sm" variant="ghost" onClick={() => setAnswer({ sel: [] })}>Clear answer</Button> : null}
              </div>
            ) : (
              <textarea aria-label="Your answer" rows={10} value={cur?.text ?? ""} onChange={(e) => setAnswer({ text: e.target.value })} placeholder="Write your answer here" />
            )}
            <div className="player-nav">
              <Button onClick={() => go(idx - 1)} disabled={idx === 0}>Previous</Button>
              {idx < att.questions.length - 1 ? <Button variant="primary" onClick={() => go(idx + 1)}>Next</Button> : <Button variant="primary" onClick={() => void submit()}>Submit test</Button>}
            </div>
          </div>
        </main>
        <aside className={`player-side card ${paletteOpen ? "open" : ""}`}>
          <h2>Questions</h2>
          <p className="small muted">{answeredCount} of {att.questions.length} answered</p>
          <div className="palette">
            {att.questions.map((x, i) => (
              <button key={x.itemId} className={`${isAnswered(answers[x.itemId]) ? "answered" : ""} ${i === idx ? "current" : ""}`} onClick={() => go(i)} aria-label={`Question ${x.number}${isAnswered(answers[x.itemId]) ? ", answered" : ""}`}>
                {x.number}
              </button>
            ))}
          </div>
          <Button variant="primary" style={{ width: "100%", marginTop: 16 }} onClick={() => void submit()}>Submit test</Button>
          {att.negativeMark > 0 ? <p className="small muted" style={{ marginTop: 8 }}>Wrong MCQ answers lose {att.negativeMark} mark(s). Unanswered questions lose nothing.</p> : null}
        </aside>
      </div>
    </div>
  );
}

function isAnswered(v?: AnswerValue): boolean {
  return !!v && ((v.sel?.length ?? 0) > 0 || !!v.text?.trim());
}

function ResultView({ att, answers, loggedIn }: { att: Attempt; answers: Record<string, AnswerValue>; loggedIn: boolean }): JSX.Element {
  const r = att.result;
  return (
    <div className="auth-wrap" style={{ alignItems: "flex-start" }}>
      <main className="card" style={{ width: "min(860px, 100%)" }}>
        <h1>{att.roomTitle}</h1>
        <div className="alert success">Your answers have been submitted{att.submittedAt ? ` at ${new Date(att.submittedAt).toLocaleString()}` : ""}.</div>
        {!r ? (
          <p>{att.resultsVisibility === "never" ? "Results are not shown for this test." : "Results will be available after the session closes."}</p>
        ) : (
          <>
            <div className="grid cols-3" style={{ marginBottom: 16 }}>
              <div className="stat"><div className="n">{fmtMarks(r.totalScore)} / {fmtMarks(r.maxScore)}</div><div className="l">Total score</div></div>
              <div className="stat"><div className="n">{fmtMarks(r.mcqScore)}</div><div className="l">MCQ score</div></div>
              <div className="stat"><div className="n">{r.pendingGrading ? "Pending" : fmtMarks(r.descriptiveScore)}</div><div className="l">Descriptive score</div></div>
            </div>
            {r.pendingGrading ? <div className="alert info">Some descriptive answers are still being graded. Check again later.</div> : null}
            {att.questions.map((q) => {
              const res = r.questions.find((x) => x.itemId === q.itemId);
              const sel = answers[q.itemId]?.sel ?? [];
              return (
                <div key={q.itemId} className="qcard" style={{ marginBottom: 12 }}>
                  <div className="row between small"><strong>Question {q.number}</strong><span>{res ? `${fmtMarks(res.awarded)} / ${fmtMarks(res.max)}` : ""}</span></div>
                  <div className="stem" style={{ fontSize: "1rem" }}>{q.stem}</div>
                  {q.options?.map((o) => {
                    const correct = res?.correctValues?.includes(o.value);
                    const chosen = sel.includes(o.value);
                    return (
                      <div key={o.value} className={`choice ${correct ? "correct" : chosen && res?.correctValues ? "wrong" : chosen ? "selected" : ""}`} style={{ cursor: "default" }}>
                        <span className="lab">{o.label}.</span><span>{o.text}</span>{chosen ? <span className="small muted">(your answer)</span> : null}
                      </div>
                    );
                  })}
                  {q.section === "descriptive" ? <div className="pre small" style={{ background: "#f6f9fa", padding: 8, borderRadius: 8 }}>{answers[q.itemId]?.text || "(not answered)"}</div> : null}
                  {res?.modelAnswer ? <div className="small" style={{ marginTop: 6 }}><strong>Model answer:</strong> <span className="pre">{res.modelAnswer}</span></div> : null}
                  {res?.explanation ? <div className="small" style={{ marginTop: 6 }}><strong>Explanation:</strong> {res.explanation}</div> : null}
                  {res?.feedback ? <div className="small" style={{ marginTop: 6 }}><strong>Feedback:</strong> {res.feedback}</div> : null}
                </div>
              );
            })}
          </>
        )}
        <div className="row">{loggedIn ? <Link className="btn primary" to="/my-tests">My tests</Link> : <Link className="btn" to="/join">Back to join page</Link>}</div>
      </main>
    </div>
  );
}
