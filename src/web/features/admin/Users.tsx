import { useRef, useState } from "react";
import { Icon } from "../../components/icons";
import { Button, Check, Dialog, Empty, ErrorState, Field, FormError, Loading, PageHead, Pagination, SelectField, StatusBadge, TextField, useUi } from "../../components/ui";
import { ApiError, del, errorMessage, patch, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDateTime, roleLabel } from "../../lib/format";
import { useCursorPage, useDebounced } from "../../lib/hooks";
import type { Role, User } from "../../lib/types";
import { parseCsv } from "../../lib/xlsx";
import { TeacherGroups } from "./Sharing";

export function Users(): JSX.Element {
  const [managingGroups, setManagingGroups] = useState(false);
  const { can, user: me } = useAuth();
  const isAdmin = can("users.delete");
  const roles: Role[] = ["admin", "setter", "student"];
  const [f, setF] = useState({ q: "", role: "", status: "", deleted: false });
  const df = useDebounced(f, 300);
  const { data: page, error, loading, reload: load, controls } = useCursorPage<User>("/users", { ...df, limit: 25 });
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const { toast, confirm } = useUi();
  const act = async (fn: () => Promise<unknown>, msg: string): Promise<void> => {
    try {
      await fn();
      toast(msg);
      load();
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Users" actions={<>
        <Button icon="users" onClick={() => setManagingGroups(true)}>Teacher groups</Button>
        <Button icon="upload" onClick={() => setImporting(true)}>Import CSV</Button>
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>Invite user</Button>
      </>} />
      {managingGroups ? <TeacherGroups onClose={() => setManagingGroups(false)} /> : null}
      <div className="filters cols-4f">
        <Field label="Search" htmlFor="uq"><input id="uq" type="search" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name, email or roll number" /></Field>
        <Field label="Role" htmlFor="ur"><select id="ur" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="">All</option>{roles.map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}</select></Field>
        <Field label="Status" htmlFor="us"><select id="us" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All</option>{["active", "pending", "unverified", "locked", "disabled"].map((s) => <option key={s}>{s}</option>)}</select></Field>
        {isAdmin ? <div className="field"><span className="label">&nbsp;</span><Check label="Deleted users" checked={f.deleted} onChange={(v) => setF({ ...f, deleted: v })} /></div> : <div />}
      </div>
      <Pagination {...controls} />
      {error ? <ErrorState error={error} onRetry={load} /> : null}
      {loading ? <Loading /> : null}
      {page?.items.length === 0 ? <div className="card"><Empty icon="users" title="No users found" /></div> : null}
      {page?.items.length ? (
        <div className="table-wrap">
          <table className="rtable">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last login</th><th className="actions">Actions</th></tr></thead>
            <tbody>
              {page.items.map((u) => (
                <tr key={u.id}>
                  <td data-label="Name">{u.fullName}{u.rollNumber ? <div className="small muted">{u.rollNumber}</div> : null}</td>
                  <td data-label="Email">{u.email}</td>
                  <td data-label="Role">{roleLabel[u.role]}</td>
                  <td data-label="Status"><StatusBadge status={u.deletedAt ? "deleted" : u.status} />{u.mustChangePassword ? <div className="small muted">must change password</div> : null}</td>
                  <td data-label="Last login">{fmtDateTime(u.lastLoginAt)}</td>
                  <td className="actions" data-label="">
                    {u.deletedAt ? (
                      <Button size="sm" icon="restore" onClick={() => void act(() => post(`/users/${u.id}/restore`), "User restored (disabled; enable when ready)")}>Restore</Button>
                    ) : (
                      <>
                        <Button size="sm" iconOnly icon="edit" aria-label={`Edit ${u.fullName}`} title={`Edit ${u.fullName}`} onClick={() => setEditing(u)} />
                        <Button size="sm" onClick={() => void act(() => post(`/users/${u.id}/send-reset`), "Email sent")}>{u.status === "pending" ? "Resend invite" : "Send reset link"}</Button>
                        <Button size="sm" onClick={async () => {
                          try {
                            const r = await post<{ tempPassword: string }>(`/users/${u.id}/temp-password`, {});
                            await confirm({ title: "Temporary password", message: <>Give this password to {u.fullName} in person. It must be changed at the next login:<div className="big-code" style={{ fontSize: "1.3rem", marginTop: 8 }}>{r.tempPassword}</div></>, confirmLabel: "Done" });
                            load();
                          } catch (e) {
                            toast(errorMessage(e), { tone: "error" });
                          }
                        }}>Temp password</Button>
                        {isAdmin && u.id !== me?.id ? (
                          <Button size="sm" variant="danger" iconOnly icon="trash" aria-label="Delete user" onClick={async () => {
                            if (await confirm({ title: `Delete ${u.fullName}?`, message: "The account is disabled and hidden. History and audit records stay valid. Admins can restore it.", confirmLabel: "Delete", danger: true }))
                              void act(() => del(`/users/${u.id}`), "User deleted");
                          }} />
                        ) : null}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {creating ? <CreateUserDialog roles={roles} onClose={() => setCreating(false)} onDone={() => { setCreating(false); load(); }} /> : null}
      {importing ? <ImportUsersDialog roles={roles} onClose={() => setImporting(false)} onDone={() => { setImporting(false); load(); }} /> : null}
      {editing ? <EditUserDialog user={editing} roles={roles} isSelf={editing.id === me?.id} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} /> : null}
    </>
  );
}

function CreateUserDialog({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }): JSX.Element {
  const [u, setU] = useState({ email: "", fullName: "", role: "student" as Role, rollNumber: "", tempPassword: "" });
  const [useTemp, setUseTemp] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  return (
    <Dialog title="Invite user" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} disabled={useTemp && !u.tempPassword.trim()} onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          await post("/users", { ...u, useTemporaryPassword: useTemp, tempPassword: useTemp ? u.tempPassword : "" });
          toast(useTemp ? "Account is active. Share the temporary password separately." : "Invitation email queued");
          onDone();
        } catch (e) {
          setError(e);
        } finally {
          setBusy(false);
        }
      }}>{useTemp ? "Create active account" : "Send invitation"}</Button>
    </>}>
      {error && !Object.keys(fe).length ? <FormError error={error} /> : null}
      <TextField label="Full name" value={u.fullName} onChange={(v) => setU({ ...u, fullName: v })} error={fe.fullName} />
      <TextField label="Email" type="email" value={u.email} onChange={(v) => setU({ ...u, email: v })} error={fe.email} />
      <SelectField label="Role" value={u.role} onChange={(v) => setU({ ...u, role: v })} options={roles.map((r) => ({ value: r, label: roleLabel[r] }))} error={fe.role} />
      {u.role === "student" ? <TextField label="Roll number (optional)" value={u.rollNumber} onChange={(v) => setU({ ...u, rollNumber: v })} /> : null}
      <Check label="Set a temporary password instead of emailing an invitation" checked={useTemp} onChange={setUseTemp} />
      {useTemp ? <TextField label="Temporary password" type="password" autoComplete="new-password" value={u.tempPassword} onChange={(v) => setU({ ...u, tempPassword: v })} error={fe.tempPassword} hint="Share it separately. The user must change it at first sign-in." required /> : <p className="small muted">An invitation link (valid 72 hours) is emailed. No password is sent by email.</p>}
    </Dialog>
  );
}

function EditUserDialog({ user, roles, isSelf, onClose, onDone }: { user: User; roles: Role[]; isSelf: boolean; onClose: () => void; onDone: () => void }): JSX.Element {
  const [u, setU] = useState({ fullName: user.fullName, role: user.role, rollNumber: user.rollNumber ?? "" });
  const [status, setStatus] = useState(user.status);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const statusOptions = [{ value: "active", label: "Active" }, { value: "disabled", label: "Disabled" }];
  if (!statusOptions.some((option) => option.value === user.status)) {
    statusOptions.unshift({ value: user.status, label: `${user.status} (current)` });
  }
  return (
    <Dialog title={`Edit ${user.fullName}`} onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={busy} onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          await patch(`/users/${user.id}`, { ...u, status: !isSelf && status !== user.status ? status : undefined });
          onDone();
        } catch (e) {
          setError(e);
        } finally {
          setBusy(false);
        }
      }}>Save</Button>
    </>}>
      <FormError error={error} />
      <TextField label="Full name" value={u.fullName} onChange={(v) => setU({ ...u, fullName: v })} />
      <SelectField label="Role" value={u.role} onChange={(v) => setU({ ...u, role: v })} options={roles.map((r) => ({ value: r, label: roleLabel[r] }))} disabled={isSelf} />
      <SelectField label="Status" value={status} onChange={setStatus} options={statusOptions} disabled={isSelf}
        hint={isSelf ? "You cannot disable your own account." : "Disabling an account signs the user out."} />
      <TextField label="Roll number" value={u.rollNumber} onChange={(v) => setU({ ...u, rollNumber: v })} />
    </Dialog>
  );
}

function ImportUsersDialog({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }): JSX.Element {
  const [rows, setRows] = useState<Array<{ email: string; fullName: string; role: string; rollNumber: string }>>([]);
  const [result, setResult] = useState<{ created: number; errors: Array<{ row: number; email: string; message: string }> } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog title="Import users from CSV" wide onClose={onClose} footer={<>
      <Button onClick={result ? onDone : onClose}>{result ? "Done" : "Cancel"}</Button>
      {!result ? <Button variant="primary" busy={busy} disabled={!rows.length} onClick={async () => {
        setBusy(true);
        try {
          setResult(await post("/users/import", { rows }));
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}>Create {rows.length} user(s)</Button> : null}
    </>}>
      <p>CSV columns: <span className="mono">email, fullName, role, rollNumber</span>. Allowed roles: {roles.join(", ")}. Each user receives an invitation email.</p>
      {error ? <div className="alert error">{error}</div> : null}
      <input ref={input} type="file" accept=".csv" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const data = parseCsv(await f.text());
        const head = (data[0] ?? []).map((h) => h.trim().toLowerCase());
        const col = (n: string): number => head.indexOf(n.toLowerCase());
        setRows(data.slice(1).filter((r) => r.some((c) => c.trim())).map((r) => ({
          email: r[col("email")] ?? "", fullName: r[col("fullname")] ?? r[col("full name")] ?? r[col("name")] ?? "", role: (r[col("role")] ?? "student").trim().toLowerCase() || "student", rollNumber: r[col("rollnumber")] ?? r[col("roll number")] ?? "",
        })));
      }} />
      {rows.length && !result ? <p className="small muted" style={{ marginTop: 8 }}>{rows.length} row(s) ready. First: {rows[0].fullName} &lt;{rows[0].email}&gt; ({rows[0].role})</p> : null}
      {result ? (
        <div style={{ marginTop: 12 }}>
          <div className="alert success">{result.created} user(s) created.</div>
          {result.errors.length ? <div className="alert error"><strong>{result.errors.length} row(s) skipped:</strong><ul>{result.errors.map((e) => <li key={e.row}>Row {e.row} ({e.email}): {e.message}</li>)}</ul></div> : null}
        </div>
      ) : null}
      <p className="small" style={{ marginTop: 12 }}><Icon name="download" size={14} /> Example: <span className="mono">email,fullName,role,rollNumber</span> / <span className="mono">asha@example.org,Asha Rao,student,12</span></p>
    </Dialog>
  );
}
