import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ErrorState, Loading, Pagination, useUi } from "../../components/ui";
import { ApiError, errorMessage, get, patch, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDuration, fmtMarks } from "../../lib/format";
import { useListPage } from "../../lib/hooks";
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
  const [review, setReview] = useState<string[]>([]);
  const [visited, setVisited] = useState<Set<string>>(new Set());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [checkingResults, setCheckingResults] = useState(false);
  const pending = useRef<Record<string, AnswerValue>>({});
  const inFlight = useRef<Promise<boolean> | null>(null);
  const submitting = useRef(false);
  const confirming = useRef(false);
  const autoSubmitted = useRef(false);
  const submitted = useRef(false);
  const paletteToggle = useRef<HTMLElement | null>(null);
  const palettePanel = useRef<HTMLElement>(null);
  const questionHeading = useRef<HTMLDivElement>(null);
  const { confirm, toast } = useUi();
  const { user } = useAuth();
  const backupKey = `qp-attempt-${attemptId}`;
  const reviewKey = `${backupKey}-review`;
  const visitedKey = `${backupKey}-visited`;

  const load = useCallback(async (checkResults = false): Promise<void> => {
    try {
      const a = await get<Attempt>(`/attempts/${attemptId}`);
      const receivedAt = Date.now();
      setNow(receivedAt);
      setOffset(new Date(a.serverTime).getTime() - receivedAt);
      const local = JSON.parse(localStorage.getItem(backupKey) ?? "{}") as Record<string, AnswerValue>;
      const merged = a.status === "in_progress" ? { ...a.answers, ...local } : a.answers;
      if (a.status === "in_progress" && Object.keys(local).length) pending.current = { ...local };
      setAnswers(merged);
      setAtt(a);
      setError(null);
      if (a.status === "in_progress") {
        setReview((localStorage.getItem(reviewKey) ?? "").split(",").filter(Boolean));
        setVisited(new Set((localStorage.getItem(visitedKey) ?? "").split(",").filter(Boolean)));
      } else {
        submitted.current = true;
        localStorage.removeItem(backupKey);
        localStorage.removeItem(reviewKey);
        localStorage.removeItem(visitedKey);
        pending.current = {};
      }
    } catch (e) {
      if (checkResults && !(e instanceof ApiError && (e.status === 401 || e.status === 404))) {
        toast(errorMessage(e), { tone: "error" });
      } else setError(e);
    }
  }, [attemptId, backupKey, reviewKey, visitedKey, toast]);
  useEffect(() => {
    void load();
  }, [load]);

  const flush = useCallback((): Promise<boolean> => {
    if (inFlight.current) return inFlight.current;
    if (!Object.keys(pending.current).length) return Promise.resolve(true);
    const save = async (): Promise<boolean> => {
      while (Object.keys(pending.current).length) {
        const batch = pending.current;
        pending.current = {};
        setSaveState("saving");
        try {
          await patch(`/attempts/${attemptId}/answers`, { answers: batch });
        } catch (e) {
          if (e instanceof ApiError && (e.code === "attempt_closed" || e.code === "deadline_passed")) {
            pending.current = {};
            localStorage.removeItem(backupKey);
            void load();
          } else {
            pending.current = { ...batch, ...pending.current };
            setSaveState("offline");
          }
          return false;
        }
      }
      localStorage.removeItem(backupKey);
      setSaveState("saved");
      return true;
    };
    inFlight.current = save().finally(() => { inFlight.current = null; });
    return inFlight.current;
  }, [attemptId, backupKey, load]);

  // Autosave changed answers at most every 15 seconds (spec 7.5, 20.3).
  useEffect(() => {
    const t = setInterval(() => void flush(), 15000);
    return () => clearInterval(t);
  }, [flush]);
  useEffect(() => {
    const onVis = (): void => {
      if (document.visibilityState === "hidden" && att?.status === "in_progress") {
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
    if (submitting.current || !att || (!auto && confirming.current)) return;
    if (!auto) {
      const unanswered = att.questions.filter((q) => !isAnswered(answers[q.itemId])).length;
      confirming.current = true;
      const ok = await confirm({ title: "Submit the test?", message: unanswered ? `${unanswered} question(s) are not answered. You cannot change answers after submitting.` : "You cannot change answers after submitting.", confirmLabel: "Submit" });
      confirming.current = false;
      if (!ok || submitting.current || submitted.current) return;
    }
    submitting.current = true;
    try {
      if (!(await flush()) && !auto) {
        toast("Your latest answers could not be saved. Reconnect and try submitting again.", { tone: "error" });
        return;
      }
      const a = await post<Attempt>(`/attempts/${attemptId}/submit`);
      submitted.current = true;
      localStorage.removeItem(backupKey);
      localStorage.removeItem(reviewKey);
      localStorage.removeItem(visitedKey);
      setAtt(a);
      setAnswers(a.answers);
      if (auto) toast("Time is up. Your answers were submitted.");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
      void load();
    } finally {
      submitting.current = false;
    }
  }, [att, answers, attemptId, backupKey, reviewKey, visitedKey, confirm, flush, load, toast]);

  const deadline = att?.deadlineAt ? new Date(att.deadlineAt).getTime() : null;
  const remaining = deadline !== null ? Math.max(0, Math.ceil((deadline - (now + offset)) / 1000)) : null;
  useEffect(() => {
    if (att?.status === "in_progress" && remaining === 0 && !submitting.current && !autoSubmitted.current) {
      autoSubmitted.current = true;
      void submit(true);
    }
  }, [remaining, att, submit]);
  const currentID = att?.status === "in_progress" ? att.questions[idx]?.itemId : undefined;
  useEffect(() => {
    if (!currentID || visited.has(currentID)) return;
    const next = new Set(visited).add(currentID);
    localStorage.setItem(visitedKey, [...next].join(","));
    setVisited(next);
  }, [currentID, visited, visitedKey]);
  useEffect(() => {
    if (paletteOpen) palettePanel.current?.focus();
  }, [paletteOpen]);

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

  if (att.status !== "in_progress") {
    const checkResults = async (): Promise<void> => {
      setCheckingResults(true);
      try {
        await load(true);
      } finally {
        setCheckingResults(false);
      }
    };
    return <ResultView att={att} answers={answers} loggedIn={!!user} checkingResults={checkingResults} onCheck={() => void checkResults()} />;
  }

  const q = att.questions[idx];
  const setAnswer = (v: AnswerValue): void => {
    if (submitting.current) return;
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
    questionHeading.current?.focus({ preventScroll: true });
  };
  const cur = answers[q.itemId];
  const answeredCount = att.questions.filter((x) => isAnswered(answers[x.itemId])).length;
  const saveText = saveState === "pending" ? "Unsaved changes" : saveState === "offline" ? "Not saved - will retry" : saveState === "saving" ? "Saving answers" : "";
  const marked = review.includes(q.itemId);
  return (
    <div className="player">
      <header className="player-top">
        <div className="title">{att.roomTitle}</div>
        <span className="save-state" aria-live="polite">{saveText}</span>
        {remaining !== null ? (
          <span className={`timer ${remaining < 300 ? "low" : ""}`} role="timer" aria-label="Time remaining">{fmtDuration(remaining)}</span>
        ) : null}
        <Button size="sm" variant="primary" className="player-submit" onClick={() => void submit()}
          aria-label={`Submit test, ${answeredCount} of ${att.questions.length} answered`}>Submit test</Button>
        <Button size="sm" className="palette-toggle" aria-expanded={paletteOpen} aria-controls="question-palette" onClick={(event) => {
          paletteToggle.current = event.currentTarget;
          setPaletteOpen(!paletteOpen);
        }}>Questions {answeredCount}/{att.questions.length}</Button>
        <nav className="player-nav" aria-label="Test navigation">
          <Button onClick={() => go(idx - 1)} disabled={idx === 0}>Previous</Button>
          <span>Question {idx + 1} of {att.questions.length}</span>
          {idx < att.questions.length - 1 ? <Button variant="primary" onClick={() => go(idx + 1)}>Next</Button> : (
            <Button variant="primary" onClick={() => {
              void flush();
              setPaletteOpen(true);
            }}>Review answers</Button>
          )}
        </nav>
      </header>
      <div className="player-body">
        <main>
          <div className="qcard">
            <div className="row between small muted" style={{ marginBottom: 8 }} tabIndex={-1} ref={questionHeading}>
              <span>Question {q.number} of {att.questions.length} {q.section === "descriptive" ? "(descriptive)" : q.multi ? "(select all that apply)" : ""}</span>
              <span>{fmtMarks(q.marks)} mark(s){q.negativeMark > 0 ? ` · −${fmtMarks(q.negativeMark)} if wrong` : ""}</span>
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
            <Button style={{ marginTop: 12 }} aria-pressed={marked} onClick={() => {
              const next = marked ? review.filter((id) => id !== q.itemId) : [...review, q.itemId];
              localStorage.setItem(reviewKey, next.join(","));
              setReview(next);
            }}>{marked ? "Remove review mark" : "Mark for review"}</Button>
          </div>
        </main>
        <aside id="question-palette" aria-label="Question navigator" ref={palettePanel} tabIndex={-1} className={`player-side card ${paletteOpen ? "open" : ""}`}>
          <div className="row between"><h2>Questions</h2><Button className="palette-toggle" size="sm" onClick={() => {
            setPaletteOpen(false);
            paletteToggle.current?.focus();
          }}>Close</Button></div>
          <p className="small muted">{answeredCount} of {att.questions.length} answered{review.length ? ` · ${review.length} marked for review` : ""}</p>
          <div className="palette">
            {att.questions.map((x, i) => {
              const status = questionStatus(isAnswered(answers[x.itemId]), review.includes(x.itemId), visited.has(x.itemId) || i === idx);
              return (
                <button key={x.itemId} type="button" className={`${status.key} ${i === idx ? "current" : ""}`} onClick={() => go(i)}
                  aria-current={i === idx ? "step" : undefined} aria-label={`Question ${x.number}, ${status.label}`}>
                  <span>{x.number}</span>
                  <small aria-hidden="true">{status.symbol}</small>
                </button>
              );
            })}
          </div>
          <ul className="palette-legend small">
            {Object.values(questionStatuses).map(({ key, symbol, label }) => <li key={key}><strong aria-hidden="true">{symbol}</strong> {label}</li>)}
          </ul>
          <Button variant="primary" style={{ width: "100%", marginTop: 16 }} onClick={() => void submit()}>Submit test</Button>
          {att.questions.some((question) => question.negativeMark > 0) ? <p className="small muted" style={{ marginTop: 8 }}>Unanswered questions do not lose marks.</p> : null}
        </aside>
      </div>
    </div>
  );
}

function isAnswered(v?: AnswerValue): boolean {
  return !!v && ((v.sel?.length ?? 0) > 0 || !!v.text?.trim());
}

const questionStatuses = {
  unvisited: { key: "unvisited", symbol: "-", label: "Not visited" },
  unanswered: { key: "unanswered", symbol: "N", label: "Not answered" },
  answered: { key: "answered", symbol: "A", label: "Answered" },
  review: { key: "review", symbol: "R", label: "Marked for review" },
  answeredReview: { key: "answered review", symbol: "A+R", label: "Answered and marked for review" },
};

function questionStatus(answered: boolean, marked: boolean, visited: boolean) {
  if (answered) return marked ? questionStatuses.answeredReview : questionStatuses.answered;
  if (marked) return questionStatuses.review;
  return visited ? questionStatuses.unanswered : questionStatuses.unvisited;
}

function ResultView({ att, answers, loggedIn, checkingResults, onCheck }: {
  att: Attempt; answers: Record<string, AnswerValue>; loggedIn: boolean; checkingResults: boolean; onCheck: () => void;
}): JSX.Element {
  const r = att.result;
  const page = useListPage(att.questions, 10);
  const byID = new Map(r?.questions.map((question) => [question.itemId, question]));
  return (
    <div className="auth-wrap" style={{ alignItems: "flex-start" }}>
      <main className="card" style={{ width: "min(860px, 100%)" }}>
        <h1>{att.roomTitle}</h1>
        <div className="alert success">Your answers have been submitted{att.submittedAt ? ` at ${new Date(att.submittedAt).toLocaleString()}` : ""}.</div>
        <div className="row between">
          <h2>Test results</h2>
          {att.resultsVisibility !== "never" && (!r || r.pendingGrading)
            ? <Button busy={checkingResults} onClick={onCheck}>Check for updates</Button> : null}
        </div>
        {!r ? (
          <p role="status">{att.resultsVisibility === "never" ? "Results are not shown for this test." : "Results will be available after the session closes."}</p>
        ) : (
          <>
            <div className="grid cols-3" style={{ marginBottom: 16 }}>
              <div className="stat"><div className="n">{fmtMarks(r.totalScore)} / {fmtMarks(r.maxScore)}</div><div className="l">Total score</div></div>
              <div className="stat"><div className="n">{fmtMarks(r.mcqScore)}</div><div className="l">MCQ score</div></div>
              <div className="stat"><div className="n">{r.pendingGrading ? "Pending" : fmtMarks(r.descriptiveScore)}</div><div className="l">Descriptive score</div></div>
            </div>
            {r.pendingGrading ? <div className="alert info">Some descriptive answers are still being graded. Check again later.</div> : null}
            <Pagination {...page.controls} />
            {page.items.map((q) => {
              const res = byID.get(q.itemId);
              const sel = answers[q.itemId]?.sel ?? [];
              return (
                <div key={q.itemId} className="qcard result-card">
                  <div className="row between small"><strong>Question {q.number}</strong><span>{res ? `${fmtMarks(res.awarded)} / ${fmtMarks(res.max)}` : ""}</span></div>
                  <div className="stem">{q.stem}</div>
                  {q.options?.map((o) => {
                    const correct = res?.correctValues?.includes(o.value);
                    const chosen = sel.includes(o.value);
                    return (
                      <div key={o.value} className={`choice ${correct ? "correct" : chosen && res?.correctValues ? "wrong" : chosen ? "selected" : ""}`} style={{ cursor: "default" }}>
                        <span className="lab">{o.label}.</span><span>{o.text}</span>{chosen ? <span className="small muted">(your answer)</span> : null}
                      </div>
                    );
                  })}
                  {q.section === "descriptive" ? <div className={`answer-pane small${answers[q.itemId]?.text ? "" : " empty"}`}>{answers[q.itemId]?.text || "Not answered"}</div> : null}
                  {res?.modelAnswer ? <div className="small" style={{ marginTop: 6 }}><strong>Model answer:</strong> <span className="pre">{res.modelAnswer}</span></div> : null}
                  {res?.explanation ? <div className="small" style={{ marginTop: 6 }}><strong>Explanation:</strong> {res.explanation}</div> : null}
                  {res?.feedback ? <div className="small" style={{ marginTop: 6 }}><strong>Feedback:</strong> {res.feedback}</div> : null}
                </div>
              );
            })}
          </>
        )}
        {att.guest ? (
          <>
            <p className="small muted">To check this attempt later or on another device, use your resume key with session code <strong>{att.roomCode}</strong>.</p>
            <Link className="btn" to={`/join/${encodeURIComponent(att.roomCode)}?resume=1`}>Back to session</Link>
          </>
        ) : <div className="row">{loggedIn ? <Link className="btn primary" to="/my-tests">My tests</Link> : <Link className="btn" to="/join">Back to join page</Link>}</div>}
      </main>
    </div>
  );
}
