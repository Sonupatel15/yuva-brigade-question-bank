import { useEffect, useState } from "react";
import { Icon } from "../../components/icons";
import { Button, Check, Empty, ErrorState, Loading, PageHead, SelectField, TextField, useUi } from "../../components/ui";
import { errorMessage, get, patch, post, put } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import type { RenderModel, Template, TemplateSettings } from "../../lib/types";
import { PaperPreview } from "../exports/PaperPreview";
import { ShareButton } from "./Sharing";

const presets: Array<{ name: string; settings: Partial<TemplateSettings> }> = [
  { name: "Standard Examination", settings: { answerLines: 0, pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No"] } },
  { name: "Minimal Question Paper", settings: { address: "", headerLines: [], answerLines: 0, fontSize: 10, candidateFields: [], optionLayout: "grid" } },
  { name: "Formal Academic", settings: { answerLines: 3, fontSize: 12, pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No", "Class"] } },
  { name: "Worksheet", settings: { answerLines: 5, showMarks: false, optionLayout: "vertical", candidateFields: ["Name", "Class", "Date"] } },
  { name: "Descriptive Examination", settings: { answerLines: 10, pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No"] } },
];

const sampleModel = (t: Template, ts: number): RenderModel => ({
  kind: "question_paper", setCode: "A", publicId: "QP-PREVIEW",
  template: { ...t.settings, logos: [...(t.hasLogo.left ? [{ url: `/api/v1/templates/${t.id}/logo/left?v=${ts}`, position: t.settings.logoLeftPosition }] : []), ...(t.hasLogo.right ? [{ url: `/api/v1/templates/${t.id}/logo/right?v=${ts}`, position: t.settings.logoRightPosition }] : [])] },
  paper: { title: "Sample paper", exam: "Mid-term examination", class: "Class 10", subject: "History", date: "2026-12-10", durationMinutes: 60, totalMarks: 12, instructions: "" },
  sections: [
    { key: "mcq", title: "Section A - Multiple Choice", instructions: t.settings.sectionAInstructions, totalMarks: 2, items: [
      { number: 1, text: "Where was Shivaji Maharaj crowned Chhatrapati in 1674?", marks: 1, options: [{ label: "A", text: "Pratapgad" }, { label: "B", text: "Raigad" }, { label: "C", text: "Sinhagad" }, { label: "D", text: "Purandar" }] },
      { number: 2, text: "Which two leaders were members of the Lal-Bal-Pal trio?", marks: 1, multi: true, options: [{ label: "A", text: "Lala Lajpat Rai" }, { label: "B", text: "Gopal Krishna Gokhale" }, { label: "C", text: "Bipin Chandra Pal" }, { label: "D", text: "Dadabhai Naoroji" }] },
    ] },
    { key: "descriptive", title: "Section B - Descriptive Questions", instructions: t.settings.sectionBInstructions, totalMarks: 10, items: [{ number: 3, text: "Write a note on the Cellular Jail in Port Blair.", marks: 10, answerLines: t.settings.answerLines }] },
  ],
});

/** Branding templates (spec 4.4). */
export function Templates(): JSX.Element {
  const { can } = useAuth();
  const isAdmin = can("templates.manage");
  const canCreate = can("papers.create");
  const [list, setList] = useState<Template[] | null>(null);
  const [sel, setSel] = useState<Template | null>(null);
  const canEdit = sel ? sel.canEdit ?? isAdmin : false;
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [presetName, setPresetName] = useState("");
  const [ts, setTs] = useState(Date.now());
  const { toast } = useUi();
  const load = (keep?: string): void => {
    get<Template[]>("/templates").then((l) => {
      setList(l);
      setSel(l.find((t) => t.id === keep) ?? l[0] ?? null);
    }).catch(setError);
  };
  useEffect(() => load(), []);
  if (error) return <ErrorState error={error} />;
  if (!list) return <Loading />;
  const s = sel?.settings;
  const setS = (p: Partial<TemplateSettings>): void => setSel((cur) => (cur ? { ...cur, settings: { ...cur.settings, ...p } } : cur));
  const save = async (): Promise<void> => {
    if (!sel) return;
    setBusy(true);
    try {
      const t = await patch<Template>(`/templates/${sel.id}`, { name: sel.name, isDefault: sel.isDefault, settings: sel.settings, version: sel.version });
      toast("Template saved");
      load(t.id);
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const upload = async (slot: "left" | "right", file?: File, remove?: boolean): Promise<void> => {
    if (!sel) return;
    try {
      let dataBase64 = "";
      if (file) {
        if (file.size > 1024 * 1024) throw new Error("Logo must be 1 MB or smaller");
        dataBase64 = await new Promise<string>((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result));
          r.onerror = () => rej(new Error("Could not read the file"));
          r.readAsDataURL(file);
        });
      }
      await post(`/templates/${sel.id}/logo`, { slot, dataBase64, remove });
      setTs(Date.now());
      toast(remove ? "Logo removed" : "Logo uploaded");
      load(sel.id);
    } catch (e) {
      toast(errorMessage(e), { tone: "error" });
    }
  };
  return (
    <>
      <PageHead title="Templates and branding" actions={canCreate ?
        <Button icon="plus" variant="primary" onClick={() => setCreating(true)}>New template</Button> : null} />
      {creating ? (
        <form className="card" onSubmit={async (event) => {
          event.preventDefault();
          const name = newName.trim();
          if (!name || busy) return;
          setBusy(true);
          try {
            const preset = presets.find((option) => option.name === presetName);
            const settings = preset ? { ...sel?.settings, ...preset.settings } : sel?.settings;
            const t = await post<Template>("/templates", { name, settings });
            setCreating(false);
            setNewName("");
            setPresetName("");
            load(t.id);
          } catch (e) {
            toast(errorMessage(e), { tone: "error" });
          } finally {
            setBusy(false);
          }
        }}>
          <h2>New template</h2>
          <SelectField label="Starting layout" value={presetName} onChange={(v) => {
            if (!newName || newName === presetName) setNewName(v);
            setPresetName(v);
          }} options={[{ value: "", label: sel ? "Copy selected settings" : "Blank template" }, ...presets.map(({ name }) => ({ value: name, label: name }))]}
            hint={sel ? "Keeps the selected branding text where the layout allows. Upload logos separately." : undefined} />
          <TextField label="Template name" value={newName} onChange={setNewName} required autoFocus />
          <div className="row end">
            <Button disabled={busy} onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!newName.trim()}>Create template</Button>
          </div>
        </form>
      ) : null}
      <section className="card" aria-labelledby="branding-templates">
        <h2 id="branding-templates">Saved paper templates</h2>
        {list.length ? <ul className="grid cols-3 template-library">
          {list.map((t) => <li key={t.id}><Button aria-pressed={sel?.id === t.id} variant={sel?.id === t.id ? "primary" : "default"} onClick={() => setSel(t)}>{t.name}{t.isPersonalDefault ? " (my default)" : t.isDefault ? " (platform default)" : ""}</Button></li>)}
        </ul> : <Empty title="No saved paper templates">{canCreate ? <p>Select New template to create one.</p> : null}</Empty>}
      </section>
      {can("questions.edit") ? <section className="card" aria-labelledby="import-templates">
        <div className="row between">
          <div>
            <h2 id="import-templates">Import templates</h2>
            <p className="muted small">Use the Excel workbook to prepare questions for bulk import.</p>
          </div>
          <a className="btn" href="/templates/question_bank_template.xlsx" download><Icon name="download" size={18} /> Question bank Excel template</a>
        </div>
      </section> : null}
      {sel && !canEdit ? <div className="alert info">This template is read-only. You can use it in a paper{canCreate ? " or create your own template" : ""}.</div> : null}
      {sel && s ? (
        <div className="split">
          <section className="card">
            {sel.canShare ? <ShareButton key={sel.id} resource="templates" id={sel.id} readOnly={sel.adminCreated || list.some((item) => item.id === sel.id && item.isDefault)} /> : null}
            {sel.canEdit !== undefined ? <Button style={{ marginBottom: 12 }} busy={busy} onClick={async () => {
              setBusy(true);
              try {
                await put("/templates/personal-default", { templateId: sel.isPersonalDefault ? "" : sel.id });
                load(sel.id);
              } catch (e) {
                toast(errorMessage(e), { tone: "error" });
              } finally {
                setBusy(false);
              }
            }}>{sel.isPersonalDefault ? "Use platform default instead" : "Set as my default"}</Button> : null}
            <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
              <TextField label="Template name" value={sel.name} onChange={(v) => setSel({ ...sel, name: v })} />
              {isAdmin ? <Check label="Platform default" checked={sel.isDefault} disabled={list.some((item) => item.id === sel.id && item.isDefault)} onChange={(v) => setSel({ ...sel, isDefault: v })} /> : null}
              <TextField label="Institution name" value={s.institution} onChange={(v) => setS({ institution: v })} />
              <TextField label="Address" value={s.address} onChange={(v) => setS({ address: v })} />
              <TextField label="Extra header lines (one per line)" multiline rows={2} value={s.headerLines.join("\n")} onChange={(v) => setS({ headerLines: v.split("\n").filter((x) => x.trim()) })} />
              <div className="grid cols-2">
                {(["left", "right"] as const).map((slot) => (
                  <div key={slot} className="field">
                    <span className="label">Logo {slot === "left" ? "1" : "2"}</span>
                    {sel.hasLogo[slot] ? <img src={`/api/v1/templates/${sel.id}/logo/${slot}?v=${ts}`} alt="" style={{ maxHeight: 56, maxWidth: 140, border: "1px solid var(--border)", borderRadius: 6, padding: 4 }} /> : <span className="small muted">No logo</span>}
                    <input type="file" accept="image/png,image/jpeg" aria-label={`Upload logo ${slot}`} onChange={(e) => void upload(slot, e.target.files?.[0])} />
                    {sel.hasLogo[slot] ? <Button size="sm" onClick={() => void upload(slot, undefined, true)}>Remove</Button> : null}
                    <SelectField label="Position" value={slot === "left" ? s.logoLeftPosition : s.logoRightPosition} onChange={(v) => setS(slot === "left" ? { logoLeftPosition: v } : { logoRightPosition: v })}
                      options={[{ value: "left", label: "Left" }, { value: "centre", label: "Centre" }, { value: "right", label: "Right" }]} />
                  </div>
                ))}
              </div>
              <SelectField label="Logo size" value={String(s.logoScale ?? 100)} onChange={(v) => setS({ logoScale: Number(v) })}
                options={[50, 75, 100, 125].map((n) => ({ value: String(n), label: `${n}%` }))} hint="Applies to both logos without stretching the image." />
              <TextField label="General instructions" multiline rows={4} value={s.instructions} onChange={(v) => setS({ instructions: v })} />
              <TextField label="Section A (MCQ) instructions" multiline rows={2} value={s.sectionAInstructions} onChange={(v) => setS({ sectionAInstructions: v })} />
              <TextField label="Section B (descriptive) instructions" multiline rows={2} value={s.sectionBInstructions} onChange={(v) => setS({ sectionBInstructions: v })} />
              <TextField label="Footer text" value={s.footer} onChange={(v) => setS({ footer: v })} />
              <div className="grid cols-3">
                <SelectField label="Page size" value={s.pageSize} onChange={(v) => setS({ pageSize: v })} options={[{ value: "A4", label: "A4" }, { value: "Letter", label: "Letter" }]} />
                <TextField label="Font size (pt)" type="number" min={9} max={16} value={String(s.fontSize)} onChange={(v) => setS({ fontSize: Number(v) || 11 })} />
                <SelectField label="Option layout" value={s.optionLayout} onChange={(v) => setS({ optionLayout: v })} options={[{ value: "vertical", label: "Vertical list" }, { value: "grid", label: "2 x 2 grid" }]} />
              </div>
              <TextField label="Answer lines for descriptive questions" type="number" min={0} max={30} value={String(s.answerLines)} onChange={(v) => setS({ answerLines: Number(v) || 0 })} />
              <div className="row" style={{ marginBottom: 12 }}>
                {[0, 3, 5, 10].map((n) => <Button key={n} size="sm" aria-pressed={s.answerLines === n} variant={s.answerLines === n ? "primary" : "default"} onClick={() => setS({ answerLines: n })}>{n === 0 ? "No lines" : `${n} lines`}</Button>)}
              </div>
              <TextField label="Candidate fields (comma separated)" value={s.candidateFields.join(", ")} onChange={(v) => setS({ candidateFields: v.split(",").map((x) => x.trim()).filter(Boolean) })} hint="For example: Name, Roll No, Class, Signature" />
              <Check label="Show marks per question" checked={s.showMarks} onChange={(v) => setS({ showMarks: v })} />
              <Check label="Page numbers" checked={s.pageNumbers} onChange={(v) => setS({ pageNumbers: v })} />
              <Check label="Show explanations in the answer key" checked={s.showExplanationsInKey} onChange={(v) => setS({ showExplanationsInKey: v })} />
              <Check label="Show internal notes in the answer key" checked={s.showNotesInKey} onChange={(v) => setS({ showNotesInKey: v })} />
            </fieldset>
            {canEdit ? <div className="row end"><Button variant="primary" busy={busy} onClick={() => void save()}>Save template</Button></div> : null}
          </section>
          <section>
            <h2>Preview</h2>
            <PaperPreview model={sampleModel(sel, ts)} />
          </section>
        </div>
      ) : null}
    </>
  );
}
