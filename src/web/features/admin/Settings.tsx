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

interface SenderView { id: string; email: string; displayName: string; enabled: boolean; lastUsedAt: string | null; cooldownUntil: string | null; lastError: string | null; hasCredential: boolean }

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
      {d.data.mailMode !== "smtp" ? <div className="alert warn">MAIL_MODE is "{d.data.mailMode}": emails are written to the log only. Configure the MAIL_SENDERS secret (Gmail App Password or another SMTP provider on port 465) and set MAIL_MODE=smtp.</div> : null}
      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="n">{d.data.outbox.queued}</div><div className="l">Queued (retried every 30 min)</div></div>
        <div className="stat"><div className="n">{d.data.outbox.sent}</div><div className="l">Sent</div></div>
        <div className="stat"><div className="n">{d.data.outbox.failed}</div><div className="l">Failed after 5 tries</div></div>
      </div>
      <p className="small muted">This page shows configured sender addresses and delivery status. To add or change an address, update the MAIL_SENDERS secret and redeploy.</p>
      <div className="table-wrap">
        <table className="rtable">
          <thead><tr><th>Sender</th><th>Status</th><th>Last used</th><th>Last error</th><th className="actions">Actions</th></tr></thead>
          <tbody>
            {d.data.senders.map((s) => (
              <tr key={s.id}>
                <td data-label="Sender">{s.email}<div className="small muted">{s.displayName}</div></td>
                <td data-label="Status">{s.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="red">disabled</Badge>} {s.cooldownUntil && new Date(s.cooldownUntil) > new Date() ? <Badge tone="amber">cooldown</Badge> : null} {!s.hasCredential ? <Badge tone="red">no credential</Badge> : null}</td>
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
