import { useState } from "react";
import { Button, Check, ErrorState, FormError, HelpTip, Loading, Dialog, SelectField, TextField, useUi } from "../../components/ui";
import { post, put } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { setQuery, useQueryParam } from "../../lib/router";
import { FilterChecks } from "../questions/filters";

type Resource = "papers" | "rooms" | "templates";
type Permission = "view" | "edit" | "grade";
interface Option { id: string; name: string }
interface Group extends Option { members: string[] }
interface Directory { teachers: Option[]; groups: Group[] }
interface Grant { targetType: "teacher" | "group"; targetId: string; permission: Permission }

const permissions = [
  { value: "view" as const, label: "View" },
  { value: "edit" as const, label: "View and edit" },
  { value: "grade" as const, label: "View and grade" },
];

export function ShareAfterSave({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }): JSX.Element {
  return <div className="row help-row">
    <Check label="Set up sharing after saving" checked={checked} onChange={onChange} />
    <HelpTip topic="Sharing after saving">Opens Share access after saving. No one gains access unless you choose a teacher or group and save their permissions.</HelpTip>
  </div>;
}

export function ShareButton({ resource, id, readOnly = false }: { resource: Resource; id: string; readOnly?: boolean }): JSX.Element {
  const requested = useQueryParam("share") === "1";
  const [open, setOpen] = useState(requested);
  return <>
    <Button icon="users" onClick={() => setOpen(true)}>Share access</Button>
    {open ? <ShareDialog resource={resource} id={id} readOnly={readOnly} onClose={() => {
      if (requested) setQuery({ share: undefined });
      setOpen(false);
    }} /> : null}
  </>;
}

function ShareDialog({ resource, id, readOnly, onClose }: { resource: Resource; id: string; readOnly: boolean; onClose: () => void }): JSX.Element {
  const directory = useApi<Directory>("/staff-directory");
  const path = `/staff-shares/${resource}/${id}`;
  const shares = useApi<Grant[]>(path);
  const [draft, setDraft] = useState<Grant[] | null>(null);
  const [target, setTarget] = useState("");
  const [permission, setPermission] = useState<Permission>("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { toast } = useUi();
  const grants = draft ?? shares.data ?? [];
  const options = [
    ...(directory.data?.teachers ?? []).map(({ id, name }) => ({ value: `teacher:${id}`, label: `${name} (teacher)` })),
    ...(directory.data?.groups ?? []).map(({ id, name }) => ({ value: `group:${id}`, label: `${name} (group)` })),
  ];
  const available = permissions.filter(({ value }) => (value !== "edit" || !readOnly) && (value !== "grade" || resource === "rooms"));
  const add = (): void => {
    const [type, targetId] = target.split(":");
    if (type !== "teacher" && type !== "group") return;
    if (!grants.some((g) => g.targetType === type && g.targetId === targetId && g.permission === permission)) {
      setDraft([...grants, { targetType: type, targetId, permission }]);
    }
    setTarget("");
  };
  return <Dialog title="Share access" onClose={onClose} footer={<>
    <Button onClick={onClose}>Cancel</Button>
    <Button variant="primary" busy={busy} disabled={!draft} onClick={async () => {
      setBusy(true);
      setError(null);
      try {
        await put(path, { grants });
        toast("Shared access saved");
        onClose();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    }}>Save access</Button>
  </>}>
    {directory.loading || shares.loading ? <Loading /> : null}
    {directory.error || shares.error ? <ErrorState error={directory.error || shares.error} onRetry={() => { directory.reload(); shares.reload(); }} /> : null}
    <FormError error={error} />
    {directory.data && shares.data ? <>
      <p className="muted small">Add a teacher or group and choose what they can do. Only the owner and administrators can change access.</p>
      <SelectField label="Teacher or group" options={[{ value: "", label: "Choose a teacher or group" }, ...options]} value={target} onChange={setTarget} />
      <SelectField label="Permission" options={available} value={permission} onChange={setPermission} />
      <Button icon="plus" onClick={add} disabled={!target}>Add access</Button>
      {grants.length ? <ul>
        {grants.map((grant, i) => <li key={`${grant.targetType}-${grant.targetId}-${grant.permission}`} className="row between">
          <span>{options.find((o) => o.value === `${grant.targetType}:${grant.targetId}`)?.label ?? "Unavailable teacher or group"}: {permissions.find((p) => p.value === grant.permission)?.label}</span>
          <Button size="sm" onClick={() => setDraft(grants.filter((_, n) => n !== i))}>Remove</Button>
        </li>)}
      </ul> : <p className="muted small">No explicit access grants.</p>}
    </> : null}
  </Dialog>;
}

export function TeacherGroups({ onClose }: { onClose: () => void }): JSX.Element {
  const directory = useApi<Directory>("/staff-directory");
  const [group, setGroup] = useState<Group>({ id: "", name: "", members: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { toast } = useUi();
  return <Dialog title="Teacher groups" onClose={onClose} footer={<>
    <Button onClick={onClose}>Close</Button>
    <Button variant="primary" busy={busy} disabled={!directory.data || !group.name.trim()} onClick={async () => {
      setBusy(true);
      setError(null);
      try {
        if (group.id) await put(`/teacher-groups/${group.id}`, group);
        else await post("/teacher-groups", group);
        toast("Teacher group saved");
        onClose();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    }}>Save group</Button>
  </>}>
    <FormError error={error} />
    {directory.loading ? <Loading /> : null}
    {directory.error ? <ErrorState error={directory.error} onRetry={directory.reload} /> : null}
    {directory.data ? <>
      <SelectField label="Group" value={group.id} onChange={(id) => {
        setGroup(directory.data?.groups.find((g) => g.id === id) ?? { id: "", name: "", members: [] });
        setError(null);
      }} options={[{ value: "", label: "New group" }, ...directory.data.groups.map((g) => ({ value: g.id, label: g.name }))]} />
      <TextField label="Group name" value={group.name} onChange={(name) => setGroup({ ...group, name })} required />
      <FilterChecks label="Members" emptyLabel="None" selected={group.members} onChange={(members) => setGroup({ ...group, members })}
        options={directory.data.teachers.map((teacher) => ({ id: teacher.id, label: teacher.name }))} />
    </> : null}
  </Dialog>;
}
