package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"sort"
	"strconv"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/generator"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// PaperDetails are printed in the header (spec 4.1).
type PaperDetails struct {
	Title           string `json:"title"`
	ExamName        string `json:"examName"`
	ClassName       string `json:"className"`
	Subject         string `json:"subject"`
	Date            string `json:"date"`
	DurationMinutes int    `json:"durationMinutes"`
	Instructions    string `json:"instructions"`
}

// GenerateInput is spec 14.1.
type GenerateInput struct {
	SelectionMode         string         `json:"selectionMode"` // auto | manual | mixed
	PinnedQuestionIDs     []string       `json:"pinnedQuestionIds"`
	MCQCount              int            `json:"mcqCount"`
	DescriptiveCount      int            `json:"descriptiveCount"`
	DifficultyMode        string         `json:"difficultyMode"` // level | custom
	Level                 int            `json:"level"`
	Custom                CustomDist     `json:"custom"`
	Filters               GenFilters     `json:"filters"`
	ExcludeUsedWithinDays int            `json:"excludeUsedWithinDays"`
	MarksOverride         *MarksOverride `json:"marksOverride"`
	NegativeMarkOverride  *float64       `json:"negativeMarkOverride,omitempty"`
	Sets                  int            `json:"sets"`
	ShuffleOptions        bool           `json:"shuffleOptions"`
	Order                 string         `json:"order"` // difficulty | random | as_picked
	TemplateID            string         `json:"templateId"`
	Details               PaperDetails   `json:"details"`
	Seed                  int64          `json:"seed,omitempty"`
}

// CustomDist gives exact counts per difficulty ("1".."5").
type CustomDist struct {
	MCQ         map[string]int `json:"mcq"`
	Descriptive map[string]int `json:"descriptive"`
}

// MarksOverride fixes marks per MCQ and per descriptive question (0 = keep own marks).
type MarksOverride struct {
	MCQ         float64 `json:"mcq"`
	Descriptive float64 `json:"descriptive"`
}

// PaperItem is a snapshot of a question inside a paper.
type PaperItem struct {
	ID                string          `json:"id"`
	QuestionID        string          `json:"questionId"`
	QuestionVersionNo int             `json:"questionVersionNo"`
	Section           string          `json:"section"`
	Position          int             `json:"position"`
	Type              string          `json:"type"`
	Stem              string          `json:"stem"`
	Language          string          `json:"language"`
	Options           []domain.Option `json:"options,omitempty"`
	ModelAnswer       string          `json:"modelAnswer,omitempty"`
	Explanation       string          `json:"explanation,omitempty"`
	Notes             string          `json:"notes,omitempty"`
	Marks             float64         `json:"marks"`
	NegativeMark      float64         `json:"negativeMark"`
	Difficulty        int             `json:"difficulty"`
	IsPinned          bool            `json:"isPinned"`
	IsEdited          bool            `json:"isEdited"`
	AnswerLines       int             `json:"answerLines"`
	ScoringMode       string          `json:"scoringMode,omitempty"`
}

// RoomRef links a paper to its online sessions (LIB-02).
type RoomRef struct {
	ID     string `json:"id"`
	Code   string `json:"code"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

// PaperView is a paper in the library or editor.
type PaperView struct {
	StaffAccess
	ID                   string          `json:"id"`
	PublicID             string          `json:"publicId"`
	Title                string          `json:"title"`
	Details              PaperDetails    `json:"details"`
	TemplateID           string          `json:"templateId"`
	SelectionMode        string          `json:"selectionMode"`
	Config               json.RawMessage `json:"config,omitempty"`
	Seed                 int64           `json:"seed"`
	Status               string          `json:"status"`
	Revision             int             `json:"revision"`
	ParentPaperID        *string         `json:"parentPaperId,omitempty"`
	TotalMarks           float64         `json:"totalMarks"`
	NegativeMarkOverride *float64        `json:"negativeMarkOverride,omitempty"`
	MCQCount             int             `json:"mcqCount"`
	DescriptiveCount     int             `json:"descriptiveCount"`
	Level                int             `json:"level,omitempty"`
	GenerationNotes      []string        `json:"generationNotes"`
	KeptAt               *string         `json:"keptAt,omitempty"`
	FinalisedAt          *string         `json:"finalisedAt,omitempty"`
	CreatedAt            string          `json:"createdAt"`
	CreatedBy            string          `json:"createdBy"`
	CreatedByName        string          `json:"createdByName,omitempty"`
	UpdatedAt            string          `json:"updatedAt"`
	Version              int             `json:"version"`
	Items                []PaperItem     `json:"items,omitempty"`
	Sets                 []string        `json:"sets"`
	Rooms                []RoomRef       `json:"rooms"`
	ExportCount          int             `json:"exportCount"`
}

type setOrder struct {
	MCQ         []string         `json:"mcq"`
	Descriptive []string         `json:"descriptive"`
	Options     map[string][]int `json:"options"`
}

func paperFromRow(r store.Row) PaperView {
	p := PaperView{ID: r.Str("id"), PublicID: r.Str("public_id"), Title: r.Str("title"), TemplateID: r.Str("template_id"),
		SelectionMode: r.Str("selection_mode"), Config: r.RawJSON("config_json"), Seed: int64(r.Float("seed")), Status: r.Str("status"),
		Revision: r.Int("revision"), ParentPaperID: r.NStr("parent_paper_id"), TotalMarks: r.Float("total_marks"), NegativeMarkOverride: r.NFloat("negative_mark_override"),
		MCQCount: r.Int("mcq_count"), DescriptiveCount: r.Int("descriptive_count"), KeptAt: r.NStr("kept_at"),
		FinalisedAt: r.NStr("finalised_at"), CreatedAt: r.Str("created_at"), CreatedBy: r.Str("created_by"),
		CreatedByName: r.Str("created_by_name"), UpdatedAt: r.Str("updated_at"), Version: r.Int("version"),
		GenerationNotes: []string{}, Sets: []string{}, Rooms: []RoomRef{}}
	_ = r.JSON("details_json", &p.Details)
	if n := r.Str("generation_notes"); n != "" {
		_ = json.Unmarshal([]byte(n), &p.GenerationNotes)
	}
	var cfg GenerateInput
	if json.Unmarshal(p.Config, &cfg) == nil && cfg.DifficultyMode != "custom" {
		p.Level = cfg.Level
	}
	return p
}

func itemFromRow(r store.Row) PaperItem {
	it := PaperItem{ID: r.Str("id"), QuestionID: r.Str("question_id"), QuestionVersionNo: r.Int("question_version_no"),
		Section: r.Str("section"), Position: r.Int("position"), Type: r.Str("type"), Stem: r.Str("stem"), Language: r.Str("language"),
		ModelAnswer: r.Str("model_answer"), Explanation: r.Str("explanation"), Notes: r.Str("notes"), Marks: r.Float("marks"), NegativeMark: r.Float("negative_mark"),
		Difficulty: r.Int("difficulty"), IsPinned: r.Bool("is_pinned"), IsEdited: r.Bool("is_edited"), AnswerLines: r.Int("answer_lines"), ScoringMode: r.Str("q_scoring")}
	_ = r.JSON("options_json", &it.Options)
	return it
}

func newSeed() int64 { return int64(rand.Uint64() >> 12) } // fits a JS number and SQLite INTEGER exactly

// GeneratePaper creates a paper in auto, manual or mixed mode and saves it in the library (spec 4, 14).
func (s *Service) GeneratePaper(ctx context.Context, a *Actor, in GenerateInput) (*PaperView, error) {
	if err := normaliseGenerate(&in); err != nil {
		return nil, err
	}
	if in.TemplateID == "" {
		id, err := s.personalTemplateID(ctx, a)
		if err != nil {
			return nil, err
		}
		in.TemplateID = id
	}
	tpl, err := s.loadTemplate(ctx, in.TemplateID)
	if err != nil {
		return nil, err
	}
	in.TemplateID = tpl.Str("id")
	tplSettings := templateFromRow(tpl).Settings
	settings, err := s.LoadSettings(ctx)
	if err != nil {
		return nil, err
	}
	if in.Seed == 0 {
		in.Seed = newSeed()
	}
	rng := generator.NewRand(in.Seed)

	pinned, err := s.questionsByIDs(ctx, in.PinnedQuestionIDs)
	if err != nil {
		return nil, err
	}
	var pinnedMCQ, pinnedDesc []QuestionView
	pinnedSet := map[string]bool{}
	for _, id := range in.PinnedQuestionIDs {
		q, ok := pinned[id]
		if !ok {
			return nil, domain.ErrInvalid("pinnedQuestionIds", "A selected question no longer exists or was deleted")
		}
		if len(in.Filters.Languages) > 0 && !slices.Contains(in.Filters.Languages, q.Language) {
			return nil, domain.ErrInvalid("pinnedQuestionIds", "A selected question does not match the language filter")
		}
		if pinnedSet[id] {
			continue
		}
		pinnedSet[id] = true
		if domain.IsMCQ(q.Type) {
			pinnedMCQ = append(pinnedMCQ, q)
		} else {
			pinnedDesc = append(pinnedDesc, q)
		}
	}

	var notes []string
	pickedMCQ, pickedDesc := []string{}, []string{}
	if in.SelectionMode != "manual" {
		if len(pinnedMCQ) > in.MCQCount || len(pinnedDesc) > in.DescriptiveCount {
			return nil, domain.ErrInvalid("pinnedQuestionIds", "More questions are pinned than the requested counts")
		}
		var shortfalls []*generator.Shortfall
		for _, spec := range []struct {
			group  string
			label  string
			count  int
			custom map[string]int
			pins   []QuestionView
			out    *[]string
		}{
			{"mcq", "MCQs", in.MCQCount, in.Custom.MCQ, pinnedMCQ, &pickedMCQ},
			{"descriptive", "descriptive questions", in.DescriptiveCount, in.Custom.Descriptive, pinnedDesc, &pickedDesc},
		} {
			if spec.count == 0 {
				continue
			}
			req := generator.Request{TypeLabel: spec.label, Count: spec.count}
			if in.DifficultyMode == "custom" {
				for d := 1; d <= 5; d++ {
					req.Targets[d-1] = spec.custom[strconv.Itoa(d)]
				}
			} else {
				req.Targets = generator.Distribute(spec.count, settings.DifficultyTable[in.Level])
			}
			for _, p := range spec.pins {
				req.Pinned[p.Difficulty-1]++
			}
			cands, err := s.candidates(ctx, spec.group, in.Filters, in.ExcludeUsedWithinDays, pinnedSet)
			if err != nil {
				return nil, err
			}
			req.Candidates = cands
			res, sf := generator.Select(req, rng)
			if sf != nil {
				shortfalls = append(shortfalls, sf)
				continue
			}
			notes = append(notes, res.Notes...)
			for _, p := range res.Picked {
				*spec.out = append(*spec.out, p.ID)
			}
		}
		if len(shortfalls) > 0 {
			return nil, domain.ErrInsufficient(shortfalls)
		}
	}
	pickedQ, err := s.questionsByIDs(ctx, append(append([]string{}, pickedMCQ...), pickedDesc...))
	if err != nil {
		return nil, err
	}
	mcq := append([]QuestionView{}, pinnedMCQ...)
	for _, id := range pickedMCQ {
		mcq = append(mcq, pickedQ[id])
	}
	desc := append([]QuestionView{}, pinnedDesc...)
	for _, id := range pickedDesc {
		desc = append(desc, pickedQ[id])
	}
	orderQuestions(mcq, in.Order, rng)
	orderQuestions(desc, in.Order, rng)
	if len(mcq)+len(desc) == 0 {
		return nil, domain.ErrInvalid("mcqCount", "The paper needs at least one question")
	}

	id := platform.NewID()
	publicID, err := s.nextPublicID(ctx)
	if err != nil {
		return nil, err
	}
	now := s.nowS()
	var items []PaperItem
	for section, list := range map[string][]QuestionView{"mcq": mcq, "descriptive": desc} {
		for i, q := range list {
			it := PaperItem{ID: platform.NewID(), QuestionID: q.ID, QuestionVersionNo: q.Version, Section: section, Position: i + 1,
				Type: q.Type, Stem: q.Stem, Language: q.Language, Options: q.Options, ModelAnswer: q.ModelAnswer, Explanation: q.Explanation, Notes: q.Notes,
				Marks: q.Marks, NegativeMark: paperDeduction(q, in.NegativeMarkOverride), Difficulty: q.Difficulty, IsPinned: pinnedSet[q.ID]}
			if in.MarksOverride != nil {
				if section == "mcq" && in.MarksOverride.MCQ > 0 {
					it.Marks = in.MarksOverride.MCQ
				}
				if section == "descriptive" && in.MarksOverride.Descriptive > 0 {
					it.Marks = in.MarksOverride.Descriptive
				}
			}
			if section == "descriptive" {
				it.AnswerLines = tplSettings.AnswerLines
			}
			items = append(items, it)
		}
	}
	sortItems(items)
	total, nm, nd := totals(items)
	cfg := store.MustJSON(in)
	stmts := []store.Stmt{store.S(`INSERT INTO papers(id, public_id, title, details_json, template_id, selection_mode, config_json, seed, status,
		total_marks, mcq_count, descriptive_count, generation_notes, created_at, created_by, updated_at, updated_by, negative_mark_override)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, publicID, strings.TrimSpace(in.Details.Title),
		store.MustJSON(in.Details), in.TemplateID, in.SelectionMode, cfg, in.Seed, total, nm, nd, store.MustJSON(nonNil(notes)), now, a.UserID, now, a.UserID, in.NegativeMarkOverride)}
	for _, it := range items {
		stmts = append(stmts, s.insertItemStmt(id, it))
	}
	stmts = append(stmts, s.setStmts(id, in.Seed, 1, in.Sets, in.ShuffleOptions, items)...)
	stmts = append(stmts, s.audit(a, "papers.generate", "paper", id, nil, map[string]any{"publicId": publicID, "mode": in.SelectionMode,
		"mcq": nm, "descriptive": nd, "seed": in.Seed}))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, id)
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func normaliseGenerate(in *GenerateInput) error {
	var fe []domain.FieldError
	if in.MarksOverride != nil && (in.MarksOverride.MCQ < 0 || in.MarksOverride.Descriptive < 0) {
		fe = append(fe, domain.FieldError{Field: "marksOverride", Message: "Marks per question cannot be negative"})
	}
	if in.NegativeMarkOverride != nil {
		if !validDeduction(*in.NegativeMarkOverride) {
			fe = append(fe, domain.FieldError{Field: "negativeMarkOverride", Message: "Deduction must be between 0 and 100"})
		} else {
			n := domain.Round2(*in.NegativeMarkOverride)
			in.NegativeMarkOverride = &n
		}
	}
	switch in.SelectionMode {
	case "auto", "manual", "mixed":
	default:
		fe = append(fe, domain.FieldError{Field: "selectionMode", Message: "Choose automatic, manual or mixed"})
	}
	if strings.TrimSpace(in.Details.Title) == "" {
		fe = append(fe, domain.FieldError{Field: "details.title", Message: "Title is required"})
	}
	if in.Sets == 0 {
		in.Sets = 1
	}
	if in.Sets < 1 || in.Sets > 5 {
		fe = append(fe, domain.FieldError{Field: "sets", Message: "1 to 5 sets"})
	}
	if in.MCQCount < 0 || in.DescriptiveCount < 0 || in.MCQCount > 500 || in.DescriptiveCount > 200 {
		fe = append(fe, domain.FieldError{Field: "mcqCount", Message: "Counts must be between 0 and 500"})
	}
	if in.SelectionMode == "manual" {
		if len(in.PinnedQuestionIDs) == 0 {
			fe = append(fe, domain.FieldError{Field: "pinnedQuestionIds", Message: "Pick at least one question"})
		}
		if in.Order == "" {
			in.Order = "as_picked"
		}
	} else if in.MCQCount+in.DescriptiveCount == 0 {
		fe = append(fe, domain.FieldError{Field: "mcqCount", Message: "At least one of the two counts must be above 0"})
	}
	if in.DifficultyMode == "custom" {
		for _, pair := range []struct {
			m     map[string]int
			count int
			name  string
		}{{in.Custom.MCQ, in.MCQCount, "custom.mcq"}, {in.Custom.Descriptive, in.DescriptiveCount, "custom.descriptive"}} {
			sum := 0
			for _, v := range pair.m {
				sum += v
			}
			if sum != pair.count && in.SelectionMode != "manual" {
				fe = append(fe, domain.FieldError{Field: pair.name, Message: fmt.Sprintf("Counts per difficulty must add up to %d", pair.count)})
			}
		}
	} else {
		in.DifficultyMode = "level"
		if in.Level < 1 || in.Level > 5 {
			in.Level = 3
		}
	}
	if in.Order == "" {
		in.Order = "difficulty"
	}
	if len(in.PinnedQuestionIDs) > 500 {
		fe = append(fe, domain.FieldError{Field: "pinnedQuestionIds", Message: "At most 500 questions"})
	}
	if len(fe) > 0 {
		return domain.ErrValidation(fe)
	}
	return nil
}

func orderQuestions(qs []QuestionView, order string, rng *rand.Rand) {
	switch order {
	case "random":
		rng.Shuffle(len(qs), func(i, j int) { qs[i], qs[j] = qs[j], qs[i] })
	case "as_picked":
	default:
		sort.SliceStable(qs, func(i, j int) bool {
			if qs[i].Difficulty != qs[j].Difficulty {
				return qs[i].Difficulty < qs[j].Difficulty
			}
			return topicKey(qs[i]) < topicKey(qs[j])
		})
	}
}

func topicKey(q QuestionView) string {
	if q.TopicName != nil {
		return strings.ToLower(*q.TopicName)
	}
	return "~"
}

func sortItems(items []PaperItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Section != items[j].Section {
			return items[i].Section == "mcq"
		}
		return items[i].Position < items[j].Position
	})
}

func totals(items []PaperItem) (float64, int, int) {
	var t float64
	m, d := 0, 0
	for _, it := range items {
		t += it.Marks
		if it.Section == "mcq" {
			m++
		} else {
			d++
		}
	}
	return domain.Round2(t), m, d
}

// candidates loads candidate ids per difficulty (ids only, not full rows; spec 14.3 step 2).
func (s *Service) candidates(ctx context.Context, group string, f GenFilters, days int, exclude map[string]bool) ([generator.Levels][]generator.Candidate, error) {
	var out [generator.Levels][]generator.Candidate
	cond, args := candidateWhere(f, s.usedSince(days))
	types := groupTypes(group)
	rows, err := s.DB.Query(ctx, "SELECT q.id, q.difficulty, q.usage_count FROM questions q WHERE "+cond+
		" AND q.type IN ("+store.Placeholders(len(types))+")", append(args, store.Anys(types)...)...)
	if err != nil {
		return out, err
	}
	for _, r := range rows {
		d := r.Int("difficulty")
		if d < 1 || d > 5 || exclude[r.Str("id")] {
			continue
		}
		out[d-1] = append(out[d-1], generator.Candidate{ID: r.Str("id"), Usage: r.Int("usage_count")})
	}
	return out, nil
}

func (s *Service) questionsByIDs(ctx context.Context, ids []string) (map[string]QuestionView, error) {
	out := map[string]QuestionView{}
	for _, chunk := range store.Chunks(ids, store.MaxParams) {
		rows, err := s.DB.Query(ctx, questionSelect+" WHERE q.deleted_at IS NULL AND q.id IN ("+store.Placeholders(len(chunk))+")", store.Anys(chunk)...)
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			q := questionFromRow(r)
			out[q.ID] = q
		}
	}
	return out, nil
}

func validDeduction(n float64) bool { return n >= 0 && n <= 100 }

func paperDeduction(q QuestionView, override *float64) float64 {
	if !domain.IsMCQ(q.Type) {
		return 0
	}
	if override != nil {
		return *override
	}
	return q.NegativeMark
}

func (s *Service) insertItemStmt(paperID string, it PaperItem) store.Stmt {
	now := s.nowS()
	var opts any
	if domain.IsMCQ(it.Type) {
		opts = store.MustJSON(it.Options)
	}
	return store.S(`INSERT INTO paper_items(id, paper_id, question_id, question_version_no, section, position, type, stem, options_json,
		model_answer, explanation, notes, marks, difficulty, is_pinned, is_edited, answer_lines, created_at, updated_at, negative_mark, language)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, it.ID, paperID, it.QuestionID, it.QuestionVersionNo,
		it.Section, it.Position, it.Type, it.Stem, opts, strPtr(it.ModelAnswer), strPtr(it.Explanation), strPtr(it.Notes), it.Marks,
		it.Difficulty, it.IsPinned, it.IsEdited, it.AnswerLines, now, now, it.NegativeMark, it.Language)
}

// setStmts (re)builds set orders: A keeps the paper order, B-E shuffle questions within sections
// and, if enabled, options. Deterministic from seed and revision of the item list.
func (s *Service) setStmts(paperID string, seed int64, salt int, sets int, shuffleOptions bool, items []PaperItem) []store.Stmt {
	var stmts []store.Stmt
	codes := []string{"A", "B", "C", "D", "E"}
	now := s.nowS()
	for i := 0; i < sets && i < len(codes); i++ {
		o := setOrder{MCQ: []string{}, Descriptive: []string{}, Options: map[string][]int{}}
		rng := generator.NewRand(seed + int64(i*7919+salt))
		var mcq, desc []PaperItem
		for _, it := range items {
			if it.Section == "mcq" {
				mcq = append(mcq, it)
			} else {
				desc = append(desc, it)
			}
		}
		if i > 0 {
			rng.Shuffle(len(mcq), func(a, b int) { mcq[a], mcq[b] = mcq[b], mcq[a] })
			rng.Shuffle(len(desc), func(a, b int) { desc[a], desc[b] = desc[b], desc[a] })
		}
		for _, it := range mcq {
			o.MCQ = append(o.MCQ, it.ID)
			perm := make([]int, len(it.Options))
			for k := range perm {
				perm[k] = k
			}
			if i > 0 && shuffleOptions {
				perm = generator.Permutation(len(it.Options), rng)
			}
			o.Options[it.ID] = perm
		}
		for _, it := range desc {
			o.Descriptive = append(o.Descriptive, it.ID)
		}
		stmts = append(stmts, store.S(`INSERT INTO paper_sets(id, paper_id, set_code, order_json, created_at) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(paper_id, set_code) DO UPDATE SET order_json = excluded.order_json`, platform.NewID(), paperID, codes[i], store.MustJSON(o), now))
	}
	return stmts
}

// ---------- Library ----------

const paperSelect = `SELECT p.*, u.full_name AS created_by_name FROM papers p LEFT JOIN users u ON u.id = p.created_by`

func (s *Service) loadPaper(ctx context.Context, a *Actor, id string) (PaperView, error) {
	r, err := s.DB.One(ctx, paperSelect+" WHERE p.id = ? AND p.deleted_at IS NULL", id)
	if err != nil {
		return PaperView{}, err
	}
	if r == nil {
		return PaperView{}, domain.ErrNotFound("Paper")
	}
	p := paperFromRow(r)
	access, allowed, err := s.staffAccess(ctx, a, "papers", id, p.CreatedBy)
	if err != nil {
		return PaperView{}, err
	}
	if !allowed {
		return PaperView{}, domain.ErrNotFound("Paper")
	}
	p.StaffAccess = access
	return p, nil
}

func (s *Service) loadPaperForEdit(ctx context.Context, a *Actor, id string) (PaperView, error) {
	p, err := s.loadPaper(ctx, a, id)
	if err == nil && !p.CanEdit {
		err = domain.ErrForbidden("You do not have edit access to this paper")
	}
	return p, err
}

func (s *Service) paperItems(ctx context.Context, paperID string) ([]PaperItem, error) {
	rows, err := s.DB.Query(ctx, `SELECT pi.*, q.scoring_mode AS q_scoring FROM paper_items pi LEFT JOIN questions q ON q.id = pi.question_id
		WHERE pi.paper_id = ? AND pi.deleted_at IS NULL ORDER BY pi.section DESC, pi.position`, paperID)
	if err != nil {
		return nil, err
	}
	items := []PaperItem{}
	for _, r := range rows {
		items = append(items, itemFromRow(r))
	}
	sortItems(items)
	return items, nil
}

// GetPaper returns a paper with items, sets, rooms and export count.
func (s *Service) GetPaper(ctx context.Context, a *Actor, id string) (*PaperView, error) {
	p, err := s.loadPaper(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if p.Items, err = s.paperItems(ctx, id); err != nil {
		return nil, err
	}
	sets, err := s.DB.Query(ctx, "SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY set_code", id)
	if err != nil {
		return nil, err
	}
	for _, r := range sets {
		p.Sets = append(p.Sets, r.Str("set_code"))
	}
	if err := s.attachRooms(ctx, a, []*PaperView{&p}); err != nil {
		return nil, err
	}
	if r, err := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM exports WHERE paper_id = ?", id); err == nil && r != nil {
		p.ExportCount = r.Int("n")
	}
	return &p, nil
}

func (s *Service) attachRooms(ctx context.Context, a *Actor, ps []*PaperView) error {
	if len(ps) == 0 {
		return nil
	}
	idx := map[string]*PaperView{}
	var ids []string
	for _, p := range ps {
		idx[p.ID] = p
		ids = append(ids, p.ID)
	}
	for _, chunk := range store.Chunks(ids, store.MaxParams-4) {
		cond := "r.deleted_at IS NULL AND r.paper_id IN (" + store.Placeholders(len(chunk)) + ")"
		args := store.Anys(chunk)
		if !a.Can(domain.PermRoomsManageAll) {
			shared, shareArgs := sharedWhere("rooms", "r.id", a)
			cond += " AND (r.created_by = ? OR " + shared + ")"
			args = append(append(args, a.UserID), shareArgs...)
		}
		rows, err := s.DB.Query(ctx, "SELECT r.id, r.paper_id, r.code, r.title, r.status FROM rooms r WHERE "+cond+" ORDER BY r.created_at DESC", args...)
		if err != nil {
			return err
		}
		for _, r := range rows {
			p := idx[r.Str("paper_id")]
			p.Rooms = append(p.Rooms, RoomRef{ID: r.Str("id"), Code: r.Str("code"), Title: r.Str("title"), Status: r.Str("status")})
		}
	}
	return nil
}

// PaperFilter filters the library (LIB-07).
type PaperFilter struct {
	Q          string
	Status     string
	CreatedBy  string
	From, To   string
	HasSession string // yes | no
	SubjectID  string
	Languages  []string
	Cursor     string
	Limit      int
}

// ListPapers returns the Question Papers library. Setters see their own papers.
func (s *Service) ListPapers(ctx context.Context, a *Actor, f PaperFilter) (Page[PaperView], error) {
	where := []string{"p.deleted_at IS NULL"}
	var args []any
	if !a.Can(domain.PermPapersViewAll) {
		shared, shareArgs := sharedWhere("papers", "p.id", a)
		where, args = append(where, "(p.created_by = ? OR "+shared+")"), append(append(args, a.UserID), shareArgs...)
	}
	if f.CreatedBy != "" {
		where, args = append(where, "p.created_by = ?"), append(args, f.CreatedBy)
	}
	if f.Status != "" {
		where, args = append(where, "p.status = ?"), append(args, f.Status)
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		where, args = append(where, "(p.public_id LIKE ? OR p.title LIKE ?)"), append(args, "%"+q+"%", "%"+q+"%")
	}
	if f.From != "" {
		where, args = append(where, "p.created_at >= ?"), append(args, f.From)
	}
	if f.To != "" {
		where, args = append(where, "p.created_at <= ?"), append(args, f.To+"T23:59:59.999Z")
	}
	if f.HasSession == "yes" || f.HasSession == "no" {
		session := "EXISTS (SELECT 1 FROM rooms r WHERE r.paper_id = p.id AND r.deleted_at IS NULL"
		if !a.Can(domain.PermRoomsManageAll) {
			shared, shareArgs := sharedWhere("rooms", "r.id", a)
			session += " AND (r.created_by = ? OR " + shared + ")"
			args = append(append(args, a.UserID), shareArgs...)
		}
		if f.HasSession == "no" {
			session = "NOT " + session
		}
		where = append(where, session+")")
	}
	if f.SubjectID != "" {
		where, args = append(where, `EXISTS (SELECT 1 FROM paper_items pi JOIN question_subjects x ON x.question_id = pi.question_id
			WHERE pi.paper_id = p.id AND pi.deleted_at IS NULL AND x.subject_id = ?)`), append(args, f.SubjectID)
	}
	if len(f.Languages) > 0 {
		where, args = append(where, `EXISTS (SELECT 1 FROM paper_items pi WHERE pi.paper_id = p.id AND pi.deleted_at IS NULL
			AND pi.language IN (SELECT value FROM json_each(?)))`), append(args, store.MustJSON(f.Languages))
	}
	limit := clampLimit(f.Limit)
	offset, _ := strconv.Atoi(f.Cursor)
	cond := strings.Join(where, " AND ")
	count, err := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM papers p WHERE "+cond, args...)
	if err != nil {
		return Page[PaperView]{}, err
	}
	rows, err := s.DB.Query(ctx, paperSelect+" WHERE "+cond+" ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?",
		append(args, limit+1, offset)...)
	if err != nil {
		return Page[PaperView]{}, err
	}
	total := count.Int("n")
	page := Page[PaperView]{Items: []PaperView{}, Total: &total}
	for i, r := range rows {
		if i == limit {
			page.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		p := paperFromRow(r)
		p.StaffAccess, _, err = s.staffAccess(ctx, a, "papers", p.ID, p.CreatedBy)
		if err != nil {
			return Page[PaperView]{}, err
		}
		p.Config = nil
		page.Items = append(page.Items, p)
	}
	ptrs := make([]*PaperView, len(page.Items))
	for i := range page.Items {
		ptrs[i] = &page.Items[i]
	}
	return page, s.attachRooms(ctx, a, ptrs)
}

// incrementUsage counts usage once, when a draft is first kept or finalised (spec 14.3).
func (s *Service) incrementUsage(paperID string) store.Stmt {
	return store.S(`UPDATE questions SET usage_count = usage_count + 1, last_used_at = ? WHERE id IN
		(SELECT question_id FROM paper_items WHERE paper_id = ? AND deleted_at IS NULL)`, s.nowS(), paperID)
}

// KeepPaper marks a draft as kept (LIB-04).
func (s *Service) KeepPaper(ctx context.Context, a *Actor, id string) (*PaperView, error) {
	p, err := s.loadPaperForEdit(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if p.Status != "draft" {
		return s.GetPaper(ctx, a, id)
	}
	now := s.nowS()
	if err := s.DB.Batch(ctx, store.S("UPDATE papers SET status = 'kept', kept_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND status = 'draft'", now, now, a.UserID, id),
		s.incrementUsage(id), s.audit(a, "papers.keep", "paper", id, nil, nil)); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, id)
}

// FinalisePaper locks the paper (ED-07).
func (s *Service) FinalisePaper(ctx context.Context, a *Actor, id string) (*PaperView, error) {
	p, err := s.loadPaperForEdit(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if p.Status == "finalised" {
		return s.GetPaper(ctx, a, id)
	}
	stmts := s.finaliseStmts(a, p)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, id)
}

func (s *Service) finaliseStmts(a *Actor, p PaperView) []store.Stmt {
	now := s.nowS()
	stmts := []store.Stmt{store.S(`UPDATE papers SET status = 'finalised', finalised_at = ?, finalised_by = ?, kept_at = COALESCE(kept_at, ?),
		updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?`, now, a.UserID, now, now, a.UserID, p.ID)}
	if p.Status == "draft" {
		stmts = append(stmts, s.incrementUsage(p.ID))
	}
	return append(stmts, s.audit(a, "papers.finalise", "paper", p.ID, nil, nil))
}

// DeletePaper soft-deletes a paper unless an open or scheduled session uses it (LIB-04).
func (s *Service) DeletePaper(ctx context.Context, a *Actor, id string) error {
	p, err := s.loadPaper(ctx, a, id)
	if err != nil {
		return err
	}
	if !p.CanShare {
		return domain.ErrForbidden("Only the owner or an administrator can delete this paper")
	}
	r, err := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM rooms WHERE paper_id = ? AND deleted_at IS NULL AND status IN ('draft','scheduled','open')", id)
	if err != nil {
		return err
	}
	if r.Int("n") > 0 {
		return domain.ErrConflict("Close or delete the online sessions of this paper first")
	}
	return s.DB.Batch(ctx, store.S("UPDATE papers SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "papers.delete", "paper", id, map[string]string{"publicId": p.PublicID}, nil))
}

// ---------- Editing (spec 4.3) ----------

func (s *Service) editablePaper(ctx context.Context, a *Actor, id string) (PaperView, []PaperItem, error) {
	p, err := s.loadPaperForEdit(ctx, a, id)
	if err != nil {
		return p, nil, err
	}
	if p.Status == "finalised" {
		return p, nil, domain.ErrConflict("This paper is finalised. Create a new revision to edit it.")
	}
	items, err := s.paperItems(ctx, id)
	return p, items, err
}

// afterItemsChanged recomputes totals, positions and set orders in the same batch.
func (s *Service) afterItemsChanged(a *Actor, p PaperView, items []PaperItem, action string, detail any) []store.Stmt {
	sortItems(items)
	pos := map[string]int{}
	var stmts []store.Stmt
	for _, it := range items {
		pos[it.Section]++
		if it.Position != pos[it.Section] {
			stmts = append(stmts, store.S("UPDATE paper_items SET position = ?, updated_at = ? WHERE id = ?", pos[it.Section], s.nowS(), it.ID))
		}
	}
	t, m, d := totals(items)
	var cfg GenerateInput
	_ = json.Unmarshal(p.Config, &cfg)
	if cfg.Sets == 0 {
		cfg.Sets = 1
	}
	stmts = append(stmts, store.S("UPDATE papers SET total_marks = ?, mcq_count = ?, descriptive_count = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?",
		t, m, d, s.nowS(), a.UserID, p.ID))
	stmts = append(stmts, s.setStmts(p.ID, p.Seed, p.Version+1, cfg.Sets, cfg.ShuffleOptions, items)...)
	return append(stmts, s.audit(a, action, "paper", p.ID, nil, detail))
}

// ItemPatch edits one item for this paper only (ED-02).
type ItemPatch struct {
	Stem           *string          `json:"stem"`
	Language       *string          `json:"language"`
	Options        *[]domain.Option `json:"options"`
	ModelAnswer    *string          `json:"modelAnswer"`
	Explanation    *string          `json:"explanation"`
	Notes          *string          `json:"notes"`
	Marks          *float64         `json:"marks"`
	AnswerLines    *int             `json:"answerLines"`
	AlsoUpdateBank bool             `json:"alsoUpdateBank"`
}

// UpdatePaperItem edits a snapshot; with AlsoUpdateBank the bank question is edited too.
func (s *Service) UpdatePaperItem(ctx context.Context, a *Actor, paperID, itemID string, in ItemPatch) (*PaperView, error) {
	p, items, err := s.editablePaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	var it *PaperItem
	for i := range items {
		if items[i].ID == itemID {
			it = &items[i]
		}
	}
	if it == nil {
		return nil, domain.ErrNotFound("Item")
	}
	if in.Stem != nil {
		it.Stem = strings.TrimSpace(*in.Stem)
	}
	if in.Options != nil && domain.IsMCQ(it.Type) {
		it.Options = *in.Options
	}
	if in.ModelAnswer != nil {
		it.ModelAnswer = *in.ModelAnswer
	}
	if in.Explanation != nil {
		it.Explanation = *in.Explanation
	}
	if in.Notes != nil {
		it.Notes = *in.Notes
	}
	if in.Marks != nil {
		it.Marks = *in.Marks
	}
	if in.AnswerLines != nil && *in.AnswerLines >= 0 && *in.AnswerLines <= 30 {
		it.AnswerLines = *in.AnswerLines
	}
	if in.Language != nil {
		it.Language = *in.Language
	}
	qi := QuestionInput{Type: it.Type, Stem: it.Stem, Language: it.Language, Options: it.Options, ModelAnswer: it.ModelAnswer, Explanation: it.Explanation,
		Notes: it.Notes, Marks: it.Marks, Difficulty: it.Difficulty}
	vq, err := validateInput(qi)
	if err != nil {
		return nil, err
	}
	it.Type = vq.Type
	it.Language = vq.Language
	if in.AlsoUpdateBank {
		cur, err := s.loadQuestion(ctx, it.QuestionID, false)
		if err != nil {
			return nil, err
		}
		bank := snapshotOf(*cur)
		bank.Language = it.Language
		bank.Stem, bank.Options, bank.ModelAnswer, bank.Explanation, bank.Notes, bank.Marks = it.Stem, it.Options, it.ModelAnswer, it.Explanation, it.Notes, it.Marks
		updated, err := s.UpdateQuestion(ctx, a, it.QuestionID, bank, false)
		if err != nil {
			return nil, err
		}
		it.QuestionVersionNo = updated.Version
	}
	var opts any
	if domain.IsMCQ(it.Type) {
		opts = store.MustJSON(it.Options)
	}
	stmts := []store.Stmt{store.S(`UPDATE paper_items SET stem = ?, type = ?, options_json = ?, model_answer = ?, explanation = ?, notes = ?, marks = ?,
		answer_lines = ?, is_edited = 1, question_version_no = ?, updated_at = ?, language = ? WHERE id = ?`, it.Stem, it.Type, opts, strPtr(it.ModelAnswer),
		strPtr(it.Explanation), strPtr(it.Notes), it.Marks, it.AnswerLines, it.QuestionVersionNo, s.nowS(), it.Language, it.ID)}
	stmts = append(stmts, s.afterItemsChanged(a, p, items, "papers.edit", map[string]string{"item": itemID})...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, paperID)
}

// AddItemsInput adds bank questions to a paper (ED-05, GEN-07).
type AddItemsInput struct {
	QuestionIDs []string `json:"questionIds"`
}

// AddPaperItems appends questions from the bank to their sections.
func (s *Service) AddPaperItems(ctx context.Context, a *Actor, paperID string, in AddItemsInput) (*PaperView, error) {
	p, items, err := s.editablePaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	have := map[string]bool{}
	for _, it := range items {
		have[it.QuestionID] = true
	}
	qs, err := s.questionsByIDs(ctx, in.QuestionIDs)
	if err != nil {
		return nil, err
	}
	tpl, _ := s.loadTemplate(ctx, p.TemplateID)
	lines := 4
	if tpl != nil {
		lines = templateFromRow(tpl).Settings.AnswerLines
	}
	var stmts []store.Stmt
	added := 0
	for _, id := range in.QuestionIDs {
		q, ok := qs[id]
		if !ok || have[id] {
			continue
		}
		have[id] = true
		it := PaperItem{ID: platform.NewID(), QuestionID: q.ID, QuestionVersionNo: q.Version, Section: domain.SectionOf(q.Type), Position: 10000 + added,
			Type: q.Type, Stem: q.Stem, Language: q.Language, Options: q.Options, ModelAnswer: q.ModelAnswer, Explanation: q.Explanation, Notes: q.Notes,
			Marks: q.Marks, NegativeMark: paperDeduction(q, p.NegativeMarkOverride), Difficulty: q.Difficulty, IsPinned: true}
		if it.Section == "descriptive" {
			it.AnswerLines = lines
		}
		items = append(items, it)
		stmts = append(stmts, s.insertItemStmt(paperID, it))
		added++
	}
	if added == 0 {
		return nil, domain.ErrInvalid("questionIds", "The selected questions are already in the paper or no longer exist")
	}
	stmts = append(stmts, s.afterItemsChanged(a, p, items, "papers.edit", map[string]int{"added": added})...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, paperID)
}

// RemovePaperItem removes a question from the paper (soft delete of the snapshot).
func (s *Service) RemovePaperItem(ctx context.Context, a *Actor, paperID, itemID string) (*PaperView, error) {
	p, items, err := s.editablePaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	var rest []PaperItem
	found := false
	for _, it := range items {
		if it.ID == itemID {
			found = true
			continue
		}
		rest = append(rest, it)
	}
	if !found {
		return nil, domain.ErrNotFound("Item")
	}
	if len(rest) == 0 {
		return nil, domain.ErrConflict("A paper needs at least one question")
	}
	stmts := []store.Stmt{store.S("UPDATE paper_items SET deleted_at = ?, deleted_by = ? WHERE id = ?", s.nowS(), a.UserID, itemID)}
	stmts = append(stmts, s.afterItemsChanged(a, p, rest, "papers.edit", map[string]string{"removed": itemID})...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, paperID)
}

// OrderInput reorders one section (ED-03).
type OrderInput struct {
	Section string   `json:"section"`
	ItemIDs []string `json:"itemIds"`
}

// ReorderPaper sets the order of a section.
func (s *Service) ReorderPaper(ctx context.Context, a *Actor, paperID string, in OrderInput) (*PaperView, error) {
	p, items, err := s.editablePaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	pos := map[string]int{}
	for i, id := range in.ItemIDs {
		pos[id] = i + 1
	}
	count := 0
	for i := range items {
		if items[i].Section != in.Section {
			continue
		}
		n, ok := pos[items[i].ID]
		if !ok {
			return nil, domain.ErrInvalid("itemIds", "Send every item of the section exactly once")
		}
		items[i].Position = n
		count++
	}
	if count != len(in.ItemIDs) {
		return nil, domain.ErrInvalid("itemIds", "Send every item of the section exactly once")
	}
	var stmts []store.Stmt
	for _, it := range items {
		if it.Section == in.Section {
			stmts = append(stmts, store.S("UPDATE paper_items SET position = ?, updated_at = ? WHERE id = ?", it.Position, s.nowS(), it.ID))
		}
	}
	stmts = append(stmts, s.afterItemsChanged(a, p, items, "papers.edit", map[string]string{"reordered": in.Section})...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, paperID)
}

// ReplaceInput replaces an item with a random similar question or a chosen one (ED-04).
type ReplaceInput struct {
	Mode       string `json:"mode"` // random | pick
	QuestionID string `json:"questionId"`
}

// ReplacePaperItem swaps one question while keeping its position.
func (s *Service) ReplacePaperItem(ctx context.Context, a *Actor, paperID, itemID string, in ReplaceInput) (*PaperView, error) {
	p, items, err := s.editablePaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	idx := -1
	used := map[string]bool{}
	for i, it := range items {
		used[it.QuestionID] = true
		if it.ID == itemID {
			idx = i
		}
	}
	if idx < 0 {
		return nil, domain.ErrNotFound("Item")
	}
	old := items[idx]
	var newQ *QuestionView
	if in.Mode == "pick" {
		if used[in.QuestionID] {
			return nil, domain.ErrConflict("That question is already in the paper")
		}
		qs, err := s.questionsByIDs(ctx, []string{in.QuestionID})
		if err != nil {
			return nil, err
		}
		q, ok := qs[in.QuestionID]
		if !ok || domain.SectionOf(q.Type) != old.Section {
			return nil, domain.ErrInvalid("questionId", "Pick an active question of the same type")
		}
		newQ = &q
	} else {
		types := groupTypes(old.Section)
		base := "SELECT q.id FROM questions q WHERE q.deleted_at IS NULL AND q.status = 'active' AND q.difficulty = ? AND q.type IN (" + store.Placeholders(len(types)) + ")"
		args := append([]any{old.Difficulty}, store.Anys(types)...)
		var ids []string
		{
			rows, err := s.DB.Query(ctx, base+" AND "+classificationMatch("topic", " IN (SELECT topic_id FROM question_topics WHERE question_id = ?)"), append(args, old.QuestionID)...)
			if err != nil {
				return nil, err
			}
			for _, r := range rows {
				if !used[r.Str("id")] {
					ids = append(ids, r.Str("id"))
				}
			}
		}
		if len(ids) == 0 {
			rows, err := s.DB.Query(ctx, base, args...)
			if err != nil {
				return nil, err
			}
			for _, r := range rows {
				if !used[r.Str("id")] {
					ids = append(ids, r.Str("id"))
				}
			}
		}
		if len(ids) == 0 {
			return nil, domain.ErrInsufficient(map[string]string{"message": fmt.Sprintf("No other active question of this type at difficulty %d", old.Difficulty)})
		}
		sort.Strings(ids)
		pick := ids[rand.IntN(len(ids))]
		qs, err := s.questionsByIDs(ctx, []string{pick})
		if err != nil {
			return nil, err
		}
		q := qs[pick]
		newQ = &q
	}
	it := PaperItem{ID: platform.NewID(), QuestionID: newQ.ID, QuestionVersionNo: newQ.Version, Section: old.Section, Position: old.Position,
		Type: newQ.Type, Stem: newQ.Stem, Language: newQ.Language, Options: newQ.Options, ModelAnswer: newQ.ModelAnswer, Explanation: newQ.Explanation, Notes: newQ.Notes,
		Marks: newQ.Marks, NegativeMark: paperDeduction(*newQ, p.NegativeMarkOverride), Difficulty: newQ.Difficulty, AnswerLines: old.AnswerLines, IsPinned: in.Mode == "pick"}
	if old.Marks != newQ.Marks {
		it.Marks = old.Marks // keep the paper's marks scheme stable
	}
	items[idx] = it
	stmts := []store.Stmt{store.S("UPDATE paper_items SET deleted_at = ?, deleted_by = ? WHERE id = ?", s.nowS(), a.UserID, itemID), s.insertItemStmt(paperID, it)}
	stmts = append(stmts, s.afterItemsChanged(a, p, items, "papers.edit", map[string]string{"replaced": itemID, "with": newQ.ID})...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, paperID)
}

// CopyPaper duplicates a paper (ED-08) or creates a new revision of a finalised paper (ED-07).
func (s *Service) CopyPaper(ctx context.Context, a *Actor, id string, revise bool) (*PaperView, error) {
	p, err := s.loadPaper(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if revise && !p.CanEdit {
		return nil, domain.ErrForbidden("You do not have edit access to this paper")
	}
	items, err := s.paperItems(ctx, id)
	if err != nil {
		return nil, err
	}
	var publicID string
	revision := 1
	title := p.Title
	parent := &p.ID
	if revise {
		if p.Status != "finalised" {
			return nil, domain.ErrConflict("Only finalised papers need a revision; edit this paper directly")
		}
		rootID := strings.SplitN(p.PublicID, "-R", 2)[0]
		r, err := s.DB.One(ctx, "SELECT MAX(revision) AS m FROM papers WHERE public_id = ? OR public_id LIKE ?", rootID, rootID+"-R%")
		if err != nil {
			return nil, err
		}
		revision = r.Int("m") + 1
		publicID = fmt.Sprintf("%s-R%d", rootID, revision)
	} else {
		if publicID, err = s.nextPublicID(ctx); err != nil {
			return nil, err
		}
		title = p.Title + " (copy)"
	}
	details := p.Details
	details.Title = title
	newID := platform.NewID()
	now := s.nowS()
	stmts := []store.Stmt{store.S(`INSERT INTO papers(id, public_id, title, details_json, template_id, selection_mode, config_json, seed, status, revision,
		parent_paper_id, total_marks, mcq_count, descriptive_count, generation_notes, created_at, created_by, updated_at, updated_by, negative_mark_override)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, newID, publicID, title, store.MustJSON(details), p.TemplateID,
		p.SelectionMode, string(p.Config), p.Seed, revision, parent, p.TotalMarks, p.MCQCount, p.DescriptiveCount, store.MustJSON(p.GenerationNotes),
		now, a.UserID, now, a.UserID, p.NegativeMarkOverride)}
	for i := range items {
		items[i].ID = platform.NewID()
		stmts = append(stmts, s.insertItemStmt(newID, items[i]))
	}
	var cfg GenerateInput
	_ = json.Unmarshal(p.Config, &cfg)
	if cfg.Sets == 0 {
		cfg.Sets = 1
	}
	stmts = append(stmts, s.setStmts(newID, p.Seed, 1, cfg.Sets, cfg.ShuffleOptions, items)...)
	action := "papers.duplicate"
	if revise {
		action = "papers.revise"
	}
	stmts = append(stmts, s.audit(a, action, "paper", newID, map[string]string{"from": p.PublicID}, map[string]string{"publicId": publicID}))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, newID)
}

// UpdatePaperDetails edits header details and template (drafts and kept papers).
func (s *Service) UpdatePaperDetails(ctx context.Context, a *Actor, id string, d PaperDetails, templateID string) (*PaperView, error) {
	p, _, err := s.editablePaper(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(d.Title) == "" {
		return nil, domain.ErrInvalid("title", "Title is required")
	}
	if templateID == "" {
		templateID = p.TemplateID
	}
	if _, err := s.loadTemplate(ctx, templateID); err != nil {
		return nil, err
	}
	if err := s.DB.Batch(ctx, store.S("UPDATE papers SET title = ?, details_json = ?, template_id = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?",
		strings.TrimSpace(d.Title), store.MustJSON(d), templateID, s.nowS(), a.UserID, id), s.audit(a, "papers.edit", "paper", id, p.Details, d)); err != nil {
		return nil, err
	}
	return s.GetPaper(ctx, a, id)
}
