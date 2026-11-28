import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Logo } from "../../components/icons";
import { Turnstile } from "../../components/Turnstile";
import { Button, FormError, PageHead, SelectField, TextField, useUi } from "../../components/ui";
import { ApiError, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { roleLabel } from "../../lib/format";
import { Link, navigate, useQueryParam } from "../../lib/router";
import type { User } from "../../lib/types";

function AuthCard({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <div className="auth-wrap">
      <main className="auth-card">
        <div className="brand">
          <span style={{ background: "var(--primary)", borderRadius: 8, display: "inline-flex", padding: 2 }}>
            <Logo />
          </span>
          Question Paper Platform
        </div>
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}

function homeFor(u: User): string {
  return u.permissions?.includes("papers.create") ? "/dashboard" : "/my-tests";
}

const loginRoles = [
  { value: "student", label: "Student" },
  { value: "admin", label: "Administrator" },
  { value: "setter", label: roleLabel.setter },
];

export function LoginPage(): JSX.Element {
  const { setUser, config, user } = useAuth();
  const next = useQueryParam("next");
  const requestedRole = useQueryParam("role");
  const [role, setRole] = useState(loginRoles.find((r) => r.value === requestedRole)?.value ?? "student");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [needTurnstile, setNeedTurnstile] = useState(false);
  const [token, setToken] = useState("");
  const onToken = useCallback((t: string) => setToken(t), []);
  useEffect(() => {
    if (user) navigate(user.mustChangePassword ? "/change-password" : next || homeFor(user), { replace: true });
  }, [user, next]);
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await post<User>("/auth/login", { email, password, role, rememberMe: remember, turnstileToken: token });
      setUser(u);
      navigate(u.mustChangePassword ? "/change-password" : next || homeFor(u), { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "turnstile_required") setNeedTurnstile(true);
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const unverified = error instanceof ApiError && error.code === "email_unverified";
  return (
    <AuthCard title="Log in">
      <form onSubmit={submit} noValidate>
        <FormError error={error} />
        {unverified ? <ResendVerification email={email} /> : null}
        <SelectField label="Account type" value={role} options={loginRoles} onChange={(v) => { setRole(v); setError(null); }} />
        <TextField label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" required autoFocus />
        <TextField label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember me for 30 days
        </label>
        {needTurnstile ? <Turnstile siteKey={config?.turnstileSiteKey} onToken={onToken} /> : null}
        <Button type="submit" variant="primary" busy={busy} style={{ width: "100%", marginTop: 8 }}>
          Log in
        </Button>
      </form>
      <hr className="sep" />
      <div className="stack auth-links">
        <Link className="btn" to="/forgot-password">Forgot password?</Link>
        {config?.selfRegistrationEnabled ? <Link className="btn" to="/register">Create a student account</Link> : null}
      </div>
    </AuthCard>
  );
}

function ResendVerification({ email }: { email: string }): JSX.Element {
  const [sent, setSent] = useState("");
  return (
    <div className="alert info">
      {sent || "Your email address is not verified yet."}{" "}
      {!sent ? (
        <Button size="sm" onClick={() => post<{ message: string }>("/auth/resend-verification", { email }).then((r) => setSent(r.message)).catch((e: unknown) => setSent(String((e as Error).message)))}>
          Resend verification email
        </Button>
      ) : null}
    </div>
  );
}

export function RegisterPage(): JSX.Element {
  const { config } = useAuth();
  const [form, setForm] = useState({ fullName: "", email: "", password: "", rollNumber: "" });
  const [confirm, setConfirm] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState("");
  const onToken = useCallback((t: string) => setToken(t), []);
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  if (config && !config.selfRegistrationEnabled) {
    return (
      <AuthCard title="Registration is closed">
        <p>Self-registration is switched off. Ask your institution for an account.</p>
        <Link to="/login">Back to log in</Link>
      </AuthCard>
    );
  }
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (form.password !== confirm) {
      setError(new ApiError(422, "validation_failed", "Passwords do not match"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ message: string }>("/auth/register", { ...form, turnstileToken: token });
      setDone(r.message);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <AuthCard title="Check your email">
        <div className="alert success">{done}</div>
        <Link to="/login">Back to log in</Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Create a student account">
      <form onSubmit={submit} noValidate>
        {error && !Object.keys(fe).length ? <FormError error={error} /> : null}
        <TextField label="Full name" value={form.fullName} onChange={(v) => setForm({ ...form, fullName: v })} error={fe.fullName} required autoComplete="name" />
        <TextField label="Email" type="email" value={form.email} onChange={(v) => setForm({ ...form, email: v })} error={fe.email} required autoComplete="email" />
        <TextField label="Roll number (optional)" value={form.rollNumber} onChange={(v) => setForm({ ...form, rollNumber: v })} />
        <TextField label="Password" type="password" value={form.password} onChange={(v) => setForm({ ...form, password: v })} error={fe.password}
          hint={`${config?.passwordMin ?? 6} to ${config?.passwordMax ?? 14} characters`} autoComplete="new-password" required />
        <TextField label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" required />
        <Turnstile siteKey={config?.turnstileSiteKey} onToken={onToken} />
        <Button type="submit" variant="primary" busy={busy} style={{ width: "100%" }}>
          Create account
        </Button>
      </form>
      <hr className="sep" />
      <Link to="/login">I already have an account</Link>
    </AuthCard>
  );
}

function TokenPage({ title, endpoint, button, needsPassword }: { title: string; endpoint: string; button: string; needsPassword: boolean }): JSX.Element {
  const token = useQueryParam("token");
  const { config } = useAuth();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState("");
  const run = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ message: string }>(endpoint, { token, password });
      setDone(r.message);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }, [endpoint, token, password]);
  useEffect(() => {
    if (!needsPassword && token) void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!token) {
    return (
      <AuthCard title={title}>
        <div className="alert error">This link is incomplete. Open the link from your email again.</div>
      </AuthCard>
    );
  }
  if (done) {
    return (
      <AuthCard title={title}>
        <div className="alert success">{done}</div>
        <Link className="btn primary" to="/login">
          Log in
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={title}>
      <FormError error={error} />
      {needsPassword ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (password !== confirm) setError(new ApiError(422, "validation_failed", "Passwords do not match"));
            else void run();
          }}
        >
          <TextField label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password"
            hint={`${config?.passwordMin ?? 6} to ${config?.passwordMax ?? 14} characters`} required autoFocus />
          <TextField label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" required />
          <Button type="submit" variant="primary" busy={busy} style={{ width: "100%" }}>
            {button}
          </Button>
        </form>
      ) : busy ? (
        <p>Verifying...</p>
      ) : null}
    </AuthCard>
  );
}

export function VerifyEmailPage(): JSX.Element {
  return <TokenPage title="Verify email" endpoint="/auth/verify-email" button="Verify" needsPassword={false} />;
}

export function ResetPasswordPage(): JSX.Element {
  return <TokenPage title="Set a new password" endpoint="/auth/reset-password" button="Save password" needsPassword />;
}

export function AcceptInvitePage(): JSX.Element {
  return <TokenPage title="Accept invitation" endpoint="/auth/accept-invite" button="Set password and activate" needsPassword />;
}

export function ForgotPasswordPage(): JSX.Element {
  const { config } = useAuth();
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState("");
  const onToken = useCallback((t: string) => setToken(t), []);
  return (
    <AuthCard title="Forgot password">
      {done ? (
        <div className="alert success">{done}</div>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              setDone((await post<{ message: string }>("/auth/forgot-password", { email, turnstileToken: token })).message);
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="muted">Enter your email. If an account exists, we will send a link to set a new password.</p>
          <FormError error={error} />
          <TextField label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" required autoFocus />
          <Turnstile siteKey={config?.turnstileSiteKey} onToken={onToken} />
          <Button type="submit" variant="primary" busy={busy} style={{ width: "100%" }}>
            Send reset link
          </Button>
        </form>
      )}
      <hr className="sep" />
      <Link to="/login">Back to log in</Link>
    </AuthCard>
  );
}

function PasswordForm({ onDone }: { onDone: (u: User) => void }): JSX.Element {
  const { config } = useAuth();
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (pw !== confirm) {
          setError(new ApiError(422, "validation_failed", "Passwords do not match"));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          onDone(await post<User>("/auth/change-password", { currentPassword: cur, newPassword: pw }));
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && !Object.keys(fe).length ? <FormError error={error} /> : null}
      <TextField label="Current password" type="password" value={cur} onChange={setCur} error={fe.currentPassword} autoComplete="current-password" required />
      <TextField label="New password" type="password" value={pw} onChange={setPw} error={fe.newPassword} autoComplete="new-password"
        hint={`${config?.passwordMin ?? 6} to ${config?.passwordMax ?? 14} characters, not a common password`} required />
      <TextField label="Confirm new password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" required />
      <Button type="submit" variant="primary" busy={busy}>
        Change password
      </Button>
    </form>
  );
}

export function ChangePasswordPage(): JSX.Element {
  const { setUser, user, logout } = useAuth();
  return (
    <AuthCard title="Change your password">
      {user?.mustChangePassword ? <div className="alert info">For security, please set a new password before you continue.</div> : null}
      <PasswordForm
        onDone={(u) => {
          setUser(u);
          navigate(homeFor(u), { replace: true });
        }}
      />
      <hr className="sep" />
      <Button variant="ghost" onClick={() => void logout()}>
        Log out
      </Button>
    </AuthCard>
  );
}

export function AccountPage(): JSX.Element {
  const { user, setUser, logout } = useAuth();
  const { toast } = useUi();
  return (
    <>
      <PageHead title="My account" />
      <div className="grid cols-2">
        <section className="card">
          <h2>Profile</h2>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{user?.fullName}</dd>
            <dt>Email</dt>
            <dd>{user?.email}</dd>
            <dt>Role</dt>
            <dd>{user ? roleLabel[user.role] : null}</dd>
            {user?.rollNumber ? (
              <>
                <dt>Roll number</dt>
                <dd>{user.rollNumber}</dd>
              </>
            ) : null}
          </dl>
          <hr className="sep" />
          <Button variant="danger" onClick={() => void logout(true)}>
            Log out on all devices
          </Button>
        </section>
        <section className="card">
          <h2>Change password</h2>
          <PasswordForm
            onDone={(u) => {
              setUser(u);
              toast("Password changed. Other sessions were signed out.");
            }}
          />
        </section>
      </div>
    </>
  );
}
