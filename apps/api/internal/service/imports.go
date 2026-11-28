package service

import (
	"context"
	"strconv"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/excel"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// Row statuses shown in the import preview tabs (IMP-05).
const (
	RowNew            = "new"
	RowDuplicate      = "duplicate"
	RowDuplicateFile  = "duplicate_in_file"
	RowAnswerConflict = "answer_conflict"
	RowDeletedMatch   = "deleted_match"
	RowInvalid        = "invalid"
	RowInserted       = "inserted"
)

// ImportRowResult is the stored per-row outcome (report_json); the Excel report is built from it.
type ImportRowResult struct {
	Sheet            string           `json:"sheet"` // mcq | descriptive
	Row              int              `json:"row"`
	SlNo             string           `json:"slNo,omitempty"`
	Status           string           `json:"status"`
	Stem             string           `json:"stem,omitempty"`
	Language         string           `json:"language,omitempty"`
	DetectedLanguage bool             `json:"detectedLanguage,omitempty"`
	LanguageReview   string           `json:"languageReview,omitempty"`
	Hash             string           `json:"h,omitempty"`
	ExistingID       string           `json:"existingId,omitempty"`
	InFileRow        int              `json:"inFileRow,omitempty"`
	Errors           []excel.RowError `json:"errors,omitempty"`
	Conflict         *AnswerConflict  `json:"conflict,omitempty"`
	QuestionID       string           `json:"questionId,omitempty"`
}

// AnswerConflict shows both answers for review.
type AnswerConflict struct {
	ExistingAnswer string `json:"existingAnswer"`
	FileAnswer     string `json:"fileAnswer"`
}

type importReport struct {
	Rows []ImportRowResult `json:"rows"`
}

// ImportBatchView is an import batch with counts.
type ImportBatchView struct {
	ID            string            `json:"id"`
	FileName      string            `json:"fileName"`
	FileSHA256    string            `json:"fileSha256"`
	Status        string            `json:"status"`
	TotalRows     int               `json:"totalRows"`
	InsertedRows  int               `json:"insertedRows"`
	DuplicateRows int               `json:"duplicateRows"`
	InvalidRows   int               `json:"invalidRows"`
	CreatedAt     string            `json:"createdAt"`
	CreatedBy     string            `json:"createdBy"`
	CreatedByName string            `json:"createdByName,omitempty"`
	Rows          []ImportRowResult `json:"rows,omitempty"`
	Summary       map[string]int    `json:"summary,omitempty"`
}

func batchFromRow(r store.Row, withRows bool) ImportBatchView {
	b := ImportBatchView{ID: r.Str("id"), FileName: r.Str("file_name"), FileSHA256: r.Str("file_sha256"), Status: r.Str("status"),
		TotalRows: r.Int("total_rows"), InsertedRows: r.Int("inserted_rows"), DuplicateRows: r.Int("duplicate_rows"),
		InvalidRows: r.Int("invalid_rows"), CreatedAt: r.Str("created_at"), CreatedBy: r.Str("created_by"), CreatedByName: r.Str("full_name")}
	var rep importReport
	_ = r.JSON("report_json", &rep)
	b.Summary = map[string]int{}
	for _, row := range rep.Rows {
		b.Summary[row.Status]++
	}
	if withRows {
		b.Rows = rep.Rows
		if b.Rows == nil {
			b.Rows = []ImportRowResult{}
		}
	}
	return b
}

// CreateImportInput starts an import (the browser reads the file and sends chunks).
type CreateImportInput struct {
	FileName   string `json:"fileName"`
	FileSHA256 string `json:"fileSha256"`
	TotalRows  int    `json:"totalRows"`
}

// CreateImportResult warns about a file uploaded before (IMP-06).
type CreateImportResult struct {
	Batch           ImportBatchView   `json:"batch"`
	PreviousImports []ImportBatchView `json:"previousImports"`
}

// CreateImport creates an import batch.
func (s *Service) CreateImport(ctx context.Context, a *Actor, in CreateImportInput) (CreateImportResult, error) {
	if strings.TrimSpace(in.FileName) == "" || len(in.FileSHA256) != 64 {
		return CreateImportResult{}, domain.ErrInvalid("fileSha256", "File name and SHA-256 are required")
	}
	if in.TotalRows < 0 || in.TotalRows > excel.MaxRowsPerFile {
		return CreateImportResult{}, domain.ErrInvalid("totalRows", "At most 5,000 rows per file")
	}
	prev, err := s.DB.Query(ctx, `SELECT b.*, u.full_name FROM import_batches b LEFT JOIN users u ON u.id = b.created_by
		WHERE b.file_sha256 = ? AND b.deleted_at IS NULL AND b.status = 'committed' ORDER BY b.created_at DESC LIMIT 5`, strings.ToLower(in.FileSHA256))
	if err != nil {
		return CreateImportResult{}, err
	}
	id, now := platform.NewID(), s.nowS()
	err = s.DB.Batch(ctx, store.S(`INSERT INTO import_batches(id, file_name, file_sha256, status, total_rows, report_json, created_at, created_by, updated_at)
		VALUES (?, ?, ?, 'validated', ?, '{"rows":[]}', ?, ?, ?)`, id, truncate(in.FileName, 200), strings.ToLower(in.FileSHA256), in.TotalRows, now, a.UserID, now),
		s.audit(a, "imports.validate", "import_batch", id, nil, map[string]any{"file": in.FileName, "rows": in.TotalRows}))
	if err != nil {
		return CreateImportResult{}, err
	}
	res := CreateImportResult{Batch: ImportBatchView{ID: id, FileName: in.FileName, FileSHA256: in.FileSHA256, Status: "validated",
		TotalRows: in.TotalRows, CreatedAt: now, CreatedBy: a.UserID}, PreviousImports: []ImportBatchView{}}
	for _, p := range prev {
		res.PreviousImports = append(res.PreviousImports, batchFromRow(p, false))
	}
	return res, nil
}

// ImportChunk is up to 100 rows from either sheet (IMP-02).
type ImportChunk struct {
	MCQ         []excel.MCQRow  `json:"mcq"`
	Descriptive []excel.DescRow `json:"descriptive"`
	Final       bool            `json:"final"`
}

func (c ImportChunk) size() int { return len(c.MCQ) + len(c.Descriptive) }

type validated struct {
	sheet            string
	row              int
	slNo             string
	q                excel.Question
	errs             []excel.RowError
	stem             string
	detectedLanguage bool
	languageReview   string
}

func validateChunk(c ImportChunk) []validated {
	var out []validated
	add := func(sheet string, row int, slNo, stem, language string, q excel.Question, errs []excel.RowError) {
		v := validated{sheet: sheet, row: row, slNo: strings.TrimSpace(slNo), stem: strings.TrimSpace(stem), q: q, errs: errs}
		if len(errs) == 0 && strings.TrimSpace(language) == "" {
			v.q.Language, v.languageReview = excel.DetectLanguage(q)
			v.detectedLanguage = v.languageReview == ""
		}
		out = append(out, v)
	}
	for _, r := range c.MCQ {
		q, errs := excel.ValidateMCQ(r)
		add("mcq", r.Row, r.SlNo, r.Question, r.Language, q, errs)
	}
	for _, r := range c.Descriptive {
		q, errs := excel.ValidateDescriptive(r)
		add("descriptive", r.Row, r.SlNo, r.Question, r.Language, q, errs)
	}
	return out
}

func (s *Service) loadBatch(ctx context.Context, id string) (store.Row, importReport, error) {
	r, err := s.DB.One(ctx, `SELECT b.*, u.full_name FROM import_batches b LEFT JOIN users u ON u.id = b.created_by WHERE b.id = ? AND b.deleted_at IS NULL`, id)
	var rep importReport
	if err != nil {
		return nil, rep, err
	}
	if r == nil {
		return nil, rep, domain.ErrNotFound("Import")
	}
	_ = r.JSON("report_json", &rep)
	return r, rep, nil
}

// ValidateImportChunk validates rows and classifies duplicates (spec 13.3). Results are stored.
func (s *Service) ValidateImportChunk(ctx context.Context, a *Actor, batchID string, c ImportChunk) ([]ImportRowResult, error) {
	if c.size() > excel.ChunkRows {
		return nil, domain.ErrInvalid("rows", "Send at most 100 rows per request")
	}
	b, rep, err := s.loadBatch(ctx, batchID)
	if err != nil {
		return nil, err
	}
	if b.Str("status") != "validated" {
		return nil, domain.ErrConflict("This import has already been committed or undone")
	}
	if len(rep.Rows)+c.size() > excel.MaxRowsPerFile {
		return nil, domain.ErrInvalid("rows", "At most 5,000 rows per file")
	}
	seen := map[string]int{}
	done := map[string]bool{}
	for _, r := range rep.Rows {
		done[r.Sheet+":"+strconv.Itoa(r.Row)] = true
		if r.Hash != "" && (r.Status == RowNew) {
			if _, ok := seen[r.Hash]; !ok {
				seen[r.Hash] = r.Row
			}
		}
	}
	items := validateChunk(c)
	var hashes []string
	for _, v := range items {
		if len(v.errs) == 0 {
			hashes = append(hashes, v.q.Hash)
		}
	}
	existing, err := s.existingByHash(ctx, hashes)
	if err != nil {
		return nil, err
	}
	var results []ImportRowResult
	for _, v := range items {
		key := v.sheet + ":" + strconv.Itoa(v.row)
		if done[key] {
			continue // idempotent re-send of the same chunk
		}
		res := ImportRowResult{Sheet: v.sheet, Row: v.row, SlNo: v.slNo, Stem: truncate(v.stem, 160),
			Language: v.q.Language, DetectedLanguage: v.detectedLanguage, LanguageReview: v.languageReview}
		switch {
		case len(v.errs) > 0:
			res.Status, res.Errors = RowInvalid, v.errs
		default:
			res.Hash = v.q.Hash
			if first, ok := seen[v.q.Hash]; ok {
				res.Status, res.InFileRow = RowDuplicateFile, first
			} else if ex, ok := existing[v.q.Hash]; ok && ex.Str("deleted_at") == "" {
				res.Status, res.ExistingID = RowDuplicate, ex.Str("id")
				if domain.IsMCQ(v.q.Type) {
					var opts []domain.Option
					_ = ex.JSON("options_json", &opts)
					if excel.CorrectKey(opts) != excel.CorrectKey(v.q.Options) {
						res.Status = RowAnswerConflict
						res.Conflict = &AnswerConflict{ExistingAnswer: correctText(opts), FileAnswer: correctText(v.q.Options)}
					}
				}
			} else if ok {
				res.Status, res.ExistingID = RowDeletedMatch, ex.Str("id")
			} else {
				res.Status = RowNew
				seen[v.q.Hash] = v.row
			}
		}
		results = append(results, res)
		rep.Rows = append(rep.Rows, res)
	}
	counts := countRows(rep.Rows)
	_, err = s.DB.Exec(ctx, `UPDATE import_batches SET report_json = ?, duplicate_rows = ?, invalid_rows = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
		store.MustJSON(rep), counts[RowDuplicate]+counts[RowDuplicateFile]+counts[RowAnswerConflict]+counts[RowDeletedMatch], counts[RowInvalid],
		s.nowS(), a.UserID, batchID)
	if results == nil {
		results = []ImportRowResult{}
	}
	return results, err
}

func correctText(opts []domain.Option) string {
	var parts []string
	for i, o := range opts {
		if o.Correct {
			parts = append(parts, strconv.Itoa(i+1)+". "+o.Text)
		}
	}
	return strings.Join(parts, "; ")
}

func countRows(rows []ImportRowResult) map[string]int {
	m := map[string]int{}
	for _, r := range rows {
		m[r.Status]++
	}
	return m
}

// existingByHash looks up hashes in groups of 90, including soft-deleted rows; active rows win.
func (s *Service) existingByHash(ctx context.Context, hashes []string) (map[string]store.Row, error) {
	out := map[string]store.Row{}
	for _, chunk := range store.Chunks(hashes, store.MaxParams) {
		rows, err := s.DB.Query(ctx, "SELECT id, content_hash, options_json, type, deleted_at FROM questions WHERE content_hash IN ("+
			store.Placeholders(len(chunk))+") ORDER BY (deleted_at IS NULL) ASC", store.Anys(chunk)...)
		if err != nil {
			return nil, err
		}
		for _, r := range rows { // active rows come last and overwrite deleted ones
			out[r.Str("content_hash")] = r
		}
	}
	return out, nil
}

// CommitImportChunk inserts the rows previewed as "new" (one D1 batch per chunk, spec 13.3).
// The browser re-sends the same chunks; Final marks the batch committed.
func (s *Service) CommitImportChunk(ctx context.Context, a *Actor, batchID string, c ImportChunk) (ImportBatchView, error) {
	if c.size() > excel.ChunkRows {
		return ImportBatchView{}, domain.ErrInvalid("rows", "Send at most 100 rows per request")
	}
	b, rep, err := s.loadBatch(ctx, batchID)
	if err != nil {
		return ImportBatchView{}, err
	}
	if b.Str("status") != "validated" {
		return ImportBatchView{}, domain.ErrConflict("This import has already been committed or undone")
	}
	index := map[string]int{}
	for i, r := range rep.Rows {
		index[r.Sheet+":"+strconv.Itoa(r.Row)] = i
	}
	items := validateChunk(c)
	var hashes []string
	for _, v := range items {
		if len(v.errs) == 0 {
			hashes = append(hashes, v.q.Hash)
		}
	}
	existing, err := s.existingByHash(ctx, hashes)
	if err != nil {
		return ImportBatchView{}, err
	}
	tr := newTaxResolver(s, a)
	fileName := b.Str("file_name")
	for _, v := range items {
		i, ok := index[v.sheet+":"+strconv.Itoa(v.row)]
		if !ok || rep.Rows[i].Status != RowNew || len(v.errs) > 0 || rep.Rows[i].Hash != v.q.Hash {
			continue
		}
		if ex, ok := existing[v.q.Hash]; ok && ex.Str("deleted_at") == "" {
			rep.Rows[i].Status, rep.Rows[i].ExistingID = RowDuplicate, ex.Str("id") // added meanwhile
			continue
		}
		subj, topic, err := tr.classifications(ctx, v.q.Subject, v.q.Topic)
		if err != nil {
			return ImportBatchView{}, err
		}
		tags, err := tr.tags(ctx, v.q.Tags)
		if err != nil {
			return ImportBatchView{}, err
		}
		sheetName := excel.SheetMCQ
		if v.sheet == "descriptive" {
			sheetName = excel.SheetDescriptive
		}
		ref := fileName + "#" + sheetName + "#"
		if v.slNo != "" {
			ref += "Sl No " + v.slNo
		} else {
			ref += "row " + strconv.Itoa(v.row)
		}
		id := platform.NewID()
		bid := batchID
		if err := s.DB.Batch(ctx, s.insertQuestionStmts(a, id, v.q, subj, topic, tags, "active", "all_or_nothing", &bid, ref)...); err != nil {
			if store.IsUniqueViolation(err) {
				rep.Rows[i].Status = RowDuplicate
				continue
			}
			return ImportBatchView{}, err
		}
		rep.Rows[i].Status, rep.Rows[i].QuestionID = RowInserted, id
	}
	counts := countRows(rep.Rows)
	status := "validated"
	var stmts []store.Stmt
	if c.Final {
		status = "committed"
		stmts = append(stmts, s.audit(a, "imports.commit", "import_batch", batchID, nil, counts))
	}
	stmts = append([]store.Stmt{store.S(`UPDATE import_batches SET report_json = ?, status = ?, inserted_rows = ?, duplicate_rows = ?, invalid_rows = ?,
		updated_at = ?, updated_by = ? WHERE id = ?`, store.MustJSON(rep), status, counts[RowInserted],
		counts[RowDuplicate]+counts[RowDuplicateFile]+counts[RowAnswerConflict]+counts[RowDeletedMatch], counts[RowInvalid], s.nowS(), a.UserID, batchID)}, stmts...)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return ImportBatchView{}, err
	}
	return s.GetImport(ctx, batchID, false)
}

// GetImport returns a batch, optionally with row results.
func (s *Service) GetImport(ctx context.Context, id string, withRows bool) (ImportBatchView, error) {
	r, _, err := s.loadBatch(ctx, id)
	if err != nil {
		return ImportBatchView{}, err
	}
	return batchFromRow(r, withRows), nil
}

// ListImports returns the import history.
func (s *Service) ListImports(ctx context.Context, cursor string, limit int) (Page[ImportBatchView], error) {
	limit = clampLimit(limit)
	offset, _ := strconv.Atoi(cursor)
	rows, err := s.DB.Query(ctx, `SELECT b.*, u.full_name FROM import_batches b LEFT JOIN users u ON u.id = b.created_by
		WHERE b.deleted_at IS NULL ORDER BY b.created_at DESC LIMIT ? OFFSET ?`, limit+1, offset)
	if err != nil {
		return Page[ImportBatchView]{}, err
	}
	p := Page[ImportBatchView]{Items: []ImportBatchView{}}
	for i, r := range rows {
		if i == limit {
			p.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		p.Items = append(p.Items, batchFromRow(r, false))
	}
	return p, nil
}

// UndoImport soft-deletes the batch's questions that are not used in any paper (IMP-08).
func (s *Service) UndoImport(ctx context.Context, a *Actor, id string) (map[string]int, error) {
	b, _, err := s.loadBatch(ctx, id)
	if err != nil {
		return nil, err
	}
	if b.Str("status") != "committed" {
		return nil, domain.ErrConflict("Only committed imports can be undone")
	}
	cnt, err := s.DB.One(ctx, `SELECT
		SUM(CASE WHEN EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = q.id) THEN 1 ELSE 0 END) AS used,
		COUNT(*) AS total FROM questions q WHERE q.import_batch_id = ? AND q.deleted_at IS NULL`, id)
	if err != nil {
		return nil, err
	}
	now := s.nowS()
	err = s.DB.Batch(ctx,
		store.S(`UPDATE questions SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE import_batch_id = ? AND deleted_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = questions.id)`, now, a.UserID, id),
		store.S("UPDATE import_batches SET status = 'undone', updated_at = ?, updated_by = ? WHERE id = ?", now, a.UserID, id),
		s.audit(a, "imports.undo", "import_batch", id, nil, nil))
	return map[string]int{"deleted": cnt.Int("total") - cnt.Int("used"), "keptBecauseUsed": cnt.Int("used")}, err
}
