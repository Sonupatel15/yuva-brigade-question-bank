import { z } from "zod";
import { artworkPositions, watermarkLimits, yuvaArtwork, type ArtworkSlot } from "../../shared/paper-branding.ts";
import { isOptionLayout, isPageSize, paperDisplayOptions, type OptionLayout, type PaperDisplay, type QuestionBreak } from "../../shared/paper-layout.ts";
import { labelKeys, maxLabelLength, normaliseLabelSettings, type LabelKey } from "../../shared/paper-labels.ts";
import { defaultDesign, designPresets, normaliseDesign, type TemplateDesign } from "../../shared/paper-design.ts";

const designPresetFor = (id: string) => ({ preset: id, ...designPresets.find((preset) => preset.id === id)?.design });
import {
  ApiError, bool, conflict, forbidden, id, invalid, json, notFound, num, parse, stmt, str,
  type Context, type Router, type Row, type Statement,
} from "../core.ts";
import { staffAccess, type StaffAccess } from "../sharing.ts";
import { flag, int, text, texts } from "./generator.ts";

const yuvaTemplateId = "builtin-yuva-brigade";
/** Student details on Yuva Brigade papers; printed in the paper language (Kannada: ವಿದ್ಯಾರ್ಥಿಯ ಹೆಸರು, ಶಾಲೆಯ ಹೆಸರು ...). */
export const yuvaCandidateFields = ["Name", "School Name", "Class", "Roll No", "Parent's Mobile No"];
const watermarkField = (field: keyof typeof watermarkLimits) => z.number().int().min(watermarkLimits[field][0]).max(watermarkLimits[field][1]).optional();
const artworkFields = z.object({
  enabled: z.boolean().optional(), x: watermarkField("x"), y: watermarkField("y"),
  size: watermarkField("size"), opacity: watermarkField("opacity"),
});
const logoArtwork = artworkFields.extend({ position: z.enum(["left", "centre", "right", "watermark"]).optional() }).optional();

const settingsFields = z.object({
  institution: text, address: text, headerLines: texts, logoLeftPosition: text, logoRightPosition: text,
  letterhead: z.enum(["standard", "yuva-brigade"]).default("standard"),
  artwork: z.object({ left: logoArtwork, right: logoArtwork,
    footer: artworkFields.extend({ position: z.enum(artworkPositions).optional() }).optional() }).default({}),
  display: z.partialRecord(z.enum(paperDisplayOptionsKeys()), z.boolean()).default({}),
  logoScale: int, instructions: text, sectionAInstructions: text, sectionBInstructions: text, footer: text,
  pageNumbers: flag, pageSize: text, fontSize: int, optionLayout: text, showMarks: flag,
  candidateFields: texts, answerLines: int, showExplanationsInKey: flag, showNotesInKey: flag,
  design: z.unknown().optional(),
  labelLanguage: text,
  labels: z.partialRecord(z.enum(labelKeys), z.string().max(maxLabelLength)).default({}),
  labelLanguages: z.partialRecord(z.enum(labelKeys), z.string()).default({}),
  questionBreak: text,
});
function paperDisplayOptionsKeys() {
  return Object.keys(paperDisplayOptions) as (keyof PaperDisplay)[];
}
const settingsSchema = settingsFields.nullish().transform((v) => v ?? settingsFields.parse({}));
type SettingsFields = z.output<typeof settingsFields>;
type TemplateSettings = Omit<SettingsFields, "logoScale" | "headerLines" | "candidateFields" | "design" | "questionBreak" | "optionLayout" | "labels" | "labelLanguages"> & {
  optionLayout: OptionLayout;
  logoScale?: number;
  headerLines: string[];
  candidateFields: string[];
  design: TemplateDesign;
  questionBreak: QuestionBreak;
  labels: Partial<Record<LabelKey, string>>;
  labelLanguages: Partial<Record<LabelKey, string>>;
};
const inputSchema = z.object({ name: text, isDefault: flag, settings: settingsSchema, version: int });
type TemplateInput = z.output<typeof inputSchema>;

export function defaultTemplateSettings(): Omit<TemplateSettings, "headerLines"> & { headerLines: null } {
  // Each call returns a fresh design object so callers can change it safely.
  return {
    institution: "Your Institution Name", address: "Address line", headerLines: null,
    logoLeftPosition: "left", logoRightPosition: "right", letterhead: "standard", display: {}, artwork: {},
    instructions: "1. Answer all questions.\n2. Write your name and roll number clearly.\n3. Marks are shown against each question.",
    sectionAInstructions: "Choose the correct option. Where a question says so, more than one option may be correct.",
    sectionBInstructions: "Answer in your own words. Marks depend on accuracy and completeness.",
    footer: "", pageNumbers: true, pageSize: "A4", fontSize: 11, optionLayout: "vertical", showMarks: true,
    candidateFields: ["Name", "Roll No"], answerLines: 4, showExplanationsInKey: true, showNotesInKey: false,
    design: { ...defaultDesign },
    labelLanguage: "en", labels: {}, labelLanguages: {}, questionBreak: "keep",
  };
}

function normaliseSettings(settings: SettingsFields): TemplateSettings {
  const { logoScale, ...rest } = settings;
  const position = (s: string) => ["left", "right", "centre"].includes(s) ? s : "left";
  return {
    ...rest,
    logoLeftPosition: position(settings.logoLeftPosition), logoRightPosition: position(settings.logoRightPosition),
    ...([50, 75, 100, 125].includes(logoScale) ? { logoScale } : {}),
    pageSize: isPageSize(settings.pageSize) ? settings.pageSize : "A4",
    design: normaliseDesign(settings.design),
    fontSize: settings.fontSize >= 9 && settings.fontSize <= 16 ? settings.fontSize : 11,
    optionLayout: isOptionLayout(settings.optionLayout) ? settings.optionLayout : "vertical",
    answerLines: settings.answerLines >= 0 && settings.answerLines <= 30 ? settings.answerLines : 4,
    headerLines: settings.headerLines ?? [], candidateFields: settings.candidateFields ?? [],
    ...normaliseLabelSettings(settings),
    questionBreak: settings.questionBreak === "allow" ? "allow" : "keep",
  };
}

const noAccess: StaffAccess = { canShare: false, canEdit: false, canGrade: false };
export const isAdmin = (c: Context) => c.actor.role === "admin";
const versionConflict = (current?: unknown) =>
  new ApiError(409, "version_conflict", "Someone else saved a newer version. Review both versions and save again.", current);

export function templateFromRow(row: Row, access: StaffAccess = noAccess) {
  const defaults = defaultTemplateSettings();
  const stored = json<Record<string, unknown> | null>(row, "settings_json", {});
  const settings = { logoScale: 0, ...defaults, ...Object.fromEntries(
    Object.entries(stored ?? {}).filter(([key, value]) => (key === "logoScale" || Object.hasOwn(defaults, key)) &&
      (value !== null || key === "headerLines" || key === "candidateFields")),
  ) };
  const key = str(row, "id"), version = num(row, "version");
  const logoUrl = (slot: ArtworkSlot) => {
    const storedKey = artworkKey(row, slot);
    return storedKey === yuvaArtwork[slot] ? storedKey
      : storedKey ? `/api/v1/templates/${key}/logo/${slot}?v=${version}` : null;
  };
  const logoUrls = { left: logoUrl("left"), right: logoUrl("right") };
  return {
    ...access, id: key, name: str(row, "name"), isDefault: bool(row, "is_default"),
    isPersonalDefault: bool(row, "is_personal_default"), adminCreated: bool(row, "admin_created"),
    createdBy: str(row, "created_by"), updatedAt: str(row, "updated_at"), version,
    hasLogo: { left: !!logoUrls.left, right: !!logoUrls.right }, logoUrls, footerArtworkUrl: logoUrl("footer"),
    settings: normaliseSettings(settings),
  };
}

export async function ensureBuiltInTemplates(c: Pick<Context, "db" | "now">, actorId?: string): Promise<void> {
  actorId ??= str(await c.db.one("SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1"), "id");
  if (!actorId) return;
  const now = c.now().toISOString();
  const defaults = defaultTemplateSettings();
  await c.db.batch(
    stmt(`INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at)
      SELECT ?, 'Default', 1, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM templates WHERE deleted_at IS NULL)`,
    id(), JSON.stringify(defaults), now, actorId, now),
    stmt(`INSERT INTO templates(id, name, logo_left_key, logo_right_key, settings_json, created_at, created_by, updated_at)
      VALUES (?, 'Yuva Brigade', ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    yuvaTemplateId, yuvaArtwork.left, yuvaArtwork.right,
    JSON.stringify({ ...defaults, institution: "", address: "", letterhead: "yuva-brigade", candidateFields: yuvaCandidateFields,
      design: { ...defaults.design, ...designPresetFor("yuva") } }), now, actorId, now),
  );
}

export async function loadTemplate(c: Context, key: string): Promise<Row> {
  const row = key
    ? await c.db.one("SELECT * FROM templates WHERE id = ? AND deleted_at IS NULL", key)
    : await c.db.one("SELECT * FROM templates WHERE deleted_at IS NULL ORDER BY is_default DESC, created_at LIMIT 1");
  if (!row) throw notFound("Template");
  return row;
}

export async function personalTemplateId(c: Context): Promise<string> {
  return str(await c.db.one(`SELECT t.id FROM personal_template_defaults d JOIN templates t ON t.id = d.template_id
    WHERE d.user_id = ? AND t.deleted_at IS NULL`, c.actor.userId), "id");
}

async function loadEditableTemplate(c: Context, key: string): Promise<Row> {
  const row = await loadTemplate(c, key);
  const access = await staffAccess(c, "templates", str(row, "id"), str(row, "created_by"));
  if (!access?.canEdit || (!isAdmin(c) && (bool(row, "admin_created") || bool(row, "is_default")))) {
    throw forbidden("You cannot edit this template");
  }
  return row;
}

async function listTemplates(c: Context) {
  const rows = await c.db.query(`SELECT t.*, d.user_id IS NOT NULL AS is_personal_default
    FROM templates t LEFT JOIN personal_template_defaults d ON d.template_id = t.id AND d.user_id = ?
    WHERE t.deleted_at IS NULL ORDER BY t.is_default DESC, lower(t.name)`, c.actor.userId);
  return Promise.all(rows.map(async (row) => {
    const view = templateFromRow(row, await staffAccess(c, "templates", str(row, "id"), str(row, "created_by")));
    if (!isAdmin(c) && (view.adminCreated || view.isDefault)) view.canEdit = false;
    return view;
  }));
}

async function setPersonalTemplate(c: Context, key: string) {
  if (!key) {
    await c.db.exec("DELETE FROM personal_template_defaults WHERE user_id = ?", c.actor.userId);
    return;
  }
  await loadTemplate(c, key);
  await c.db.exec(`INSERT INTO personal_template_defaults (user_id, template_id) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET template_id = excluded.template_id`, c.actor.userId, key);
}

async function createTemplate(c: Context, input: TemplateInput) {
  if (input.isDefault && !isAdmin(c)) throw forbidden("Only administrators can set the platform default");
  const name = input.name.trim();
  if (!name) throw invalid("name", "Name is required");
  const settings = normaliseSettings(input.settings);
  const key = id();
  const now = c.now().toISOString();
  const statements: Statement[] = [];
  if (input.isDefault) statements.push(stmt("UPDATE templates SET is_default = 0 WHERE is_default = 1"));
  await c.db.batch(...statements,
    stmt(`INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at, updated_by, admin_created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, key, name, input.isDefault, JSON.stringify(settings),
    now, c.actor.userId, now, c.actor.userId, isAdmin(c)),
    c.audit("templates.create", "template", key, undefined, { ...input, settings }));
  return templateFromRow(await loadTemplate(c, key));
}

async function updateTemplate(c: Context, key: string, input: TemplateInput) {
  const cur = await loadEditableTemplate(c, key);
  if (input.isDefault && !isAdmin(c)) throw forbidden("Only administrators can set the platform default");
  const version = num(cur, "version");
  if (input.version && input.version !== version) throw versionConflict(templateFromRow(cur));
  const settings = normaliseSettings(input.settings);
  const rest: Statement[] = [];
  if (input.isDefault && !bool(cur, "is_default")) {
    rest.push(stmt("UPDATE templates SET is_default = 0 WHERE is_default = 1 AND id <> ?", key),
      stmt("UPDATE templates SET is_default = 1 WHERE id = ?", key));
  }
  rest.push(c.audit("templates.update", "template", key, templateFromRow(cur).settings, settings));
  const ok = await c.db.guarded(stmt(`UPDATE templates SET name = ?, settings_json = ?, updated_at = ?, updated_by = ?, version = version + 1
      WHERE id = ? AND version = ?`, input.name.trim() || str(cur, "name"), JSON.stringify({
    ...settings, footerArtworkKey: artworkKey(cur, "footer") || undefined,
  }),
  c.now().toISOString(), c.actor.userId, key, version), ...rest);
  if (!ok) throw versionConflict();
  return templateFromRow(await loadTemplate(c, key));
}

async function deleteTemplate(c: Context, key: string) {
  const row = await loadEditableTemplate(c, key);
  if (!isAdmin(c) && str(row, "created_by") !== c.actor.userId) {
    throw forbidden("Only the owner or an administrator can delete this template");
  }
  if (bool(row, "is_default")) throw conflict("Make another template the default before deleting this one");
  await c.db.batch(stmt("UPDATE templates SET deleted_at = ?, deleted_by = ? WHERE id = ?", c.now().toISOString(), c.actor.userId, key),
    c.audit("templates.delete", "template", key));
}

const imageType = (bytes: Uint8Array) => [0x89, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v) ? "image/png"
  : [0xFF, 0xD8, 0xFF].every((v, i) => bytes[i] === v) ? "image/jpeg" : "";
const logoInput = z.object({ slot: text, dataBase64: text, remove: flag });

function artworkKey(row: Row, slot: ArtworkSlot) {
  return slot === "footer"
    ? json<{ footerArtworkKey?: string } | null>(row, "settings_json", null)?.footerArtworkKey ?? ""
    : str(row, `logo_${slot}_key`);
}

async function uploadLogo(c: Context, template: string, input: z.output<typeof logoInput>) {
  await loadEditableTemplate(c, template);
  const { slot, dataBase64, remove } = input;
  if (slot !== "left" && slot !== "right" && slot !== "footer") throw invalid("slot", "Choose left, right, or footer");
  let key: string | null = null;
  if (!remove) {
    const comma = dataBase64.indexOf(",");
    const encoded = (dataBase64.startsWith("data:") && comma > 0 ? dataBase64.slice(comma + 1) : dataBase64).replace(/[\r\n]/g, "");
    let data: Uint8Array<ArrayBuffer>;
    try {
      if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error();
      data = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
    } catch {
      throw invalid("dataBase64", "The file could not be read");
    }
    if (data.length > 1 << 20) throw invalid("dataBase64", "Logo must be 1 MB or smaller");
    const contentType = imageType(data);
    if (!contentType) throw invalid("dataBase64", "Logo must be a PNG or JPG image");
    key = `logos/${template}/${slot}-${id()}`;
    await c.files.put(key, data, contentType);
  }
  const update = slot === "footer" ? "settings_json = json_set(settings_json, '$.footerArtworkKey', ?)" : `logo_${slot}_key = ?`;
  await c.db.batch(stmt(`UPDATE templates SET ${update}, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?`,
    key, c.now().toISOString(), c.actor.userId, template),
  c.audit("templates.logo", "template", template, undefined, { slot, removed: remove }));
  return templateFromRow(await loadTemplate(c, template));
}

async function getLogo(c: Context) {
  if (!isAdmin(c) && c.actor.role !== "setter") throw new ApiError(401, "unauthenticated", "Please log in");
  const row = await loadTemplate(c, c.param("id"));
  const slot = c.param("slot");
  if (slot !== "left" && slot !== "right" && slot !== "footer") throw notFound("Image");
  const key = artworkKey(row, slot);
  if (key === yuvaArtwork[slot]) return new Response(null, { status: 302, headers: { Location: key } });
  const logo = key ? await c.files.get(key) : undefined;
  if (!logo) throw notFound("Logo");
  return new Response(new Uint8Array(logo.body), {
    headers: { "Content-Type": logo.contentType, "Cache-Control": "private, max-age=300" },
  });
}

const blueprintInput = z.object({ name: text, config: z.unknown() });
const blueprintFromRow = (row: Row) => ({
  id: str(row, "id"), name: str(row, "name"), config: json<unknown>(row, "config_json", null),
  createdAt: str(row, "created_at"), createdBy: str(row, "created_by"),
});

async function createBlueprint(c: Context, input: z.output<typeof blueprintInput>) {
  const name = input.name.trim();
  if (!name || input.config === undefined) throw invalid("name", "Name and configuration are required");
  const key = id();
  const createdAt = c.now().toISOString();
  await c.db.batch(stmt(`INSERT INTO blueprints(id, name, config_json, created_at, created_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`, key, name, JSON.stringify(input.config), createdAt, c.actor.userId, createdAt),
  c.audit("blueprints.create", "blueprint", key));
  return { id: key, name, config: input.config, createdAt, createdBy: c.actor.userId };
}

async function deleteBlueprint(c: Context, key: string) {
  const row = await c.db.one("SELECT created_by FROM blueprints WHERE id = ? AND deleted_at IS NULL", key);
  if (!row) throw notFound("Blueprint");
  if (str(row, "created_by") !== c.actor.userId && !isAdmin(c)) throw forbidden("You can delete only your own blueprints");
  await c.db.batch(stmt("UPDATE blueprints SET deleted_at = ?, deleted_by = ? WHERE id = ?", c.now().toISOString(), c.actor.userId, key),
    c.audit("blueprints.delete", "blueprint", key));
}

export function registerTemplates(router: Router) {
  const templates = "/api/v1/templates";
  const blueprints = "/api/v1/blueprints";
  router.route("GET", templates, "staff", listTemplates);
  router.route("PUT", `${templates}/personal-default`, "staff", async (c) =>
    setPersonalTemplate(c, parse(z.object({ templateId: text }), (await c.body()) ?? {}).templateId));
  router.route("POST", templates, "staff", async (c) => createTemplate(c, parse(inputSchema, (await c.body()) ?? {})));
  router.route("PATCH", `${templates}/:id`, "staff", async (c) => updateTemplate(c, c.param("id"), parse(inputSchema, (await c.body()) ?? {})));
  router.route("DELETE", `${templates}/:id`, "staff", (c) => deleteTemplate(c, c.param("id")));
  router.route("POST", `${templates}/:id/logo`, "staff", async (c) => uploadLogo(c, c.param("id"), parse(logoInput, (await c.body()) ?? {})));
  router.route("GET", `${templates}/:id/logo/:slot`, "public", getLogo);
  router.route("GET", blueprints, "staff", async (c) =>
    (await c.db.query("SELECT * FROM blueprints WHERE deleted_at IS NULL ORDER BY lower(name)")).map(blueprintFromRow));
  router.route("POST", blueprints, "staff", async (c) => createBlueprint(c, parse(blueprintInput, (await c.body()) ?? {})));
  router.route("DELETE", `${blueprints}/:id`, "staff", (c) => deleteBlueprint(c, c.param("id")));
}
