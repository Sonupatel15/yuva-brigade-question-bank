import { useEffect, useState } from "react";
import {
  artworkNames, artworkPositions, artworkSlots, paperBranding, watermarkDefaults, watermarkLimits, yuvaArtwork,
  type ArtworkSettings, type ArtworkSlot,
} from "../../../shared/paper-branding";
import { designPresets, normaliseDesign, type TemplateDesign } from "../../../shared/paper-design";
import {
  builtinInstructions, builtinLabels, fillLabel, labelDescriptions, labelKeys, labelLanguageFor, labelLanguageOptions, maxLabelLength,
  resolveCandidateField, resolveInstructionText, resolveLabels, sectionLetter,
  type LabelKey, type LabelLanguage,
} from "../../../shared/paper-labels";
import {
  displayEnabled, fillAnswerLines, optionColumns, optionLayoutOptions, pageSizeNames, pageSizes, paperDisplayOptions, questionBreakOptions, type OptionLayout, type QuestionBreak,
} from "../../../shared/paper-layout";
import { Icon } from "../../components/icons";
import { Button, Check, Empty, ErrorState, Loading, PageHead, SelectField, TextField, useUi } from "../../components/ui";
import type { ReactNode } from "react";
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

const sampleModel = (t: Template): RenderModel => {
  const lang = t.settings.labelLanguage;
  const labels = resolveLabels(t.settings, lang);
  const section = (index: 0 | 1, key: "mcqSection" | "descriptiveSection") => fillLabel(labels[key], { letter: sectionLetter(index, key, t.settings, lang) });
  const options = (...texts: string[]) => {
    const list = texts.map((text, i) => ({ label: String.fromCharCode(65 + i), text }));
    return { options: list, optionColumns: optionColumns(t.settings.optionLayout, list, { pageSize: t.settings.pageSize, fontSize: t.settings.fontSize, margin: 50 }) };
  };
  return {
  kind: "question_paper", setCode: "A", publicId: "QP-PREVIEW",
  template: {
    ...t.settings, ...paperBranding(t), labels,
    instructions: resolveInstructionText(t.settings.instructions, "general", lang),
    candidateFields: t.settings.candidateFields.map((field) => resolveCandidateField(field, lang)),
  },
  paper: { title: "Sample paper", exam: "Mid-term examination", class: "Class 10", subject: "History", date: "2026-12-10", durationMinutes: 60, totalMarks: 12, instructions: "" },
  sections: [
    { key: "mcq", title: section(0, "mcqSection"), instructions: t.settings.display.mcqInstructions === false ? "" : resolveInstructionText(t.settings.sectionAInstructions, "mcq", lang), totalMarks: 2, items: [
      { number: 1, text: "Where was Shivaji Maharaj crowned Chhatrapati in 1674?", marks: 1, ...options("Pratapgad", "Raigad", "Sinhagad", "Purandar") },
      { number: 2, text: "Which two leaders were members of the Lal-Bal-Pal trio?", marks: 1, multi: true, ...options("Lala Lajpat Rai", "Gopal Krishna Gokhale", "Bipin Chandra Pal", "Dadabhai Naoroji") },
    ] },
    { key: "descriptive", title: section(1, "descriptiveSection"), instructions: t.settings.display.descriptiveInstructions === false ? "" : resolveInstructionText(t.settings.sectionBInstructions, "descriptive", lang), totalMarks: 10, items: [
      { number: 3, text: "Write a note on the Cellular Jail in Port Blair.", marks: 5, pageBreakBefore: true, answerLines: sampleLines(t) },
      { number: 4, text: "Explain two causes of the Revolt of 1857.", marks: 5, pageBreakBefore: true, answerLines: sampleLines(t) },
    ] },
  ],
  };
};
// Preview a short answer area so the sample stays readable; the real paper fills the sheet.
const sampleLines = (t: Template): number => Math.min(6, fillAnswerLines({ pageSize: t.settings.pageSize, fontSize: t.settings.fontSize, margin: 50, perPage: 1, stemChars: 60 }));

const designOptions: Array<{ key: Exclude<keyof TemplateDesign, "preset" | "accentColor" | "examinerBox">; label: string; options: Array<[string, string]> }> = [
  { key: "fontFamily", label: "Font", options: [["serif", "Serif (traditional)"], ["sans", "Sans-serif (modern)"]] },
  { key: "lineSpacing", label: "Line spacing", options: [["1", "Single"], ["1.15", "1.15"], ["1.5", "1.5"]] },
  { key: "margins", label: "Page margins", options: [["narrow", "Narrow"], ["normal", "Normal"], ["wide", "Wide"]] },
  { key: "pageBorder", label: "Page border", options: [["none", "None"], ["single", "Single line"], ["double", "Double line"]] },
  { key: "headerAlign", label: "Header alignment", options: [["centre", "Centred"], ["left", "Left"]] },
  { key: "sectionStyle", label: "Section headings", options: [["plain", "Plain"], ["underline", "Underlined"], ["band", "Shaded band"], ["boxed", "Boxed"]] },
  { key: "numbering", label: "Question numbering", options: [["dot", "1."], ["q", "Q1."], ["paren", "(1)"]] },
  { key: "optionLabels", label: "Option labels", options: [["upper", "A, B, C"], ["lower", "a, b, c"], ["roman", "i, ii, iii"], ["number", "1, 2, 3"]] },
  { key: "answerLineStyle", label: "Answer lines", options: [["solid", "Solid lines"], ["dotted", "Dotted lines"], ["box", "Boxed area"]] },
  { key: "candidateStyle", label: "Candidate details", options: [["lines", "Fill-in lines"], ["table", "Bordered table"]] },
];

function Group({ title, open, children }: { title: string; open?: boolean; children: ReactNode }): JSX.Element {
  return <details className="template-group" open={open}><summary>{title}</summary><div className="group-body">{children}</div></details>;
}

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
  const design = normaliseDesign(s?.design);
  const setDesign = (p: Partial<TemplateDesign>): void => setS({ design: { ...design, preset: "custom", ...p } });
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
            <div className="row template-actions">
            {sel.canShare ? <ShareButton key={sel.id} resource="templates" id={sel.id} readOnly={sel.adminCreated || list.some((item) => item.id === sel.id && item.isDefault)} /> : null}
            {sel.canEdit !== undefined ? <Button busy={busy} onClick={async () => {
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
            </div>
            <fieldset disabled={!canEdit} className="plain-fieldset">
              <TextField label="Template name" value={sel.name} onChange={(v) => setSel({ ...sel, name: v })} />
              {isAdmin ? <Check label="Platform default" checked={sel.isDefault} disabled={list.some((item) => item.id === sel.id && item.isDefault)} onChange={(v) => setSel({ ...sel, isDefault: v })} /> : null}
              <Group title="Branding and header" open>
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
              </Group>
              <Group title="Design" open>
                <p className="small muted">Pick a ready-made design, then adjust any option. The preview updates as you change it.</p>
                <div className="preset-grid" role="group" aria-label="Design presets">
                  {designPresets.map((preset) => (
                    <button key={preset.id} type="button" className="preset-card" aria-pressed={design.preset === preset.id}
                      onClick={() => setS({ design: { preset: preset.id, ...preset.design } })}>
                      <span className="swatch" style={{ background: preset.design.accentColor }} />
                      <strong>{preset.name}</strong>
                      <span>{preset.description}</span>
                    </button>
                  ))}
                </div>
                <div className="grid cols-2 align-end">
                  <label className="field color-field">
                    <span className="label">Accent colour</span>
                    <span className="row" style={{ gap: 8 }}>
                      <input type="color" value={design.accentColor} onChange={(e) => setDesign({ accentColor: e.target.value })} aria-label="Accent colour" />
                      <span className="small muted mono">{design.accentColor}</span>
                    </span>
                  </label>
                  {designOptions.map(({ key, label, options }) => (
                    <SelectField key={key} label={label} value={design[key]} onChange={(v) => setDesign({ [key]: v } as Partial<TemplateDesign>)}
                      options={options.map(([value, text]) => ({ value, label: text }))} />
                  ))}
                </div>
                <Check label="Add a “For examiner use” marks table at the end of the paper" checked={design.examinerBox} onChange={(examinerBox) => setDesign({ examinerBox })} />
              </Group>
              <Group title="Headings, labels and language">
                <p className="small muted">
                  Choose the language for the printed words on the paper and answer key. You can switch single labels to another language,
                  or type your own wording. Leave a box empty to use the built-in text shown in grey. A paper can choose another language when it is created.
                </p>
                <SelectField label="Paper language" value={s.labelLanguage} onChange={(v) => setS({ labelLanguage: v as LabelLanguage })}
                  options={labelLanguageOptions.map((o) => ({ value: o.value, label: o.label }))} />
                <div className="table-wrap">
                  <table className="rtable label-table">
                    <thead><tr><th scope="col">Label</th><th scope="col">Language</th><th scope="col">Printed text (empty = grey default)</th></tr></thead>
                    <tbody>
                      {labelKeys.map((key: LabelKey) => {
                        const language = labelLanguageFor(key, s);
                        return (
                          <tr key={key}>
                            <td data-label="Label">{labelDescriptions[key]}</td>
                            <td data-label="Language">
                              <select aria-label={`${labelDescriptions[key]} language`} value={s.labelLanguages[key] ?? ""}
                                onChange={(e) => setS({ labelLanguages: { ...s.labelLanguages, [key]: e.target.value || undefined } })}>
                                <option value="">Default</option>
                                {labelLanguageOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                              </select>
                            </td>
                            <td data-label="Printed text">
                              <input type="text" aria-label={`${labelDescriptions[key]} text`} maxLength={maxLabelLength}
                                value={s.labels[key] ?? ""} placeholder={builtinLabels[language][key]}
                                onChange={(e) => setS({ labels: { ...s.labels, [key]: e.target.value } })} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="row end">
                  <Button size="sm" onClick={() => setS({ labels: {}, labelLanguages: {} })}>Reset all labels</Button>
                </div>
              </Group>
              <Group title="Instructions">
              <p className="small muted">
                Default instructions automatically switch to the paper language (English, Kannada or Hindi) when printed.
                Leave an instruction blank to omit it and its separator line.
              </p>
              {([["generalInstructions", "instructions", "General instructions"], ["mcqInstructions", "sectionAInstructions", "MCQ instructions"],
                ["descriptiveInstructions", "sectionBInstructions", "Descriptive instructions"]] as const).map(([key, field, label]) => (
                <div key={key}>
                  <Check label={paperDisplayOptions[key]} checked={s.display[key] !== false}
                    onChange={(enabled) => setS({ display: { ...s.display, [key]: enabled } })} />
                  {s.display[key] !== false ? <TextField label={label} multiline rows={2} value={s[field]} onChange={(v) => setS({ [field]: v })} /> : null}
                </div>
              ))}
              <div className="row end">
                <Button size="sm" onClick={() => setS({
                  instructions: builtinInstructions[s.labelLanguage].general,
                  sectionAInstructions: builtinInstructions[s.labelLanguage].mcq,
                  sectionBInstructions: builtinInstructions[s.labelLanguage].descriptive,
                })}>Fill default {labelLanguageOptions.find((o) => o.value === s.labelLanguage)?.label ?? "language"} instructions</Button>
              </div>
              </Group>
              <Group title="Page and layout">
              <h3>Footer</h3>
              <TextField label="Footer text" value={s.footer} onChange={(v) => setS({ footer: v })}
                hint="Appears over the footer image when one is present. A paper can override this text." />
              <div className="grid cols-3 align-start">
                <SelectField label="Page size" value={s.pageSize} onChange={(v) => setS({ pageSize: v })} options={pageSizeNames.map((name) => ({ value: name, label: pageSizes[name].label }))} />
                <TextField label="Font size (pt)" type="number" min={9} max={16} value={String(s.fontSize)} onChange={(v) => setS({ fontSize: Number(v) || 11 })} />
                <SelectField label="Option layout" value={s.optionLayout} onChange={(v) => setS({ optionLayout: v as OptionLayout })}
                  options={(Object.keys(optionLayoutOptions) as OptionLayout[]).map((key) => ({ value: key, label: optionLayoutOptions[key] }))}
                  hint="Compact puts short options side by side and keeps long ones one per line. Papers can override this." />
              </div>
              <SelectField label="Questions near the end of a page" value={s.questionBreak} onChange={(v) => setS({ questionBreak: v as QuestionBreak })}
                options={(Object.keys(questionBreakOptions) as QuestionBreak[]).map((key) => ({ value: key, label: questionBreakOptions[key] }))}
                hint="Keeping a question together moves it, with all its options, to the next page when it does not fit. Papers can override this." />
              <TextField label="Candidate fields (comma separated)" value={s.candidateFields.join(", ")} onChange={(v) => setS({ candidateFields: v.split(",").map((x) => x.trim()).filter(Boolean) })} hint="For example: Name, Roll No, Class, Signature" />
              <h3>Paper fields</h3>
              <div className="grid cols-2">
                {displayKeys.slice(3).map((key) => <Check key={key} label={paperDisplayOptions[key]} checked={displayEnabled(s.display, key)}
                  onChange={(enabled) => setS({ display: { ...s.display, [key]: enabled } })} />)}
              </div>
              <Check label="Show marks per question" checked={s.showMarks} onChange={(v) => setS({ showMarks: v })} />
              <Check label="Page numbers" checked={s.pageNumbers} onChange={(v) => setS({ pageNumbers: v })} />
              </Group>
              <Group title="Answer key">
              <Check label="Show explanations in the answer key" checked={s.showExplanationsInKey} onChange={(v) => setS({ showExplanationsInKey: v })} />
              <Check label="Show internal notes in the answer key" checked={s.showNotesInKey} onChange={(v) => setS({ showNotesInKey: v })} />
              </Group>
            </fieldset>
            {canEdit ? <div className="row end template-save"><Button variant="primary" busy={busy} onClick={() => void save()}>Save template</Button></div> : null}
          </section>
          <section className="template-preview">
            <h2>Preview</h2>
            <PaperPreview model={sampleModel(sel)} onMoveWatermark={canEdit ? (slot, x, y) => setArtwork(slot, { x, y }) : undefined} />
          </section>
        </div>
      ) : null}
    </>
  );
}
