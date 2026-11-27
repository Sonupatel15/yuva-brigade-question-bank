import { useEffect, useState } from "react";
import { Button, Check, ErrorState, FormError, Loading, PageHead, SelectField, TextField, useUi } from "../../components/ui";
import { errorMessage, get, patch, post } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import type { RenderModel, Template, TemplateSettings } from "../../lib/types";
import { PaperPreview } from "../exports/PaperPreview";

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

/** Branding templates (spec 4.4). Setters can view; admins and managers edit. */
export function Templates(): JSX.Element {
  const { can } = useAuth();
  const canEdit = can("templates.manage");
  const [list, setList] = useState<Template[] | null>(null);
  const [sel, setSel] = useState<Template | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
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
      <PageHead title="Templates and branding" actions={canEdit ? <Button icon="plus" onClick={async () => {
        const name = window.prompt("Template name");
        if (!name) return;
        try {
          const t = await post<Template>("/templates", { name, settings: sel?.settings });
          load(t.id);
        } catch (e) {
          toast(errorMessage(e), { tone: "error" });
        }
      }}>New template</Button> : null} />
      <div className="row" style={{ marginBottom: 12 }}>
        {list.map((t) => <Button key={t.id} variant={sel?.id === t.id ? "primary" : "default"} onClick={() => setSel(t)}>{t.name}{t.isDefault ? " (default)" : ""}</Button>)}
      </div>
      {!canEdit ? <div className="alert info">You can view templates. Admins and exam managers can change them.</div> : null}
      {sel && s ? (
        <div className="split">
          <section className="card">
            <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
              <TextField label="Template name" value={sel.name} onChange={(v) => setSel({ ...sel, name: v })} />
              <Check label="Default template" checked={sel.isDefault} onChange={(v) => setSel({ ...sel, isDefault: v })} />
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
      ) : <FormError error={new Error("No template yet. Run qpctl bootstrap-admin to create the default template.")} />}
    </>
  );
}
