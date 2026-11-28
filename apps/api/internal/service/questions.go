package service

import (
	"context"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/domain"
	"qpp/api/internal/excel"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// TagRef is a tag on a question.
type TagRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// QuestionView is a question as shown to staff (never sent to students).
type QuestionView struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	Stem          string          `json:"stem"`
	Language      string          `json:"language"`
	Options       []domain.Option `json:"options,omitempty"`
	ModelAnswer   string          `json:"modelAnswer,omitempty"`
	Explanation   string          `json:"explanation,omitempty"`
	Notes         string          `json:"notes,omitempty"`
	Marks         float64         `json:"marks"`
	NegativeMark  float64         `json:"negativeMark"`
	Difficulty    int             `json:"difficulty"`
	SubjectID     *string         `json:"subjectId"`
	SubjectName   *string         `json:"subjectName"`
	TopicID       *string         `json:"topicId"`
	TopicName     *string         `json:"topicName"`
	Subjects      []string        `json:"subjects"`
	Topics        []string        `json:"topics"`
	Tags          []TagRef        `json:"tags"`
	Untagged      bool            `json:"untagged"`
	Status        string          `json:"status"`
	ScoringMode   string          `json:"scoringMode"`
	Source        string          `json:"source,omitempty"`
	UsageCount    int             `json:"usageCount"`
	LastUsedAt    *string         `json:"lastUsedAt,omitempty"`
	ImportBatchID *string         `json:"importBatchId,omitempty"`
	CreatedAt     string          `json:"createdAt"`
	CreatedBy     string          `json:"createdBy"`
	CreatedByName string          `json:"createdByName,omitempty"`
	UpdatedAt     string          `json:"updatedAt"`
	DeletedAt     *string         `json:"deletedAt,omitempty"`
	DeletedBy     *string         `json:"deletedBy,omitempty"`
	Version       int             `json:"version"`
	UsedInPapers  *int            `json:"usedInPapers,omitempty"`
	Hash          string          `json:"-"`
}

const questionSelect = `SELECT q.*, s.name AS subject_name, t.name AS topic_name, u.full_name AS created_by_name,
	(SELECT json_group_array(s2.name ORDER BY lower(s2.name)) FROM question_subjects x JOIN subjects s2 ON s2.id = x.subject_id WHERE x.question_id = q.id) AS subjects_json,
	(SELECT json_group_array(COALESCE(s2.name || ' ', '') || '> ' || t2.name ORDER BY lower(t2.name), t2.id)
	 FROM question_topics x JOIN topics t2 ON t2.id = x.topic_id LEFT JOIN subjects s2 ON s2.id = t2.subject_id WHERE x.question_id = q.id) AS topics_json
	FROM questions q LEFT JOIN subjects s ON s.id = q.subject_id LEFT JOIN topics t ON t.id = q.topic_id
	LEFT JOIN users u ON u.id = q.created_by`

func questionFromRow(r store.Row) QuestionView {
	q := QuestionView{ID: r.Str("id"), Type: r.Str("type"), Stem: r.Str("stem"), Language: r.Str("language"), ModelAnswer: r.Str("model_answer"),
		Explanation: r.Str("explanation"), Notes: r.Str("notes"), Marks: r.Float("marks"), NegativeMark: r.Float("negative_mark"), Difficulty: r.Int("difficulty"),
		SubjectID: r.NStr("subject_id"), SubjectName: r.NStr("subject_name"), TopicID: r.NStr("topic_id"), TopicName: r.NStr("topic_name"),
		Tags: []TagRef{}, Status: r.Str("status"), ScoringMode: r.Str("scoring_mode"), Source: r.Str("source"),
		UsageCount: r.Int("usage_count"), LastUsedAt: r.NStr("last_used_at"), ImportBatchID: r.NStr("import_batch_id"),
		CreatedAt: r.Str("created_at"), CreatedBy: r.Str("created_by"), CreatedByName: r.Str("created_by_name"),
		UpdatedAt: r.Str("updated_at"), DeletedAt: r.NStr("deleted_at"), DeletedBy: r.NStr("deleted_by"), Version: r.Int("version"),
		Hash: r.Str("content_hash")}
	_ = r.JSON("options_json", &q.Options)
	_ = r.JSON("subjects_json", &q.Subjects)
	_ = r.JSON("topics_json", &q.Topics)
	q.Untagged = q.SubjectID == nil && q.TopicID == nil && !r.Bool("has_tags")
	return q
}

func (s *Service) attachTags(ctx context.Context, qs []QuestionView) error {
	if len(qs) == 0 {
		return nil
	}
	idx := map[string]int{}
	ids := make([]string, len(qs))
	for i, q := range qs {
		idx[q.ID] = i
		ids[i] = q.ID
	}
	for _, chunk := range store.Chunks(ids, store.MaxParams) {
		rows, err := s.DB.Query(ctx, `SELECT qt.question_id, tg.id, tg.name FROM question_tags qt JOIN tags tg ON tg.id = qt.tag_id
			WHERE qt.question_id IN (`+store.Placeholders(len(chunk))+`) ORDER BY lower(tg.name)`, store.Anys(chunk)...)
		if err != nil {
			return err
		}
		for _, r := range rows {
			i := idx[r.Str("question_id")]
			qs[i].Tags = append(qs[i].Tags, TagRef{ID: r.Str("id"), Name: r.Str("name")})
		}
	}
	return nil
}

// QuestionFilter filters the question bank (QB-03).
type QuestionFilter struct {
	Group      string // mcq | descriptive | "" (all)
	Q          string
	Difficulty []int
	Marks      *float64
	SubjectIDs []string
	TopicIDs   []string
	TagIDs     []string
	Languages  []string
	Untagged   bool
	CreatedBy  string
	Status     string
	Usage      string // used | unused
	From, To   string
	Sort       string // newest | oldest | difficulty | usage
	Cursor     string
	Limit      int
	Deleted    bool
	ExcludeIDs []string
}

func groupTypes(group string) []string {
	switch group {
	case "mcq":
		return []string{domain.TypeMCQSingle, domain.TypeMCQMulti}
	case "descriptive":
		return []string{domain.TypeDescriptive}
	}
	return nil
}

// ListQuestions searches the bank with filters and offset cursor paging.
func (s *Service) ListQuestions(ctx context.Context, a *Actor, f QuestionFilter) (Page[QuestionView], error) {
	where := []string{"q.deleted_at IS NULL"}
	var args []any
	if f.Deleted {
		where = []string{"q.deleted_at IS NOT NULL"}
		if !a.Can(domain.PermQuestionsRestoreAll) {
			where, args = append(where, "q.deleted_by = ?"), append(args, a.UserID)
		}
	}
	if types := groupTypes(f.Group); types != nil {
		where, args = append(where, "q.type IN ("+store.Placeholders(len(types))+")"), append(args, store.Anys(types)...)
	}
	if qq := strings.TrimSpace(f.Q); qq != "" {
		where, args = append(where, "(q.stem LIKE ? OR q.options_json LIKE ? OR q.model_answer LIKE ?)"), append(args, "%"+qq+"%", "%"+qq+"%", "%"+qq+"%")
	}
	if len(f.Languages) > 0 {
		where, args = append(where, "q.language IN (SELECT value FROM json_each(?))"), append(args, store.MustJSON(f.Languages))
	}
	if len(f.Difficulty) > 0 {
		where = append(where, "q.difficulty IN ("+store.Placeholders(len(f.Difficulty))+")")
		for _, d := range f.Difficulty {
			args = append(args, d)
		}
	}
	if f.Marks != nil {
		where, args = append(where, "q.marks = ?"), append(args, *f.Marks)
	}
	for _, classification := range []struct {
		kind string
		ids  []string
	}{{"subject", f.SubjectIDs}, {"topic", f.TopicIDs}, {"tag", f.TagIDs}} {
		var ids []string
		other := false
		for _, id := range classification.ids {
			if id == "other" {
				other = true
			} else {
				ids = append(ids, id)
			}
		}
		var checks []string
		if len(ids) != 0 {
			checks = append(checks, classificationMatch(classification.kind, " IN (SELECT value FROM json_each(?))"))
			args = append(args, store.MustJSON(ids))
		}
		if other {
			checks = append(checks, "NOT "+classificationMatch(classification.kind, " IS NOT NULL"))
		}
		if len(checks) != 0 {
			where = append(where, "("+strings.Join(checks, " OR ")+")")
		}
	}
	if f.Untagged {
		where = append(where, "q.subject_id IS NULL AND q.topic_id IS NULL AND q.has_tags = 0")
	}
	if f.CreatedBy != "" {
		where, args = append(where, "q.created_by = ?"), append(args, f.CreatedBy)
	}
	if f.Status != "" {
		where, args = append(where, "q.status = ?"), append(args, f.Status)
	}
	switch f.Usage {
	case "used":
		where = append(where, "q.usage_count > 0")
	case "unused":
		where = append(where, "q.usage_count = 0")
	}
	if f.From != "" {
		where, args = append(where, "q.created_at >= ?"), append(args, f.From)
	}
	if f.To != "" {
		where, args = append(where, "q.created_at <= ?"), append(args, f.To+"T23:59:59.999Z")
	}
	for _, chunk := range store.Chunks(f.ExcludeIDs, store.MaxParams/2) {
		where, args = append(where, "q.id NOT IN ("+store.Placeholders(len(chunk))+")"), append(args, store.Anys(chunk)...)
	}
	order := "q.created_at DESC, q.id DESC"
	switch f.Sort {
	case "oldest":
		order = "q.created_at ASC, q.id ASC"
	case "difficulty":
		order = "q.difficulty ASC, q.created_at DESC, q.id"
	case "usage":
		order = "q.usage_count ASC, q.created_at DESC, q.id"
	}
	limit := clampLimit(f.Limit)
	offset, _ := strconv.Atoi(f.Cursor)
	cond := strings.Join(where, " AND ")
	rows, err := s.DB.Query(ctx, questionSelect+" WHERE "+cond+" ORDER BY "+order+" LIMIT ? OFFSET ?", append(args, limit+1, offset)...)
	if err != nil {
		return Page[QuestionView]{}, err
	}
	p := Page[QuestionView]{Items: []QuestionView{}}
	for i, r := range rows {
		if i == limit {
			p.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		p.Items = append(p.Items, questionFromRow(r))
	}
	c, err := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM questions q WHERE "+cond, args...)
	if err != nil {
		return Page[QuestionView]{}, err
	}
	n := c.Int("n")
	p.Total = &n
	return p, s.attachTags(ctx, p.Items)
}

func (s *Service) loadQuestion(ctx context.Context, id string, deleted bool) (*QuestionView, error) {
	cond := " WHERE q.id = ? AND q.deleted_at IS NULL"
	if deleted {
		cond = " WHERE q.id = ? AND q.deleted_at IS NOT NULL"
	}
	r, err := s.DB.One(ctx, questionSelect+cond, id)
	if err != nil {
		return nil, err
	}
	if r == nil {
		return nil, domain.ErrNotFound("Question")
	}
	q := questionFromRow(r)
	qs := []QuestionView{q}
	if err := s.attachTags(ctx, qs); err != nil {
		return nil, err
	}
	return &qs[0], nil
}

// GetQuestion returns a question with "used in N papers" (QB-10).
func (s *Service) GetQuestion(ctx context.Context, a *Actor, id string) (*QuestionView, error) {
	q, err := s.loadQuestion(ctx, id, false)
	if err != nil {
		if de, ok := domain.AsError(err); ok && de.Code == "not_found" {
			if dq, err2 := s.loadQuestion(ctx, id, true); err2 == nil {
				q, err = dq, nil
			}
		}
		if err != nil {
			return nil, err
		}
	}
	r, err := s.DB.One(ctx, `SELECT COUNT(DISTINCT pi.paper_id) AS n FROM paper_items pi JOIN papers p ON p.id = pi.paper_id
		WHERE pi.question_id = ? AND pi.deleted_at IS NULL AND p.deleted_at IS NULL`, id)
	if err != nil {
		return nil, err
	}
	n := r.Int("n")
	q.UsedInPapers = &n
	return q, nil
}

// QuestionInput is the editor payload (QB-04). Type is "mcq" or "descriptive".
type QuestionInput struct {
	Type         string          `json:"type"`
	Stem         string          `json:"stem"`
	Language     string          `json:"language"`
	Options      []domain.Option `json:"options"`
	ModelAnswer  string          `json:"modelAnswer"`
	Explanation  string          `json:"explanation"`
	Notes        string          `json:"notes"`
	Marks        float64         `json:"marks"`
	NegativeMark *float64        `json:"negativeMark,omitempty"`
	Difficulty   int             `json:"difficulty"`
	Subject      string          `json:"subject"`
	Topic        string          `json:"topic"`
	Tags         []string        `json:"tags"`
	Status       string          `json:"status"`
	ScoringMode  string          `json:"scoringMode"`
	Source       string          `json:"source"`
	Version      int             `json:"version"`
}

func decimalInput(value *float64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatFloat(*value, 'f', -1, 64)
}

func classificationMatch(kind, condition string) string {
	return "EXISTS (SELECT 1 FROM question_" + kind + "s x WHERE x.question_id = q.id AND x." + kind + "_id" + condition + ")"
}

// validateInput runs the same rules as the importer (TD-02, QB-04).
func validateInput(in QuestionInput) (excel.Question, error) {
	marks := ""
	if in.Marks != 0 {
		marks = strconv.FormatFloat(in.Marks, 'f', -1, 64)
	}
	var q excel.Question
	var errs []excel.RowError
	if domain.IsMCQ(in.Type) || in.Type == "mcq" {
		texts := make([]string, 0, len(in.Options))
		var correct []string
		for i, o := range in.Options {
			texts = append(texts, o.Text)
			if o.Correct {
				correct = append(correct, strconv.Itoa(i+1))
			}
		}
		if len(in.Options) > excel.MaxOptions {
			return q, domain.ErrInvalid("options", "At most 6 options")
		}
		q, errs = excel.ValidateMCQ(excel.MCQRow{Row: 1, Question: in.Stem, Language: in.Language, Options: texts, CorrectAnswer: strings.Join(correct, ","),
			Difficulty: strconv.Itoa(in.Difficulty), Marks: marks, Notes: in.Notes, Subject: in.Subject, Topic: in.Topic,
			Tags: strings.Join(in.Tags, ";"), Explanation: in.Explanation, Source: in.Source, NegativeMark: decimalInput(in.NegativeMark)})
	} else if in.Type == domain.TypeDescriptive {
		q, errs = excel.ValidateDescriptive(excel.DescRow{Row: 1, Question: in.Stem, Language: in.Language, Answer: in.ModelAnswer,
			Difficulty: strconv.Itoa(in.Difficulty), Marks: marks, Notes: in.Notes, Subject: in.Subject, Topic: in.Topic,
			Tags: strings.Join(in.Tags, ";"), Source: in.Source})
		q.Explanation = strings.TrimSpace(in.Explanation)
	} else {
		return q, domain.ErrInvalid("type", "Type must be mcq or descriptive")
	}
	if len(errs) > 0 {
		fe := make([]domain.FieldError, 0, len(errs))
		for _, e := range errs {
			fe = append(fe, domain.FieldError{Field: columnField(e.Column), Message: e.Message})
		}
		return q, domain.ErrValidation(fe)
	}
	return q, nil
}

func validateBankInput(in QuestionInput) (excel.Question, error) {
	autoLanguage := strings.TrimSpace(in.Language) == "" || in.Language == "auto"
	if autoLanguage {
		in.Language = ""
	}
	q, err := validateInput(in)
	if err == nil && autoLanguage {
		q.Language, _ = excel.DetectLanguage(q)
	}
	return q, err
}

func columnField(col string) string {
	if col == "Negative Marks" {
		return "negativeMark"
	}
	switch {
	case col == "Questions":
		return "stem"
	case strings.HasPrefix(col, "Option"):
		return "options"
	case col == "Correct Answer":
		return "options"
	case col == "Answers":
		return "modelAnswer"
	case strings.HasPrefix(col, "Difficulty"):
		return "difficulty"
	case col == "Marks":
		return "marks"
	}
	return strings.ToLower(col)
}

func normStatus(s string) string {
	if s == "draft" {
		return "draft"
	}
	return "active"
}

func normScoring(s string) string {
	if s == "partial" {
		return "partial"
	}
	return "all_or_nothing"
}

func primaryID(ids []string) *string {
	if len(ids) == 0 {
		return nil
	}
	return &ids[0]
}

func classificationStmts(id string, subjects, topics, tags []string) []store.Stmt {
	var stmts []store.Stmt
	for _, classification := range []struct {
		kind string
		ids  []string
	}{{"subject", subjects}, {"topic", topics}, {"tag", tags}} {
		for _, value := range classification.ids {
			stmts = append(stmts, store.S("INSERT INTO question_"+classification.kind+"s(question_id, "+classification.kind+"_id) VALUES (?, ?) ON CONFLICT DO NOTHING", id, value))
		}
	}
	return stmts
}

// insertQuestionStmts builds the INSERT for a validated question plus its classification links.
func (s *Service) insertQuestionStmts(a *Actor, id string, q excel.Question, subjects, topics, tagIDs []string,
	status, scoring string, batchID *string, sourceRef string) []store.Stmt {
	now := s.nowS()
	var opts any
	if domain.IsMCQ(q.Type) {
		opts = store.MustJSON(q.Options)
	}
	stmts := []store.Stmt{store.S(`INSERT INTO questions(id, type, stem, options_json, model_answer, explanation, notes, marks, difficulty,
		subject_id, topic_id, has_tags, status, scoring_mode, source, source_ref, content_hash, import_batch_id, created_at, created_by, updated_at, updated_by, negative_mark, language)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, q.Type, q.Stem, opts, strPtr(q.ModelAnswer), strPtr(q.Explanation), strPtr(q.Notes), q.Marks, q.Difficulty,
		primaryID(subjects), primaryID(topics), len(tagIDs) > 0, status, scoring, strPtr(q.Source), strPtr(sourceRef), q.Hash, batchID, now, a.UserID, now, a.UserID, q.NegativeMark, q.Language)}
	return append(stmts, classificationStmts(id, subjects, topics, tagIDs)...)
}

func (s *Service) activeByHash(ctx context.Context, hash, exceptID string) (store.Row, error) {
	return s.DB.One(ctx, "SELECT id FROM questions WHERE content_hash = ? AND deleted_at IS NULL AND id <> ?", hash, exceptID)
}

func duplicateErr(existingID string) error {
	return &domain.Error{Code: "duplicate", Status: 409, Message: "This question already exists in the bank",
		Details: map[string]string{"existingId": existingID}}
}

// CreateQuestion adds one question from the editor.
func (s *Service) CreateQuestion(ctx context.Context, a *Actor, in QuestionInput) (*QuestionView, error) {
	q, err := validateBankInput(in)
	if err != nil {
		return nil, err
	}
	if dup, err := s.activeByHash(ctx, q.Hash, ""); err != nil {
		return nil, err
	} else if dup != nil {
		return nil, duplicateErr(dup.Str("id"))
	}
	tr := newTaxResolver(s, a)
	subj, topic, err := tr.classifications(ctx, q.Subject, q.Topic)
	if err != nil {
		return nil, err
	}
	tags, err := tr.tags(ctx, q.Tags)
	if err != nil {
		return nil, err
	}
	id := platform.NewID()
	stmts := s.insertQuestionStmts(a, id, q, subj, topic, tags, normStatus(in.Status), normScoring(in.ScoringMode), nil, "")
	stmts = append(stmts, s.audit(a, "questions.create", "question", id, nil, map[string]any{"type": q.Type, "stem": q.Stem}))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		if store.IsUniqueViolation(err) {
			return nil, domain.ErrDuplicate("This question already exists in the bank")
		}
		return nil, err
	}
	return s.GetQuestion(ctx, a, id)
}

// UpdateQuestion edits a question with optimistic locking and version history (QB-08, QB-09).
// Fields left empty in a partial (quick) edit keep their current values.
func (s *Service) UpdateQuestion(ctx context.Context, a *Actor, id string, in QuestionInput, partial bool) (*QuestionView, error) {
	cur, err := s.loadQuestion(ctx, id, false)
	if err != nil {
		return nil, err
	}
	if in.Version != 0 && in.Version != cur.Version {
		return nil, domain.ErrVersionConflict(cur)
	}
	if partial {
		in = mergeQuestionInput(*cur, in)
	}
	if in.NegativeMark == nil {
		in.NegativeMark = &cur.NegativeMark
	}
	if strings.TrimSpace(in.Language) == "" {
		in.Language = cur.Language
	}
	q, err := validateBankInput(in)
	if err != nil {
		return nil, err
	}
	if q.Hash != cur.Hash {
		if dup, err := s.activeByHash(ctx, q.Hash, id); err != nil {
			return nil, err
		} else if dup != nil {
			return nil, duplicateErr(dup.Str("id"))
		}
	}
	tr := newTaxResolver(s, a)
	subj, topic, err := tr.classifications(ctx, q.Subject, q.Topic)
	if err != nil {
		return nil, err
	}
	tags, err := tr.tags(ctx, q.Tags)
	if err != nil {
		return nil, err
	}
	now := s.nowS()
	var opts any
	if domain.IsMCQ(q.Type) {
		opts = store.MustJSON(q.Options)
	}
	guard := store.S(`UPDATE questions SET type = ?, stem = ?, options_json = ?, model_answer = ?, explanation = ?, notes = ?, marks = ?,
		difficulty = ?, subject_id = ?, topic_id = ?, has_tags = ?, status = ?, scoring_mode = ?, source = ?, content_hash = ?,
		updated_at = ?, updated_by = ?, negative_mark = ?, language = ?, version = version + 1 WHERE id = ? AND version = ? AND deleted_at IS NULL`,
		q.Type, q.Stem, opts, strPtr(q.ModelAnswer), strPtr(q.Explanation), strPtr(q.Notes), q.Marks, q.Difficulty, primaryID(subj), primaryID(topic),
		len(tags) > 0, normStatus(in.Status), normScoring(in.ScoringMode), strPtr(q.Source), q.Hash, now, a.UserID, q.NegativeMark, q.Language, id, cur.Version)
	rest := []store.Stmt{
		store.S(`INSERT INTO question_versions(id, question_id, version_no, snapshot_json, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(question_id, version_no) DO NOTHING`, platform.NewID(), id, cur.Version, store.MustJSON(snapshotOf(*cur)), now, a.UserID),
		store.S("DELETE FROM question_tags WHERE question_id = ?", id),
		store.S("DELETE FROM question_subjects WHERE question_id = ?", id),
		store.S("DELETE FROM question_topics WHERE question_id = ?", id),
	}
	rest = append(rest, classificationStmts(id, subj, topic, tags)...)
	rest = append(rest, s.audit(a, "questions.update", "question", id, snapshotOf(*cur), in))
	ok, err := s.DB.Guarded(ctx, guard, rest...)
	if err != nil {
		if store.IsUniqueViolation(err) {
			return nil, domain.ErrDuplicate("This question already exists in the bank")
		}
		return nil, err
	}
	if !ok {
		latest, _ := s.loadQuestion(ctx, id, false)
		return nil, domain.ErrVersionConflict(latest)
	}
	return s.GetQuestion(ctx, a, id)
}

func snapshotOf(q QuestionView) QuestionInput {
	in := QuestionInput{Type: q.Type, Stem: q.Stem, Language: q.Language, Options: q.Options, ModelAnswer: q.ModelAnswer, Explanation: q.Explanation,
		Notes: q.Notes, Marks: q.Marks, NegativeMark: &q.NegativeMark, Difficulty: q.Difficulty, Status: q.Status, ScoringMode: q.ScoringMode, Source: q.Source, Version: q.Version,
		Subject: strings.Join(q.Subjects, "; "), Topic: strings.Join(q.Topics, "; ")}
	for _, t := range q.Tags {
		in.Tags = append(in.Tags, t.Name)
	}
	return in
}

func mergeQuestionInput(cur QuestionView, in QuestionInput) QuestionInput {
	base := snapshotOf(cur)
	if in.Stem != "" {
		base.Stem = in.Stem
	}
	if in.Language != "" {
		base.Language = in.Language
	}
	if in.Options != nil {
		base.Options = in.Options
	}
	if in.ModelAnswer != "" {
		base.ModelAnswer = in.ModelAnswer
	}
	if in.Marks != 0 {
		base.Marks = in.Marks
	}
	if in.NegativeMark != nil {
		base.NegativeMark = in.NegativeMark
	}
	if in.Difficulty != 0 {
		base.Difficulty = in.Difficulty
	}
	if in.Tags != nil {
		base.Tags = in.Tags
	}
	if in.Subject != "" {
		base.Subject = in.Subject
	}
	if in.Topic != "" {
		base.Topic = in.Topic
	}
	if in.Status != "" {
		base.Status = in.Status
	}
	base.Version = cur.Version
	return base
}

// DeleteQuestion soft-deletes a question (QB-06). Papers keep their snapshots.
func (s *Service) DeleteQuestion(ctx context.Context, a *Actor, id string) error {
	q, err := s.loadQuestion(ctx, id, false)
	if err != nil {
		return err
	}
	now := s.nowS()
	return s.DB.Batch(ctx,
		store.S("UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ? AND deleted_at IS NULL", now, a.UserID, id),
		s.audit(a, "questions.delete", "question", id, map[string]string{"stem": q.Stem}, nil))
}

// RestoreQuestion restores from the recycle bin (QB-07). Setters may restore only their own deletions.
func (s *Service) RestoreQuestion(ctx context.Context, a *Actor, id string) (*QuestionView, error) {
	q, err := s.loadQuestion(ctx, id, true)
	if err != nil {
		return nil, err
	}
	if !a.Can(domain.PermQuestionsRestoreAll) && (q.DeletedBy == nil || *q.DeletedBy != a.UserID) {
		return nil, domain.ErrForbidden("You can restore only questions you deleted")
	}
	if dup, err := s.activeByHash(ctx, q.Hash, id); err != nil {
		return nil, err
	} else if dup != nil {
		return nil, &domain.Error{Code: "duplicate", Status: 409, Message: "An active duplicate was added after this question was deleted",
			Details: map[string]string{"existingId": dup.Str("id")}}
	}
	if err := s.DB.Batch(ctx,
		store.S("UPDATE questions SET deleted_at = NULL, deleted_by = NULL, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "questions.restore", "question", id, nil, nil)); err != nil {
		if store.IsUniqueViolation(err) {
			return nil, domain.ErrDuplicate("An active duplicate exists")
		}
		return nil, err
	}
	return s.GetQuestion(ctx, a, id)
}

// VersionView is one entry of question history.
type VersionView struct {
	VersionNo int           `json:"versionNo"`
	Snapshot  QuestionInput `json:"snapshot"`
	CreatedAt string        `json:"createdAt"`
	CreatedBy *string       `json:"createdBy"`
	ByName    string        `json:"createdByName"`
}

// QuestionVersions lists previous versions, newest first.
func (s *Service) QuestionVersions(ctx context.Context, id string) ([]VersionView, error) {
	rows, err := s.DB.Query(ctx, `SELECT v.*, u.full_name FROM question_versions v LEFT JOIN users u ON u.id = v.created_by
		WHERE v.question_id = ? ORDER BY v.version_no DESC`, id)
	if err != nil {
		return nil, err
	}
	out := []VersionView{}
	for _, r := range rows {
		v := VersionView{VersionNo: r.Int("version_no"), CreatedAt: r.Str("created_at"), CreatedBy: r.NStr("created_by"), ByName: r.Str("full_name")}
		_ = r.JSON("snapshot_json", &v.Snapshot)
		out = append(out, v)
	}
	return out, nil
}

// RestoreQuestionVersion applies an earlier snapshot as a new edit.
func (s *Service) RestoreQuestionVersion(ctx context.Context, a *Actor, id string, n int) (*QuestionView, error) {
	r, err := s.DB.One(ctx, "SELECT snapshot_json FROM question_versions WHERE question_id = ? AND version_no = ?", id, n)
	if err != nil {
		return nil, err
	}
	if r == nil {
		return nil, domain.ErrNotFound("Version")
	}
	var in QuestionInput
	if err := r.JSON("snapshot_json", &in); err != nil {
		return nil, err
	}
	cur, err := s.loadQuestion(ctx, id, false)
	if err != nil {
		return nil, err
	}
	in.Version = cur.Version
	if in.NegativeMark == nil {
		in.NegativeMark = new(float64)
	}
	return s.UpdateQuestion(ctx, a, id, in, false)
}

// BulkInput applies one action to many questions (QB-12).
type BulkInput struct {
	IDs        []string `json:"ids"`
	Action     string   `json:"action"` // set_subject | set_topic | add_tags | remove_tags | set_difficulty | set_marks | set_status | delete
	Subject    string   `json:"subject"`
	Topic      string   `json:"topic"`
	Tags       []string `json:"tags"`
	Difficulty int      `json:"difficulty"`
	Marks      float64  `json:"marks"`
	Status     string   `json:"status"`
}

// BulkQuestions applies a bulk action and returns the number of questions changed.
func (s *Service) BulkQuestions(ctx context.Context, a *Actor, in BulkInput) (map[string]int, error) {
	if len(in.IDs) == 0 || len(in.IDs) > 500 {
		return nil, domain.ErrInvalid("ids", "Select 1 to 500 questions")
	}
	now := s.nowS()
	tr := newTaxResolver(s, a)
	var stmts []store.Stmt
	for _, chunk := range store.Chunks(in.IDs, 80) {
		ph := store.Placeholders(len(chunk))
		ids := store.Anys(chunk)
		upd := func(set string, vals ...any) {
			stmts = append(stmts, store.S("UPDATE questions SET "+set+", updated_at = ?, updated_by = ?, version = version + 1 WHERE deleted_at IS NULL AND id IN ("+ph+")",
				append(append(vals, now, a.UserID), ids...)...))
		}
		replaceClassification := func(kind string, value *string) {
			stmts = append(stmts, store.S("DELETE FROM question_"+kind+"s WHERE question_id IN (SELECT id FROM questions WHERE deleted_at IS NULL AND id IN ("+ph+"))", ids...))
			if value != nil {
				stmts = append(stmts, store.S("INSERT INTO question_"+kind+"s(question_id, "+kind+"_id) SELECT id, ? FROM questions WHERE deleted_at IS NULL AND id IN ("+ph+")", append([]any{*value}, ids...)...))
			}
		}
		switch in.Action {
		case "set_subject":
			subj, err := tr.subject(ctx, in.Subject)
			if err != nil {
				return nil, err
			}
			upd("subject_id = ?", subj)
			replaceClassification("subject", subj)
		case "set_topic":
			subj, err := tr.subject(ctx, in.Subject)
			if err != nil {
				return nil, err
			}
			topic, err := tr.topic(ctx, subj, in.Topic)
			if err != nil {
				return nil, err
			}
			if subj != nil {
				upd("subject_id = ?, topic_id = ?", subj, topic)
				replaceClassification("subject", subj)
			} else {
				upd("topic_id = ?", topic)
			}
			replaceClassification("topic", topic)
		case "add_tags", "remove_tags":
			tagIDs, err := tr.tags(ctx, in.Tags)
			if err != nil {
				return nil, err
			}
			for _, qid := range chunk {
				for _, t := range tagIDs {
					if in.Action == "add_tags" {
						stmts = append(stmts, store.S("INSERT INTO question_tags(question_id, tag_id) SELECT id, ? FROM questions WHERE id = ? AND deleted_at IS NULL ON CONFLICT DO NOTHING", t, qid))
					} else {
						stmts = append(stmts, store.S("DELETE FROM question_tags WHERE question_id = ? AND tag_id = ?", qid, t))
					}
				}
			}
			upd("has_tags = CASE WHEN EXISTS (SELECT 1 FROM question_tags x WHERE x.question_id = questions.id) THEN 1 ELSE 0 END")
		case "set_difficulty":
			if in.Difficulty < 1 || in.Difficulty > 5 {
				return nil, domain.ErrInvalid("difficulty", "Must be 1 to 5")
			}
			upd("difficulty = ?", in.Difficulty)
		case "set_marks":
			if in.Marks <= 0 {
				return nil, domain.ErrInvalid("marks", "Must be a positive number")
			}
			upd("marks = ?", domain.Round2(in.Marks))
		case "set_status":
			upd("status = ?", normStatus(in.Status))
		case "delete":
			stmts = append(stmts, store.S("UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE deleted_at IS NULL AND id IN ("+ph+")",
				append([]any{now, a.UserID}, ids...)...))
		default:
			return nil, domain.ErrInvalid("action", "Unknown bulk action")
		}
	}
	stmts = append(stmts, s.audit(a, "questions.bulk", "question", "", nil, in))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	return map[string]int{"updated": len(in.IDs)}, nil
}

// ---------- Candidate filters shared by availability, generation and replacement ----------

// GenFilters are the include/exclude filters of spec 4.1 and 14.1.
type GenFilters struct {
	Languages         []string `json:"languages"`
	IncludeSubjectIDs []string `json:"includeSubjectIds"`
	ExcludeSubjectIDs []string `json:"excludeSubjectIds"`
	IncludeTopicIDs   []string `json:"includeTopicIds"`
	ExcludeTopicIDs   []string `json:"excludeTopicIds"`
	IncludeTagIDs     []string `json:"includeTagIds"`
	ExcludeTagIDs     []string `json:"excludeTagIds"`
	IncludeUntagged   *bool    `json:"includeUntagged"`
}

// candidateWhere builds the WHERE clause: a question passes if it is untagged and untagged is
// included, or it matches every non-empty include list; exclusions always win (spec 14.3).
func candidateWhere(f GenFilters, excludeUsedSince string) (string, []any) {
	where := []string{"q.deleted_at IS NULL", "q.status = 'active'"}
	var args []any
	if len(f.Languages) > 0 {
		where, args = append(where, "q.language IN (SELECT value FROM json_each(?))"), append(args, store.MustJSON(f.Languages))
	}
	inList := func(kind string, ids []string) string {
		args = append(args, store.MustJSON(ids))
		return classificationMatch(kind, " IN (SELECT value FROM json_each(?))")
	}
	untagged := "(q.subject_id IS NULL AND q.topic_id IS NULL AND q.has_tags = 0)"
	includeUntagged := f.IncludeUntagged == nil || *f.IncludeUntagged
	var incl []string
	if len(f.IncludeSubjectIDs) > 0 {
		incl = append(incl, inList("subject", f.IncludeSubjectIDs))
	}
	if len(f.IncludeTopicIDs) > 0 {
		incl = append(incl, inList("topic", f.IncludeTopicIDs))
	}
	if len(f.IncludeTagIDs) > 0 {
		incl = append(incl, inList("tag", f.IncludeTagIDs))
	}
	tagged := "NOT " + untagged
	if len(incl) > 0 {
		tagged = "(" + tagged + " AND " + strings.Join(incl, " AND ") + ")"
	}
	if includeUntagged {
		where = append(where, "("+untagged+" OR "+tagged+")")
	} else {
		where = append(where, tagged)
	}
	if len(f.ExcludeSubjectIDs) > 0 {
		where = append(where, "NOT "+inList("subject", f.ExcludeSubjectIDs))
	}
	if len(f.ExcludeTopicIDs) > 0 {
		where = append(where, "NOT "+inList("topic", f.ExcludeTopicIDs))
	}
	if len(f.ExcludeTagIDs) > 0 {
		where = append(where, "NOT "+inList("tag", f.ExcludeTagIDs))
	}
	if excludeUsedSince != "" {
		where, args = append(where, "(q.last_used_at IS NULL OR q.last_used_at < ?)"), append(args, excludeUsedSince)
	}
	return strings.Join(where, " AND "), args
}

// Availability is the live count per type and difficulty (GEN-01).
type Availability struct {
	MCQ         [5]int `json:"mcq"`
	Descriptive [5]int `json:"descriptive"`
}

// AvailabilityInput carries filters for the live counter.
type AvailabilityInput struct {
	Filters               GenFilters `json:"filters"`
	ExcludeUsedWithinDays int        `json:"excludeUsedWithinDays"`
}

// QuestionAvailability counts matching active questions with GROUP BY on indexed columns.
func (s *Service) QuestionAvailability(ctx context.Context, in AvailabilityInput) (Availability, error) {
	cond, args := candidateWhere(in.Filters, s.usedSince(in.ExcludeUsedWithinDays))
	rows, err := s.DB.Query(ctx, "SELECT q.type, q.difficulty, COUNT(*) AS n FROM questions q WHERE "+cond+" GROUP BY q.type, q.difficulty", args...)
	var av Availability
	if err != nil {
		return av, err
	}
	for _, r := range rows {
		d := r.Int("difficulty") - 1
		if d < 0 || d > 4 {
			continue
		}
		if domain.IsMCQ(r.Str("type")) {
			av.MCQ[d] += r.Int("n")
		} else {
			av.Descriptive[d] += r.Int("n")
		}
	}
	return av, nil
}

func (s *Service) usedSince(days int) string {
	if days <= 0 {
		return ""
	}
	return ts(s.now().Add(-time.Duration(days) * 24 * time.Hour))
}
