package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// TemplateSettings is templates.settings_json (spec 4.4).
type TemplateSettings struct {
	Institution           string   `json:"institution"`
	Address               string   `json:"address"`
	HeaderLines           []string `json:"headerLines"`
	LogoLeftPosition      string   `json:"logoLeftPosition"`    // left | centre | right
	LogoRightPosition     string   `json:"logoRightPosition"`   // left | centre | right
	LogoScale             int      `json:"logoScale,omitempty"` // percent of the standard logo box
	Instructions          string   `json:"instructions"`
	SectionAInstructions  string   `json:"sectionAInstructions"`
	SectionBInstructions  string   `json:"sectionBInstructions"`
	Footer                string   `json:"footer"`
	PageNumbers           bool     `json:"pageNumbers"`
	PageSize              string   `json:"pageSize"` // A4 | Letter
	FontSize              int      `json:"fontSize"`
	OptionLayout          string   `json:"optionLayout"` // vertical | grid
	ShowMarks             bool     `json:"showMarks"`
	CandidateFields       []string `json:"candidateFields"`
	AnswerLines           int      `json:"answerLines"`
	ShowExplanationsInKey bool     `json:"showExplanationsInKey"`
	ShowNotesInKey        bool     `json:"showNotesInKey"`
}

// DefaultTemplateSettings is used for the first template.
func DefaultTemplateSettings() TemplateSettings {
	return TemplateSettings{
		Institution: "Your Institution Name", Address: "Address line", LogoLeftPosition: "left", LogoRightPosition: "right",
		Instructions:         "1. Answer all questions.\n2. Write your name and roll number clearly.\n3. Marks are shown against each question.",
		SectionAInstructions: "Choose the correct option. Where a question says so, more than one option may be correct.",
		SectionBInstructions: "Answer in your own words. Marks depend on accuracy and completeness.",
		Footer:               "", PageNumbers: true, PageSize: "A4", FontSize: 11, OptionLayout: "vertical", ShowMarks: true,
		CandidateFields: []string{"Name", "Roll No"}, AnswerLines: 4, ShowExplanationsInKey: true,
	}
}

func (t *TemplateSettings) normalise() {
	switch t.LogoScale {
	case 50, 75, 100, 125:
	default:
		t.LogoScale = 0 // existing templates use the standard size
	}
	if t.PageSize != "Letter" {
		t.PageSize = "A4"
	}
	if t.FontSize < 9 || t.FontSize > 16 {
		t.FontSize = 11
	}
	if t.OptionLayout != "grid" {
		t.OptionLayout = "vertical"
	}
	for _, p := range []*string{&t.LogoLeftPosition, &t.LogoRightPosition} {
		if *p != "left" && *p != "right" && *p != "centre" {
			*p = "left"
		}
	}
	if t.AnswerLines < 0 || t.AnswerLines > 30 {
		t.AnswerLines = 4
	}
	if t.HeaderLines == nil {
		t.HeaderLines = []string{}
	}
	if t.CandidateFields == nil {
		t.CandidateFields = []string{}
	}
}

// TemplateView is a branding template.
type TemplateView struct {
	StaffAccess
	AdminCreated      bool             `json:"adminCreated"`
	ID                string           `json:"id"`
	Name              string           `json:"name"`
	IsDefault         bool             `json:"isDefault"`
	IsPersonalDefault bool             `json:"isPersonalDefault"`
	CreatedBy         string           `json:"createdBy"`
	HasLogo           map[string]bool  `json:"hasLogo"`
	Settings          TemplateSettings `json:"settings"`
	UpdatedAt         string           `json:"updatedAt"`
	Version           int              `json:"version"`
}

func templateFromRow(r store.Row) TemplateView {
	t := TemplateView{ID: r.Str("id"), Name: r.Str("name"), IsDefault: r.Bool("is_default"), IsPersonalDefault: r.Bool("is_personal_default"), CreatedBy: r.Str("created_by"), UpdatedAt: r.Str("updated_at"),
		Version: r.Int("version"), HasLogo: map[string]bool{"left": r.Str("logo_left_key") != "", "right": r.Str("logo_right_key") != ""}}
	t.AdminCreated = r.Bool("admin_created")
	t.Settings = DefaultTemplateSettings()
	_ = r.JSON("settings_json", &t.Settings)
	t.Settings.normalise()
	return t
}

func (s *Service) ensureDefaultTemplate(ctx context.Context, actorID string) error {
	r, err := s.DB.One(ctx, "SELECT id FROM templates WHERE deleted_at IS NULL LIMIT 1")
	if err != nil || r != nil {
		return err
	}
	now := s.nowS()
	_, err = s.DB.Exec(ctx, `INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at) VALUES (?, 'Default', 1, ?, ?, ?, ?)`,
		platform.NewID(), store.MustJSON(DefaultTemplateSettings()), now, actorID, now)
	return err
}

// ListTemplates returns all templates, default first.
func (s *Service) ListTemplates(ctx context.Context, a *Actor) ([]TemplateView, error) {
	rows, err := s.DB.Query(ctx, `SELECT t.*, d.user_id IS NOT NULL AS is_personal_default
		FROM templates t LEFT JOIN personal_template_defaults d ON d.template_id = t.id AND d.user_id = ?
		WHERE t.deleted_at IS NULL ORDER BY t.is_default DESC, lower(t.name)`, a.UserID)
	if err != nil {
		return nil, err
	}
	out := []TemplateView{}
	for _, r := range rows {
		t := templateFromRow(r)
		t.StaffAccess, _, err = s.staffAccess(ctx, a, "templates", t.ID, t.CreatedBy)
		if err != nil {
			return nil, err
		}
		if !a.Can(domain.PermTemplatesManage) && (r.Bool("admin_created") || t.IsDefault) {
			t.CanEdit = false
		}
		out = append(out, t)
	}
	return out, nil
}

func (s *Service) personalTemplateID(ctx context.Context, a *Actor) (string, error) {
	r, err := s.DB.One(ctx, `SELECT t.id FROM personal_template_defaults d JOIN templates t ON t.id = d.template_id
		WHERE d.user_id = ? AND t.deleted_at IS NULL`, a.UserID)
	return r.Str("id"), err
}

func (s *Service) SetPersonalTemplate(ctx context.Context, a *Actor, id string) error {
	if id == "" {
		_, err := s.DB.Exec(ctx, "DELETE FROM personal_template_defaults WHERE user_id = ?", a.UserID)
		return err
	}
	if _, err := s.loadTemplate(ctx, id); err != nil {
		return err
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO personal_template_defaults (user_id, template_id) VALUES (?, ?)
		ON CONFLICT(user_id) DO UPDATE SET template_id = excluded.template_id`, a.UserID, id)
	return err
}

func (s *Service) loadEditableTemplate(ctx context.Context, a *Actor, id string) (store.Row, error) {
	r, err := s.loadTemplate(ctx, id)
	if err != nil {
		return nil, err
	}
	access, _, err := s.staffAccess(ctx, a, "templates", r.Str("id"), r.Str("created_by"))
	if err != nil {
		return nil, err
	}
	if !access.CanEdit || (!a.Can(domain.PermTemplatesManage) && (r.Bool("admin_created") || r.Bool("is_default"))) {
		return nil, domain.ErrForbidden("You cannot edit this template")
	}
	return r, nil
}

func (s *Service) loadTemplate(ctx context.Context, id string) (store.Row, error) {
	var r store.Row
	var err error
	if id == "" {
		r, err = s.DB.One(ctx, "SELECT * FROM templates WHERE deleted_at IS NULL ORDER BY is_default DESC, created_at LIMIT 1")
	} else {
		r, err = s.DB.One(ctx, "SELECT * FROM templates WHERE id = ? AND deleted_at IS NULL", id)
	}
	if err != nil {
		return nil, err
	}
	if r == nil {
		return nil, domain.ErrNotFound("Template")
	}
	return r, nil
}

// TemplateInput creates or updates a template.
type TemplateInput struct {
	Name      string           `json:"name"`
	IsDefault bool             `json:"isDefault"`
	Settings  TemplateSettings `json:"settings"`
	Version   int              `json:"version"`
}

// CreateTemplate adds a template (TPL-06).
func (s *Service) CreateTemplate(ctx context.Context, a *Actor, in TemplateInput) (TemplateView, error) {
	if in.IsDefault && !a.Can(domain.PermTemplatesManage) {
		return TemplateView{}, domain.ErrForbidden("Only administrators can set the platform default")
	}
	if strings.TrimSpace(in.Name) == "" {
		return TemplateView{}, domain.ErrInvalid("name", "Name is required")
	}
	in.Settings.normalise()
	id := platform.NewID()
	now := s.nowS()
	var stmts []store.Stmt
	if in.IsDefault {
		stmts = append(stmts, store.S("UPDATE templates SET is_default = 0 WHERE is_default = 1"))
	}
	stmts = append(stmts,
		store.S(`INSERT INTO templates(id, name, is_default, settings_json, created_at, created_by, updated_at, updated_by, admin_created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, strings.TrimSpace(in.Name), in.IsDefault, store.MustJSON(in.Settings), now, a.UserID, now, a.UserID, a.Can(domain.PermTemplatesManage)),
		s.audit(a, "templates.create", "template", id, nil, in))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return TemplateView{}, err
	}
	r, err := s.loadTemplate(ctx, id)
	if err != nil {
		return TemplateView{}, err
	}
	return templateFromRow(r), nil
}

// UpdateTemplate edits a template with optimistic locking.
func (s *Service) UpdateTemplate(ctx context.Context, a *Actor, id string, in TemplateInput) (TemplateView, error) {
	cur, err := s.loadEditableTemplate(ctx, a, id)
	if err != nil {
		return TemplateView{}, err
	}
	if in.IsDefault && !a.Can(domain.PermTemplatesManage) {
		return TemplateView{}, domain.ErrForbidden("Only administrators can set the platform default")
	}
	if in.Version != 0 && in.Version != cur.Int("version") {
		return TemplateView{}, domain.ErrVersionConflict(templateFromRow(cur))
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = cur.Str("name")
	}
	in.Settings.normalise()
	now := s.nowS()
	var rest []store.Stmt
	if in.IsDefault && !cur.Bool("is_default") {
		rest = append(rest, store.S("UPDATE templates SET is_default = 0 WHERE is_default = 1 AND id <> ?", id),
			store.S("UPDATE templates SET is_default = 1 WHERE id = ?", id))
	}
	rest = append(rest, s.audit(a, "templates.update", "template", id, templateFromRow(cur).Settings, in.Settings))
	ok, err := s.DB.Guarded(ctx, store.S(`UPDATE templates SET name = ?, settings_json = ?, updated_at = ?, updated_by = ?, version = version + 1
		WHERE id = ? AND version = ?`, name, store.MustJSON(in.Settings), now, a.UserID, id, cur.Int("version")), rest...)
	if err != nil {
		return TemplateView{}, err
	}
	if !ok {
		return TemplateView{}, domain.ErrVersionConflict(nil)
	}
	r, err := s.loadTemplate(ctx, id)
	if err != nil {
		return TemplateView{}, err
	}
	return templateFromRow(r), nil
}

// DeleteTemplate soft-deletes a non-default template.
func (s *Service) DeleteTemplate(ctx context.Context, a *Actor, id string) error {
	cur, err := s.loadEditableTemplate(ctx, a, id)
	if err != nil {
		return err
	}
	if !a.Can(domain.PermTemplatesManage) && cur.Str("created_by") != a.UserID {
		return domain.ErrForbidden("Only the owner or an administrator can delete this template")
	}
	if cur.Bool("is_default") {
		return domain.ErrConflict("Make another template the default before deleting this one")
	}
	return s.DB.Batch(ctx, store.S("UPDATE templates SET deleted_at = ?, deleted_by = ? WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "templates.delete", "template", id, nil, nil))
}

// LogoInput uploads a logo as base64 (PNG or JPG, at most 1 MB, TPL-01).
type LogoInput struct {
	Slot       string `json:"slot"` // left | right
	DataBase64 string `json:"dataBase64"`
	Remove     bool   `json:"remove"`
}

// UploadLogo stores a logo in object storage after checking magic bytes (spec 21).
func (s *Service) UploadLogo(ctx context.Context, a *Actor, id string, in LogoInput) (TemplateView, error) {
	if _, err := s.loadEditableTemplate(ctx, a, id); err != nil {
		return TemplateView{}, err
	}
	col := "logo_left_key"
	if in.Slot == "right" {
		col = "logo_right_key"
	} else if in.Slot != "left" {
		return TemplateView{}, domain.ErrInvalid("slot", "Slot must be left or right")
	}
	var key any
	if !in.Remove {
		if i := strings.Index(in.DataBase64, ","); strings.HasPrefix(in.DataBase64, "data:") && i > 0 {
			in.DataBase64 = in.DataBase64[i+1:]
		}
		data, err := base64.StdEncoding.DecodeString(in.DataBase64)
		if err != nil || len(data) == 0 {
			return TemplateView{}, domain.ErrInvalid("dataBase64", "The file could not be read")
		}
		if len(data) > 1<<20 {
			return TemplateView{}, domain.ErrInvalid("dataBase64", "Logo must be 1 MB or smaller")
		}
		ct := imageType(data)
		if ct == "" {
			return TemplateView{}, domain.ErrInvalid("dataBase64", "Logo must be a PNG or JPG image")
		}
		k := "logos/" + id + "/" + in.Slot + "-" + platform.NewID()
		if err := s.Files.Put(ctx, k, data, ct); err != nil {
			return TemplateView{}, err
		}
		key = k
	}
	if err := s.DB.Batch(ctx, store.S("UPDATE templates SET "+col+" = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?", key, s.nowS(), a.UserID, id),
		s.audit(a, "templates.logo", "template", id, nil, map[string]any{"slot": in.Slot, "removed": in.Remove})); err != nil {
		return TemplateView{}, err
	}
	r, err := s.loadTemplate(ctx, id)
	if err != nil {
		return TemplateView{}, err
	}
	return templateFromRow(r), nil
}

func imageType(b []byte) string {
	switch {
	case bytes.HasPrefix(b, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return "image/png"
	case bytes.HasPrefix(b, []byte{0xFF, 0xD8, 0xFF}):
		return "image/jpeg"
	}
	return ""
}

// Logo returns logo bytes for a template slot.
func (s *Service) Logo(ctx context.Context, id, slot string) ([]byte, string, error) {
	r, err := s.loadTemplate(ctx, id)
	if err != nil {
		return nil, "", err
	}
	key := r.Str("logo_left_key")
	if slot == "right" {
		key = r.Str("logo_right_key")
	}
	if key == "" {
		return nil, "", domain.ErrNotFound("Logo")
	}
	return s.Files.Get(ctx, key)
}

// ---------- Blueprints (GEN-10) ----------

// BlueprintView is saved generation settings.
type BlueprintView struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Config    json.RawMessage `json:"config"`
	CreatedAt string          `json:"createdAt"`
	CreatedBy string          `json:"createdBy"`
}

// ListBlueprints returns saved blueprints.
func (s *Service) ListBlueprints(ctx context.Context) ([]BlueprintView, error) {
	rows, err := s.DB.Query(ctx, "SELECT * FROM blueprints WHERE deleted_at IS NULL ORDER BY lower(name)")
	if err != nil {
		return nil, err
	}
	out := []BlueprintView{}
	for _, r := range rows {
		out = append(out, BlueprintView{ID: r.Str("id"), Name: r.Str("name"), Config: r.RawJSON("config_json"), CreatedAt: r.Str("created_at"), CreatedBy: r.Str("created_by")})
	}
	return out, nil
}

// BlueprintInput creates a blueprint.
type BlueprintInput struct {
	Name   string          `json:"name"`
	Config json.RawMessage `json:"config"`
}

// CreateBlueprint saves generation settings.
func (s *Service) CreateBlueprint(ctx context.Context, a *Actor, in BlueprintInput) (BlueprintView, error) {
	if strings.TrimSpace(in.Name) == "" || !json.Valid(in.Config) {
		return BlueprintView{}, domain.ErrInvalid("name", "Name and configuration are required")
	}
	id, now := platform.NewID(), s.nowS()
	err := s.DB.Batch(ctx, store.S(`INSERT INTO blueprints(id, name, config_json, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, strings.TrimSpace(in.Name), string(in.Config), now, a.UserID, now), s.audit(a, "blueprints.create", "blueprint", id, nil, nil))
	return BlueprintView{ID: id, Name: strings.TrimSpace(in.Name), Config: in.Config, CreatedAt: now, CreatedBy: a.UserID}, err
}

// DeleteBlueprint soft-deletes a blueprint (owner, manager or admin).
func (s *Service) DeleteBlueprint(ctx context.Context, a *Actor, id string) error {
	r, err := s.DB.One(ctx, "SELECT created_by FROM blueprints WHERE id = ? AND deleted_at IS NULL", id)
	if err != nil {
		return err
	}
	if r == nil {
		return domain.ErrNotFound("Blueprint")
	}
	if r.Str("created_by") != a.UserID && !a.Can(domain.PermPapersViewAll) {
		return domain.ErrForbidden("You can delete only your own blueprints")
	}
	return s.DB.Batch(ctx, store.S("UPDATE blueprints SET deleted_at = ?, deleted_by = ? WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "blueprints.delete", "blueprint", id, nil, nil))
}
