import { useCallback, useEffect, useState } from "react";
import { Logo } from "../../components/icons";
import { Turnstile } from "../../components/Turnstile";
import { Button, FormError, TextField } from "../../components/ui";
import { ApiError, get, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDateTime, fmtMarks } from "../../lib/format";
import { Link, navigate, useQueryParam } from "../../lib/router";
import type { JoinInfo } from "../../lib/types";

/** Join by code (spec 20.2). Works without login when the session allows guests. */
export function JoinPage({ code }: { code?: string }): JSX.Element {
  const { user } = useAuth();
  const [entered, setEntered] = useState(code ?? "");
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [name, setName] = useState(user?.fullName ?? "");
  const [roll, setRoll] = useState("");
  const [resumeKey, setResumeKey] = useState("");
  const resumeRequested = useQueryParam("resume") === "1";
  const [showResume, setShowResume] = useState(resumeRequested);
  const [resumeError, setResumeError] = useState<unknown>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [issuedKey, setIssuedKey] = useState<{ key: string; attemptId: string } | null>(null);
  const onToken = useCallback((t: string) => setToken(t), []);

  useEffect(() => {
    if (!code) return;
    setError(null);
    get<JoinInfo>(`/join/${encodeURIComponent(code)}`).then(setInfo).catch(setError);
  }, [code]);

  const start = async (useResume: boolean): Promise<void> => {
    if (!info) return;
    setBusy(true);
    if (useResume) setResumeError(null);
    else setError(null);
    try {
      const r = await post<{ attemptId: string; resumeKey?: string }>(`/join/${info.code}`, useResume ? { resumeKey } : { guestName: name, guestRollNumber: roll, turnstileToken: token });
      if (r.resumeKey) setIssuedKey({ key: r.resumeKey, attemptId: r.attemptId });
      else navigate(`/test/${r.attemptId}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "login_required") navigate(`/login?next=${encodeURIComponent(`/join/${info.code}`)}`);
      else if (useResume) setResumeError(e);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const shell = (children: JSX.Element): JSX.Element => (
    <div className="auth-wrap">
      <main className="auth-card" style={{ width: "min(520px, 100%)" }}>
        <div className="brand"><span style={{ background: "var(--primary)", borderRadius: 8, display: "inline-flex", padding: 2 }}><Logo /></span>Join a test</div>
        {children}
      </main>
    </div>
  );

  if (issuedKey) {
    return shell(
      <>
        <h1>Your resume key</h1>
        <p>Save this private key and session code <strong>{info?.code}</strong>. Use them to resume your attempt or view your test results when they’re released.</p>
        <div className="big-code" style={{ fontSize: "1.3rem", wordBreak: "break-all", letterSpacing: "0.08em" }}>{issuedKey.key}</div>
        <Button variant="primary" style={{ width: "100%", marginTop: 16 }} onClick={() => navigate(`/test/${issuedKey.attemptId}`)}>Start the test</Button>
      </>,
    );
  }
  if (!code) {
    return shell(
      <form onSubmit={(e) => { e.preventDefault(); if (entered.trim()) navigate(`/join/${entered.trim().toUpperCase()}`); }}>
        <h1>Enter the session code</h1>
        <p>Use your session code to join a test or find a previous guest attempt.</p>
        <TextField label="Session code" value={entered} onChange={(v) => setEntered(v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))} placeholder="ABC234" autoFocus />
        <Button type="submit" variant="primary" style={{ width: "100%" }} disabled={entered.length < 6}>Continue</Button>
        <hr className="sep" />
        {user ? <Link to="/my-tests">My tests</Link> : <Link to="/login">Log in</Link>}
      </form>,
    );
  }
  if (!info) return shell(error ? <><FormError error={error} /><Link to="/join">Try another code</Link></> : <p>Loading...</p>);
  const open = info.status === "open";
  const ended = info.status === "closed" || info.status === "archived";
  const canResume = !user && (open || ended);
  const showRecovery = canResume && (ended || showResume);
  return shell(
    <>
      <h1>{info.title}</h1>
      <dl className="kv" style={{ marginBottom: 16 }}>
        <dt>Questions</dt><dd>{info.questionCount} ({fmtMarks(info.totalMarks)} marks)</dd>
        <dt>Time limit</dt><dd>{info.durationMinutes ? `${info.durationMinutes} minutes` : "None"}{info.closesAt ? `, closes ${fmtDateTime(info.closesAt)}` : ""}</dd>
        {info.negativeMark > 0 ? <><dt>Negative marking</dt><dd>-{info.negativeMark} per wrong MCQ (unanswered: 0)</dd></> : null}
        {info.hasQuestionDeductions ? <><dt>Negative marking</dt><dd>Some MCQs deduct marks for wrong answers. Any deduction is shown on the question.</dd></> : null}
        <dt>Status</dt><dd>{info.status}</dd>
      </dl>
      {info.closesAt && info.durationMinutes ? <div className="alert info small">If you start late you get only the time left before closing.</div> : null}
      <FormError error={error} />
      {!open ? (
        <div className="alert warn">{info.status === "draft" || info.status === "scheduled" ? `This session has not opened yet.${info.opensAt ? ` It opens at ${fmtDateTime(info.opensAt)}.` : ""}` : "This session is closed."}</div>
      ) : user ? (
        info.existingAttemptId ? (
          <Button variant="primary" style={{ width: "100%" }} onClick={() => navigate(`/test/${info.existingAttemptId}`)}>Resume my attempt</Button>
        ) : info.attemptsUsed >= info.maxAttempts ? (
          <div className="alert warn">You have used all {info.maxAttempts} attempt(s). See <Link to="/my-tests">My tests</Link>.</div>
        ) : (
          <Button variant="primary" busy={busy} style={{ width: "100%" }} onClick={() => void start(false)}>Start as {user.fullName}</Button>
        )
      ) : info.accessMode === "login_required" ? (
        <Link className="btn primary" style={{ width: "100%" }} to={`/login?next=${encodeURIComponent(`/join/${info.code}`)}`}>Log in to join</Link>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void start(false); }}>
          <TextField label="Your name" value={name} onChange={setName} required autoComplete="name" />
          <TextField label="Roll number (optional)" value={roll} onChange={setRoll} />
          <Turnstile siteKey={info.turnstileSiteKey} onToken={onToken} />
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()} style={{ width: "100%" }}>Start as guest</Button>
          <p className="small muted" style={{ marginTop: 8 }}>Have an account? <Link to={`/login?next=${encodeURIComponent(`/join/${info.code}`)}`}>Log in to join</Link></p>
        </form>
      )}
      {canResume ? (
        <div style={{ marginTop: 16 }}>
          {ended ? <h2>View test results</h2> : (
            <Button variant="ghost" aria-expanded={showRecovery} onClick={() => setShowResume(!showResume)}>Resume or view results</Button>
          )}
          {showRecovery ? (
            <form aria-label="Recover guest attempt" onSubmit={(e) => { e.preventDefault(); void start(true); }}>
              <p className="small muted">Enter the private resume key you received when you joined as a guest.</p>
              <FormError error={resumeError} />
              <TextField label="Resume key" value={resumeKey} onChange={setResumeKey} required autoComplete="off" disabled={busy} />
              <Button type="submit" variant={ended ? "primary" : "default"} busy={busy} disabled={!resumeKey.trim()}>{ended ? "View test results" : "Open my attempt"}</Button>
            </form>
          ) : null}
        </div>
      ) : null}
    </>,
  );
}
