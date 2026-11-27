import { useEffect, useState } from "react";
import { Badge, Button, Check, ErrorState, Loading, PageHead, TextField, useUi } from "../../components/ui";
import { errorMessage, get, patch } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import type { Settings } from "../../lib/types";

export function SettingsPage(): JSX.Element {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  useEffect(() => {
    get<Settings>("/settings").then(setS).catch(setError);
  }, []);
  if (error) return <ErrorState error={error} />;
  if (!s) return <Loading />;
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      setS(await patch<Settings>("/settings", { difficultyTable: s.difficultyTable, selfRegistrationEnabled: s.selfRegistrationEnabled, draftRetentionDays: s.draftRetentionDays,
        purgeEnabled: s.purgeEnabled, purgeAfterDays: s.purgeAfterDays, readOnly: s.readOnly }));
      toast("Settings saved");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHead title="System settings" />
      <section className="card">
        <h2>Environment (read only)</h2>
        <dl className="kv">
          <dt>Environment</dt><dd>{s.appEnv}</dd>
          <dt>Password hashing</dt><dd>{s.passwordHashingEnabled ? <Badge tone="green">on ({s.passwordScheme})</Badge> : <Badge tone="red">off - passwords stored as readable text</Badge>}</dd>
          <dt>Email delivery</dt><dd>{s.mailMode === "smtp" ? "SMTP (real emails)" : <Badge tone="amber">mock (emails are not delivered)</Badge>}</dd>
          <dt>Database writes today</dt><dd>{s.writesToday.toLocaleString()} of {s.writeLimit.toLocaleString()} (free plan) {s.writeWarning ? <Badge tone="red">above 70%</Badge> : null}</dd>
        </dl>
        <p className="small muted" style={{ marginTop: 8 }}>Hashing and email mode are environment settings (PASSWORD_HASHING_ENABLED, MAIL_MODE). Change them in the Worker configuration and redeploy; see architecture/setup-and-deployment.</p>
      </section>
      <section className="card">
        <h2>Difficulty distribution</h2>
        <p className="small muted">Percentage of questions taken from each difficulty for each paper level. Each row must add up to 100.</p>
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>Paper level</th>{[1, 2, 3, 4, 5].map((d) => <th key={d}>Diff. {d}</th>)}<th>Total</th></tr></thead>
            <tbody>
              {[1, 2, 3, 4, 5].map((lvl) => {
                const row = s.difficultyTable[String(lvl)] ?? [0, 0, 0, 0, 0];
                const total = row.reduce((a, b) => a + b, 0);
                return (
                  <tr key={lvl}>
                    <td data-label="Level"><strong>{lvl}</strong></td>
                    {row.map((v, i) => (
                      <td key={i} data-label={`Diff. ${i + 1}`}>
                        <input type="number" min={0} max={100} value={v} style={{ width: 72, minHeight: 36 }} aria-label={`Level ${lvl} difficulty ${i + 1}`}
                          onChange={(e) => setS({ ...s, difficultyTable: { ...s.difficultyTable, [String(lvl)]: row.map((x, k) => (k === i ? Number(e.target.value) || 0 : x)) } })} />
                      </td>
                    ))}
                    <td data-label="Total" style={{ color: total === 100 ? "var(--success)" : "var(--danger)", fontWeight: 700 }}>{total}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2>Accounts and data</h2>
        <Check label="Allow student self-registration" checked={s.selfRegistrationEnabled} onChange={(v) => setS({ ...s, selfRegistrationEnabled: v })} />
        <div className="grid cols-2">
          <TextField label="Delete unkept draft papers after (days)" type="number" min={1} value={String(s.draftRetentionDays)} onChange={(v) => setS({ ...s, draftRetentionDays: Number(v) || 14 })} />
          <TextField label="Purge soft-deleted questions after (days)" type="number" min={30} value={String(s.purgeAfterDays)} onChange={(v) => setS({ ...s, purgeAfterDays: Number(v) || 180 })} />
        </div>
        <Check label="Enable daily purge of old, unreferenced deleted questions (permanent)" checked={s.purgeEnabled} onChange={(v) => setS({ ...s, purgeEnabled: v })} />
        <Check label="Read-only mode (for maintenance or data migration)" checked={s.readOnly} onChange={(v) => setS({ ...s, readOnly: v })} />
      </section>
      <div className="row end"><Button variant="primary" busy={busy} onClick={() => void save()}>Save settings</Button></div>
    </>
  );
}

interface SenderView { id: string; email: string; displayName: string; enabled: boolean; dailyLimit: number; sentToday: number; lastUsedAt: string | null; consecutiveFailures: number; cooldownUntil: string | null; lastError: string | null; hasCredential: boolean }

export function MailSenders(): JSX.Element {
  const d = useApi<{ senders: SenderView[]; outbox: { queued: number; sent: number; failed: number }; mailMode: string }>("/mail-senders");
  const { toast } = useUi();
  if (d.loading && !d.data) return <Loading />;
  if (d.error || !d.data) return <ErrorState error={d.error} onRetry={d.reload} />;
  const upd = async (id: string, body: object): Promise<void> => {
    try {
      d.setData(await patch(`/mail-senders/${id}`, body));
      toast("Sender updated");
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Email senders" />
      {d.data.mailMode !== "smtp" ? <div className="alert warn">MAIL_MODE is "{d.data.mailMode}": emails are written to the log only. Configure MAIL_SENDERS with Google Workspace app passwords and set MAIL_MODE=smtp.</div> : null}
      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="n">{d.data.outbox.queued}</div><div className="l">Queued (retried every 30 min)</div></div>
        <div className="stat"><div className="n">{d.data.outbox.sent}</div><div className="l">Sent</div></div>
        <div className="stat"><div className="n">{d.data.outbox.failed}</div><div className="l">Failed after 5 tries</div></div>
      </div>
      <p className="small muted">Each email goes through the enabled sender used least recently, skipping senders at their daily limit or in a 15-minute cooldown. Credentials live only in the MAIL_SENDERS secret; add a sender by updating the secret and redeploying.</p>
      <div className="table-wrap">
        <table className="rtable">
          <thead><tr><th>Sender</th><th>Status</th><th>Today</th><th>Daily limit</th><th>Last used</th><th>Last error</th><th className="actions" /></tr></thead>
          <tbody>
            {d.data.senders.map((s) => (
              <tr key={s.id}>
                <td data-label="Sender">{s.email}<div className="small muted">{s.displayName}</div></td>
                <td data-label="Status">{s.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="red">disabled</Badge>} {s.cooldownUntil && new Date(s.cooldownUntil) > new Date() ? <Badge tone="amber">cooldown</Badge> : null} {!s.hasCredential ? <Badge tone="red">no credential</Badge> : null}</td>
                <td data-label="Today">{s.sentToday}</td>
                <td data-label="Daily limit"><input type="number" defaultValue={s.dailyLimit} min={1} max={2000} style={{ width: 90, minHeight: 36 }} aria-label="Daily limit" onBlur={(e) => Number(e.target.value) !== s.dailyLimit && void upd(s.id, { dailyLimit: Number(e.target.value) })} /></td>
                <td data-label="Last used">{fmtDateTime(s.lastUsedAt)}</td>
                <td data-label="Last error" className="small">{s.lastError ?? "-"}</td>
                <td className="actions" data-label="">
                  <Button size="sm" onClick={() => void upd(s.id, { enabled: !s.enabled })}>{s.enabled ? "Disable" : "Enable"}</Button>
                  {s.cooldownUntil || s.lastError ? <Button size="sm" onClick={() => void upd(s.id, { clearCooldown: true })}>Clear error</Button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
