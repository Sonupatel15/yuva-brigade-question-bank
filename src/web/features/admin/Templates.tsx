import { useEffect, useState } from "react";
import {
  artworkNames, artworkPositions, artworkSlots, paperBranding, watermarkDefaults, watermarkLimits, yuvaArtwork,
  type ArtworkSettings, type ArtworkSlot,
} from "../../../shared/paper-branding";
import { paperDisplayOptions } from "../../../shared/paper-layout";
import { Icon } from "../../components/icons";
import { Button, Check, Empty, ErrorState, Loading, PageHead, SelectField, TextField, useUi } from "../../components/ui";
import { errorMessage, get, patch, post, put } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import type { RenderModel, Template, TemplateSettings } from "../../lib/types";
import { PaperPreview } from "../exports/PaperPreview";
import { ShareButton } from "./Sharing";

const displayKeys = Object.keys(paperDisplayOptions) as (keyof typeof paperDisplayOptions)[];
const presets: Array<{ name: string; settings: Partial<TemplateSettings> }> = [
  { name: "Standard Examination", settings: { pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No"] } },
  { name: "Minimal Question Paper", settings: { address: "", headerLines: [], fontSize: 10, candidateFields: [], optionLayout: "vertical",
    showMarks: false, pageNumbers: false, display: Object.fromEntries(displayKeys.map((key) => [key, false])) } },
  { name: "Formal Academic", settings: { fontSize: 12, pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No", "Class"] } },
  { name: "Worksheet", settings: { showMarks: false, optionLayout: "vertical", candidateFields: ["Name", "Class", "Date"] } },
  { name: "Descriptive Examination", settings: { pageNumbers: true, showMarks: true, optionLayout: "vertical", candidateFields: ["Name", "Roll No"] } },
];

const sampleModel = (t: Template): RenderModel => ({
  kind: "question_paper", setCode: "A", publicId: "QP-PREVIEW",
  template: { ...t.settings, ...paperBranding(t) },
  paper: { title: "Sample paper", exam: "Mid-term examination", class: "Class 10", subject: "History", date: "2026-12-10", durationMinutes: 60, totalMarks: 12, instructions: "" },
  sections: [
    { key: "mcq", title: "Section A - Multiple Choice", instructions: t.settings.display.mcqInstructions === false ? "" : t.settings.sectionAInstructions.trim(), totalMarks: 2, items: [
      { number: 1, text: "Where was Shivaji Maharaj crowned Chhatrapati in 1674?", marks: 1, options: [{ label: "A", text: "Pratapgad" }, { label: "B", text: "Raigad" }, { label: "C", text: "Sinhagad" }, { label: "D", text: "Purandar" }] },
      { number: 2, text: "Which two leaders were members of the Lal-Bal-Pal trio?", marks: 1, multi: true, options: [{ label: "A", text: "Lala Lajpat Rai" }, { label: "B", text: "Gopal Krishna Gokhale" }, { label: "C", text: "Bipin Chandra Pal" }, { label: "D", text: "Dadabhai Naoroji" }] },
    ] },
    { key: "descriptive", title: "Section B - Descriptive Questions", instructions: t.settings.display.descriptiveInstructions === false ? "" : t.settings.sectionBInstructions.trim(), totalMarks: 10, items: [{ number: 3, text: "Write a note on the Cellular Jail in Port Blair.", marks: 10 }] },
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
  const setArtwork = (slot: ArtworkSlot, update: NonNullable<ArtworkSettings[ArtworkSlot]>): void => setSel((cur) => {
    if (!cur) return cur;
    const artwork = cur.settings.artwork;
    return { ...cur, settings: { ...cur.settings, artwork: { ...artwork, [slot]: { ...artwork[slot], ...update } } } };
  });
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
  const upload = async (slot: ArtworkSlot, file?: File, remove?: boolean): Promise<void> => {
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
      const updated = await post<Template>(`/templates/${sel.id}/logo`, { slot, dataBase64, remove });
      setList((current) => current?.map((t) => t.id === updated.id ? { ...t, logoUrls: updated.logoUrls,
        hasLogo: updated.hasLogo, footerArtworkUrl: updated.footerArtworkUrl, version: updated.version } : t) ?? null);
      setSel((current) => current?.id === updated.id ? { ...current, logoUrls: updated.logoUrls,
        hasLogo: updated.hasLogo, footerArtworkUrl: updated.footerArtworkUrl, version: updated.version } : current);
      toast(slot === "footer" ? (remove ? "Custom footer image removed" : "Footer image uploaded") : (remove ? "Logo removed" : "Logo uploaded"));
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
              <SelectField label="Letterhead layout" value={s.letterhead} onChange={(v) => setS({ letterhead: v === "yuva-brigade" ? v : "standard" })}
                options={[{ value: "standard", label: "Standard" }, { value: "yuva-brigade", label: "Yuva Brigade" }]}
                hint="Yuva Brigade uses a wider logo row and supplies the original India flag artwork." />
              <h3>Logos and artwork</h3>
              <div className="grid cols-2">
                {artworkSlots.map((slot) => {
                  const uploaded = slot === "footer" ? sel.footerArtworkUrl : sel.logoUrls[slot];
                  const url = uploaded ?? (slot === "footer" && s.letterhead === "yuva-brigade" ? yuvaArtwork.footer : null);
                  const config = s.artwork[slot];
                  const position = config?.position ?? (slot === "footer" ? "footer" : slot === "left" ? s.logoLeftPosition : s.logoRightPosition);
                  const name = artworkNames[slot];
                  return (
                  <div key={slot} className="field">
                    <span className="label">{name}</span>
                    {url ? <img src={url} alt="" className="template-artwork-thumb" /> : <span className="small muted">No image</span>}
                    <input key={uploaded ?? `${sel.id}-${slot}`} type="file" accept="image/png,image/jpeg" aria-label={`Upload ${name}`} onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void upload(slot, file);
                    }} />
                    {uploaded ? <Button size="sm" onClick={() => void upload(slot, undefined, true)}>
                      {slot === "footer" && s.letterhead === "yuva-brigade" ? "Restore original flag artwork" : "Remove image"}
                    </Button> : null}
                    <Check label={`Show ${name}`} checked={config?.enabled !== false} onChange={(enabled) => setArtwork(slot, { enabled })} />
                    {config?.enabled !== false ? <SelectField label={`${name} position`} value={position} onChange={(value) => {
                      const next = artworkPositions.find((option) => option === value);
                      if (next) setArtwork(slot, { position: next });
                    }} options={[
                      { value: "left", label: "Header left" }, { value: "centre", label: "Header centre" }, { value: "right", label: "Header right" },
                      ...(slot === "footer" ? [{ value: "footer", label: "Footer background" }] : []),
                      { value: "watermark", label: "Page watermark" },
                    ]} /> : null}
                    {config?.enabled !== false && position === "watermark" ? <>
                      <p className="small muted">Drag the image in the preview, or adjust its position here.</p>
                      {([["x", "Horizontal position"], ["y", "Vertical position"], ["size", "Watermark size"], ["opacity", "Watermark opacity"]] as const)
                        .map(([field, label]) => (
                          <label key={field} className="field">
                            <span>{label}: {config?.[field] ?? watermarkDefaults[field]}%</span>
                            <input type="range" min={watermarkLimits[field][0]} max={watermarkLimits[field][1]}
                              value={config?.[field] ?? watermarkDefaults[field]} onChange={(e) => setArtwork(slot, { [field]: Number(e.target.value) })} />
                          </label>
                        ))}
                    </> : null}
                  </div>
                  );
                })}
              </div>
              <SelectField label="Header image size" value={String(s.logoScale ?? 100)} onChange={(v) => setS({ logoScale: Number(v) })}
                options={[50, 75, 100, 125].map((n) => ({ value: String(n), label: `${n}%` }))} hint="Applies to the header images without stretching them." />
              <h3>Instructions</h3>
              {([["generalInstructions", "instructions", "General instructions"], ["mcqInstructions", "sectionAInstructions", "MCQ instructions"],
                ["descriptiveInstructions", "sectionBInstructions", "Descriptive instructions"]] as const).map(([key, field, label]) => (
                <div key={key}>
                  <Check label={paperDisplayOptions[key]} checked={s.display[key] !== false}
                    onChange={(enabled) => setS({ display: { ...s.display, [key]: enabled } })} />
                  {s.display[key] !== false ? <TextField label={label} multiline rows={2} value={s[field]} onChange={(v) => setS({ [field]: v })} /> : null}
                </div>
              ))}
              <h3>Footer</h3>
              <TextField label="Footer text" value={s.footer} onChange={(v) => setS({ footer: v })}
                hint="Appears over the footer image when one is present. A paper can override this text." />
              <div className="grid cols-3">
                <SelectField label="Page size" value={s.pageSize} onChange={(v) => setS({ pageSize: v })} options={[{ value: "A4", label: "A4" }, { value: "Letter", label: "Letter" }]} />
                <TextField label="Font size (pt)" type="number" min={9} max={16} value={String(s.fontSize)} onChange={(v) => setS({ fontSize: Number(v) || 11 })} />
                <SelectField label="Option layout" value={s.optionLayout} onChange={(v) => setS({ optionLayout: v })} options={[{ value: "vertical", label: "Vertical list" }, { value: "grid", label: "2 x 2 grid" }]} />
              </div>
              <TextField label="Candidate fields (comma separated)" value={s.candidateFields.join(", ")} onChange={(v) => setS({ candidateFields: v.split(",").map((x) => x.trim()).filter(Boolean) })} hint="For example: Name, Roll No, Class, Signature" />
              <h3>Paper fields</h3>
              <div className="grid cols-2">
                {displayKeys.slice(3).map((key) => <Check key={key} label={paperDisplayOptions[key]} checked={s.display[key] !== false}
                  onChange={(enabled) => setS({ display: { ...s.display, [key]: enabled } })} />)}
              </div>
              <Check label="Show marks per question" checked={s.showMarks} onChange={(v) => setS({ showMarks: v })} />
              <Check label="Page numbers" checked={s.pageNumbers} onChange={(v) => setS({ pageNumbers: v })} />
              <Check label="Show explanations in the answer key" checked={s.showExplanationsInKey} onChange={(v) => setS({ showExplanationsInKey: v })} />
              <Check label="Show internal notes in the answer key" checked={s.showNotesInKey} onChange={(v) => setS({ showNotesInKey: v })} />
            </fieldset>
            {canEdit ? <div className="row end"><Button variant="primary" busy={busy} onClick={() => void save()}>Save template</Button></div> : null}
          </section>
          <section>
            <h2>Preview</h2>
            <PaperPreview model={sampleModel(sel)} onMoveWatermark={canEdit ? (slot, x, y) => setArtwork(slot, { x, y }) : undefined} />
          </section>
        </div>
      ) : null}
    </>
  );
}
