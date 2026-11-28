package service

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// RoomView is an online session as seen by staff.
type RoomView struct {
	StaffAccess
	PaperSets             []string   `json:"paperSets,omitempty"`
	ID                    string     `json:"id"`
	PaperID               string     `json:"paperId"`
	PaperPublicID         string     `json:"paperPublicId"`
	PaperTitle            string     `json:"paperTitle"`
	Code                  string     `json:"code"`
	Title                 string     `json:"title"`
	Status                string     `json:"status"`
	OpensAt               *string    `json:"opensAt"`
	ClosesAt              *string    `json:"closesAt"`
	DurationMinutes       *int       `json:"durationMinutes"`
	OpenedAt              *string    `json:"openedAt"`
	ClosedAt              *string    `json:"closedAt"`
	AccessMode            string     `json:"accessMode"`
	SetMode               string     `json:"setMode"`
	SetCode               *string    `json:"setCode"`
	MaxAttempts           int        `json:"maxAttempts"`
	ShuffleQuestions      bool       `json:"shuffleQuestions"`
	ShuffleOptions        bool       `json:"shuffleOptions"`
	NegativeMark          float64    `json:"negativeMark"`
	UseQuestionDeductions bool       `json:"useQuestionDeductions"`
	ResultsVisibility     string     `json:"resultsVisibility"`
	ShowCorrectAnswers    bool       `json:"showCorrectAnswers"`
	CreatedAt             string     `json:"createdAt"`
	CreatedBy             string     `json:"createdBy"`
	CreatedByName         string     `json:"createdByName,omitempty"`
	Version               int        `json:"version"`
	Counts                RoomCounts `json:"counts"`
	ServerTime            string     `json:"serverTime"`
}

// RoomCounts is the monitor summary (RM-11).
type RoomCounts struct {
	Joined      int `json:"joined"`
	Writing     int `json:"writing"`
	Submitted   int `json:"submitted"`
	Graded      int `json:"graded"`
	TabSwitches int `json:"tabSwitches"`
}

const roomSelect = `SELECT r.*, p.public_id AS paper_public_id, p.title AS paper_title, u.full_name AS created_by_name
	FROM rooms r JOIN papers p ON p.id = r.paper_id LEFT JOIN users u ON u.id = r.created_by`

func roomFromRow(r store.Row) RoomView {
	return RoomView{ID: r.Str("id"), PaperID: r.Str("paper_id"), PaperPublicID: r.Str("paper_public_id"), PaperTitle: r.Str("paper_title"),
		Code: r.Str("code"), Title: r.Str("title"), Status: r.Str("status"), OpensAt: r.NStr("opens_at"), ClosesAt: r.NStr("closes_at"),
		DurationMinutes: r.NInt("duration_minutes"), OpenedAt: r.NStr("opened_at"), ClosedAt: r.NStr("closed_at"),
		AccessMode: r.Str("access_mode"), SetMode: r.Str("set_mode"), SetCode: r.NStr("set_code"), MaxAttempts: r.Int("max_attempts"),
		ShuffleQuestions: r.Bool("shuffle_questions"), ShuffleOptions: r.Bool("shuffle_options"), NegativeMark: r.Float("negative_mark"),
		UseQuestionDeductions: r.Bool("use_question_deductions"),
		ResultsVisibility:     r.Str("results_visibility"), ShowCorrectAnswers: r.Bool("show_correct_answers"), CreatedAt: r.Str("created_at"),
		CreatedBy: r.Str("created_by"), CreatedByName: r.Str("created_by_name"), Version: r.Int("version")}
}

// applyDue applies any due open/close change lazily, in the request that reads the room (spec 20.1).
func (s *Service) applyDue(ctx context.Context, r store.Row) (store.Row, error) {
	now := s.now()
	next, at, ok := domain.DueTransition(domain.RoomTimes{Status: r.Str("status"), OpensAt: parseTP(r.NStr("opens_at")), ClosesAt: parseTP(r.NStr("closes_at"))}, now)
	if ok {
		stmts := s.transitionStmts(r.Str("id"), r.Str("status"), next, at)
		if err := s.DB.Batch(ctx, stmts...); err != nil {
			return nil, err
		}
		r["status"] = next
	}
	// Attempts whose own deadline passed (plus 30 s grace) are submitted automatically.
	if _, err := s.DB.Exec(ctx, `UPDATE attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ?
		WHERE room_id = ? AND status = 'in_progress' AND deadline_at IS NOT NULL AND deadline_at < ?`,
		ts(now), r.Str("id"), ts(now.Add(-30*time.Second))); err != nil {
		return nil, err
	}
	return r, nil
}

func (s *Service) transitionStmts(roomID, from, to string, at time.Time) []store.Stmt {
	now := s.nowS()
	sys := &Actor{Role: "system"}
	switch to {
	case domain.RoomOpen:
		return []store.Stmt{
			store.S("UPDATE rooms SET status = 'open', opened_at = COALESCE(opened_at, ?), updated_at = ?, version = version + 1 WHERE id = ? AND status = ?", ts(at), now, roomID, from),
			s.audit(sys, "rooms.open", "room", roomID, nil, map[string]string{"by": "schedule"})}
	case domain.RoomClosed:
		return []store.Stmt{
			store.S("UPDATE rooms SET status = 'closed', closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND status = ?", ts(at), now, roomID, from),
			store.S("UPDATE attempts SET status = 'auto_submitted', submitted_at = ?, updated_at = ? WHERE room_id = ? AND status = 'in_progress'", ts(at), now, roomID),
			s.audit(sys, "rooms.close", "room", roomID, nil, map[string]string{"by": "schedule"})}
	}
	return nil
}

func (s *Service) loadRoom(ctx context.Context, a *Actor, id, action string) (store.Row, error) {
	r, err := s.DB.One(ctx, roomSelect+" WHERE r.id = ? AND r.deleted_at IS NULL", id)
	if err != nil {
		return nil, err
	}
	if r == nil {
		return nil, domain.ErrNotFound("Session")
	}
	access, visible, err := s.staffAccess(ctx, a, "rooms", id, r.Str("created_by"))
	if err != nil {
		return nil, err
	}
	if !visible {
		return nil, domain.ErrNotFound("Session") // 404 for cross-owner access (spec 10)
	}
	if (action == "edit" && !access.CanEdit) || (action == "delete" && !access.CanShare) || (action == "grade" && !access.CanGrade) {
		return nil, domain.ErrForbidden("You do not have permission for this session action")
	}
	return s.applyDue(ctx, r)
}

func (s *Service) roomView(ctx context.Context, a *Actor, r store.Row) (RoomView, error) {
	v := roomFromRow(r)
	v.ServerTime = s.nowS()
	c, err := s.roomCounts(ctx, v.ID)
	if err != nil {
		return v, err
	}
	v.Counts = c
	v.StaffAccess, _, err = s.staffAccess(ctx, a, "rooms", v.ID, r.Str("created_by"))
	return v, err
}

func (s *Service) roomCounts(ctx context.Context, roomID string) (RoomCounts, error) {
	rows, err := s.DB.Query(ctx, "SELECT status, COUNT(*) AS n, SUM(tab_switch_count) AS tabs FROM attempts WHERE room_id = ? AND deleted_at IS NULL GROUP BY status", roomID)
	var c RoomCounts
	if err != nil {
		return c, err
	}
	for _, r := range rows {
		n := r.Int("n")
		c.Joined += n
		c.TabSwitches += r.Int("tabs")
		switch r.Str("status") {
		case domain.AttemptInProgress:
			c.Writing += n
		case domain.AttemptGraded:
			c.Graded += n
			c.Submitted += n
		default:
			c.Submitted += n
		}
	}
	return c, nil
}

// RoomInput creates or edits a session. For times, nil = unchanged (edit) and "" = clear.
type RoomInput struct {
	PaperID               string   `json:"paperId"`
	Title                 string   `json:"title"`
	OpensAt               *string  `json:"opensAt"`
	ClosesAt              *string  `json:"closesAt"`
	DurationMinutes       *int     `json:"durationMinutes"`
	ClearDuration         bool     `json:"clearDuration"`
	AccessMode            string   `json:"accessMode"`
	SetMode               string   `json:"setMode"`
	SetCode               string   `json:"setCode"`
	MaxAttempts           int      `json:"maxAttempts"`
	ShuffleQuestions      *bool    `json:"shuffleQuestions"`
	ShuffleOptions        *bool    `json:"shuffleOptions"`
	NegativeMark          *float64 `json:"negativeMark"`
	UseQuestionDeductions *bool    `json:"useQuestionDeductions"`
	ResultsVisibility     string   `json:"resultsVisibility"`
	ShowCorrectAnswers    *bool    `json:"showCorrectAnswers"`
	Version               int      `json:"version"`
}

func parseOptTime(field string, p *string) (*time.Time, error) {
	if p == nil || strings.TrimSpace(*p) == "" {
		return nil, nil
	}
	t, err := platform.ParseTime(strings.TrimSpace(*p))
	if err != nil {
		return nil, domain.ErrInvalid(field, "Enter a valid date and time")
	}
	return &t, nil
}

// CreateRoom creates a session from a paper; the paper is finalised so the session never changes (RM-01).
func (s *Service) CreateRoom(ctx context.Context, a *Actor, in RoomInput) (RoomView, error) {
	p, err := s.loadPaperForEdit(ctx, a, in.PaperID)
	if err != nil {
		return RoomView{}, err
	}
	opens, err := parseOptTime("opensAt", in.OpensAt)
	if err != nil {
		return RoomView{}, err
	}
	closes, err := parseOptTime("closesAt", in.ClosesAt)
	if err != nil {
		return RoomView{}, err
	}
	if err := validateRoomTimes(opens, closes, s.now(), true); err != nil {
		return RoomView{}, err
	}
	if in.DurationMinutes != nil && (*in.DurationMinutes < 1 || *in.DurationMinutes > 600) {
		return RoomView{}, domain.ErrInvalid("durationMinutes", "Time limit must be 1 to 600 minutes")
	}
	access := in.AccessMode
	if access != "login_required" {
		access = "guest_allowed"
	}
	setMode := in.SetMode
	if setMode != "random" {
		setMode = "single"
	}
	setCode := strings.ToUpper(strings.TrimSpace(in.SetCode))
	if setCode == "" {
		setCode = "A"
	}
	if r, err := s.DB.One(ctx, "SELECT 1 AS ok FROM paper_sets WHERE paper_id = ? AND set_code = ?", p.ID, setCode); err != nil {
		return RoomView{}, err
	} else if r == nil {
		return RoomView{}, domain.ErrInvalid("setCode", "This paper has no set "+setCode)
	}
	maxAttempts := in.MaxAttempts
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	neg := 0.0
	if in.NegativeMark != nil {
		if !validDeduction(*in.NegativeMark) {
			return RoomView{}, domain.ErrInvalid("negativeMark", "Deduction must be between 0 and 100")
		}
		neg = domain.Round2(*in.NegativeMark)
	}
	vis := in.ResultsVisibility
	if vis != "immediate" && vis != "never" {
		vis = "after_close"
	}
	status := domain.RoomDraft
	if opens != nil {
		status = domain.RoomScheduled
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = p.Title
	}
	var stmts []store.Stmt
	if p.Status != "finalised" {
		stmts = append(stmts, s.finaliseStmts(a, p)...)
	}
	id := platform.NewID()
	now := s.nowS()
	var created bool
	for attempt := 0; attempt < 6 && !created; attempt++ {
		code := domain.NewRoomCode()
		all := append(append([]store.Stmt{}, stmts...),
			store.S(`INSERT INTO rooms(id, paper_id, code, title, status, opens_at, closes_at, duration_minutes, access_mode, set_mode, set_code,
				max_attempts, shuffle_questions, shuffle_options, negative_mark, results_visibility, show_correct_answers, created_at, created_by, updated_at, updated_by, use_question_deductions)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, p.ID, code, title, status, tsp(opens), tsp(closes),
				in.DurationMinutes, access, setMode, setCode, maxAttempts, boolOr(in.ShuffleQuestions, true), boolOr(in.ShuffleOptions, true), neg, vis,
				boolOr(in.ShowCorrectAnswers, false), now, a.UserID, now, a.UserID, boolOr(in.UseQuestionDeductions, in.NegativeMark == nil)),
			s.audit(a, "rooms.create", "room", id, nil, map[string]string{"paper": p.PublicID, "code": code}))
		err := s.DB.Batch(ctx, all...)
		if err == nil {
			created = true
			break
		}
		if !store.IsUniqueViolation(err) {
			return RoomView{}, err
		}
	}
	if !created {
		return RoomView{}, domain.ErrConflict("Could not allocate a session code, please try again")
	}
	r, err := s.loadRoom(ctx, a, id, "view")
	if err != nil {
		return RoomView{}, err
	}
	return s.roomView(ctx, a, r)
}

func boolOr(p *bool, d bool) bool {
	if p == nil {
		return d
	}
	return *p
}

func validateRoomTimes(opens, closes *time.Time, now time.Time, creating bool) error {
	if opens != nil && closes != nil && !closes.After(*opens) {
		return domain.ErrInvalid("closesAt", "Closing time must be after the opening time")
	}
	if creating && closes != nil && !closes.After(now) {
		return domain.ErrInvalid("closesAt", "Closing time must be in the future")
	}
	return nil
}

// GetRoom returns a session with counts.
func (s *Service) GetRoom(ctx context.Context, a *Actor, id string) (RoomView, error) {
	r, err := s.loadRoom(ctx, a, id, "view")
	if err != nil {
		return RoomView{}, err
	}
	v, err := s.roomView(ctx, a, r)
	if err != nil || !v.CanEdit {
		return v, err
	}
	sets, err := s.DB.Query(ctx, "SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY set_code", v.PaperID)
	if err != nil {
		return RoomView{}, err
	}
	for _, row := range sets {
		v.PaperSets = append(v.PaperSets, row.Str("set_code"))
	}
	return v, nil
}

// ListRooms lists sessions (own for setters).
func (s *Service) ListRooms(ctx context.Context, a *Actor, status, paperID, cursor string, limit int) (Page[RoomView], error) {
	where := []string{"r.deleted_at IS NULL"}
	var args []any
	if !a.Can(domain.PermRoomsManageAll) {
		shared, shareArgs := sharedWhere("rooms", "r.id", a)
		where, args = append(where, "(r.created_by = ? OR "+shared+")"), append(append(args, a.UserID), shareArgs...)
	}
	if status != "" {
		where, args = append(where, "r.status = ?"), append(args, status)
	}
	if paperID != "" {
		where, args = append(where, "r.paper_id = ?"), append(args, paperID)
	}
	limit = clampLimit(limit)
	offset, _ := strconv.Atoi(cursor)
	rows, err := s.DB.Query(ctx, roomSelect+" WHERE "+strings.Join(where, " AND ")+" ORDER BY r.created_at DESC LIMIT ? OFFSET ?", append(args, limit+1, offset)...)
	if err != nil {
		return Page[RoomView]{}, err
	}
	p := Page[RoomView]{Items: []RoomView{}}
	for i, r := range rows {
		if i == limit {
			p.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		if r, err = s.applyDue(ctx, r); err != nil {
			return p, err
		}
		v, err := s.roomView(ctx, a, r)
		if err != nil {
			return p, err
		}
		p.Items = append(p.Items, v)
	}
	return p, nil
}

// UpdateRoom edits settings. While open, only the closing time, title and result settings change;
// changing the closing time recalculates the deadlines of attempts in progress (RM-03).
func (s *Service) UpdateRoom(ctx context.Context, a *Actor, id string, in RoomInput) (RoomView, error) {
	r, err := s.loadRoom(ctx, a, id, "edit")
	if err != nil {
		return RoomView{}, err
	}
	if in.Version != 0 && in.Version != r.Int("version") {
		return RoomView{}, domain.ErrVersionConflict(roomFromRow(r))
	}
	status := r.Str("status")
	opens, closes := parseTP(r.NStr("opens_at")), parseTP(r.NStr("closes_at"))
	duration := r.NInt("duration_minutes")
	if in.OpensAt != nil {
		if status == domain.RoomOpen || status == domain.RoomClosed || status == domain.RoomArchived {
			if strings.TrimSpace(*in.OpensAt) != "" && (opens == nil || *in.OpensAt != ts(*opens)) {
				if t, _ := parseOptTime("opensAt", in.OpensAt); t == nil || opens == nil || !t.Equal(*opens) {
					return RoomView{}, domain.ErrConflict("The opening time cannot be changed after the session has opened")
				}
			}
		} else if opens, err = parseOptTime("opensAt", in.OpensAt); err != nil {
			return RoomView{}, err
		}
	}
	if in.ClosesAt != nil {
		if status == domain.RoomClosed || status == domain.RoomArchived {
			return RoomView{}, domain.ErrConflict("The session is closed")
		}
		if closes, err = parseOptTime("closesAt", in.ClosesAt); err != nil {
			return RoomView{}, err
		}
		if closes != nil && !closes.After(s.now()) {
			return RoomView{}, domain.ErrInvalid("closesAt", "Closing time must be in the future (use Close now to end it)")
		}
	}
	if err := validateRoomTimes(opens, closes, s.now(), false); err != nil {
		return RoomView{}, err
	}
	if in.ClearDuration {
		duration = nil
	} else if in.DurationMinutes != nil {
		if *in.DurationMinutes < 1 || *in.DurationMinutes > 600 {
			return RoomView{}, domain.ErrInvalid("durationMinutes", "Time limit must be 1 to 600 minutes")
		}
		duration = in.DurationMinutes
	}
	if status == domain.RoomDraft || status == domain.RoomScheduled {
		if opens != nil {
			status = domain.RoomScheduled
		} else {
			status = domain.RoomDraft
		}
	}
	v := roomFromRow(r)
	if t := strings.TrimSpace(in.Title); t != "" {
		v.Title = t
	}
	if in.ResultsVisibility == "immediate" || in.ResultsVisibility == "after_close" || in.ResultsVisibility == "never" {
		v.ResultsVisibility = in.ResultsVisibility
	}
	if in.ShowCorrectAnswers != nil {
		v.ShowCorrectAnswers = *in.ShowCorrectAnswers
	}
	editableSetup := r.Str("status") == domain.RoomDraft || r.Str("status") == domain.RoomScheduled
	if editableSetup {
		if in.AccessMode == "guest_allowed" || in.AccessMode == "login_required" {
			v.AccessMode = in.AccessMode
		}
		if in.SetMode == "single" || in.SetMode == "random" {
			v.SetMode = in.SetMode
		}
		if in.SetCode != "" {
			c := strings.ToUpper(in.SetCode)
			v.SetCode = &c
		}
		if in.MaxAttempts >= 1 {
			v.MaxAttempts = in.MaxAttempts
		}
		v.ShuffleQuestions = boolOr(in.ShuffleQuestions, v.ShuffleQuestions)
		v.ShuffleOptions = boolOr(in.ShuffleOptions, v.ShuffleOptions)
		if in.NegativeMark != nil {
			if !validDeduction(*in.NegativeMark) {
				return RoomView{}, domain.ErrInvalid("negativeMark", "Deduction must be between 0 and 100")
			}
			v.NegativeMark = domain.Round2(*in.NegativeMark)
			v.UseQuestionDeductions = false
		}
		v.UseQuestionDeductions = boolOr(in.UseQuestionDeductions, v.UseQuestionDeductions)
	}
	now := s.nowS()
	stmts := []store.Stmt{store.S(`UPDATE rooms SET title = ?, status = ?, opens_at = ?, closes_at = ?, duration_minutes = ?, access_mode = ?, set_mode = ?,
		set_code = ?, max_attempts = ?, shuffle_questions = ?, shuffle_options = ?, negative_mark = ?, results_visibility = ?, show_correct_answers = ?,
		use_question_deductions = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?`, v.Title, status, tsp(opens), tsp(closes), duration, v.AccessMode, v.SetMode,
		v.SetCode, v.MaxAttempts, v.ShuffleQuestions, v.ShuffleOptions, v.NegativeMark, v.ResultsVisibility, v.ShowCorrectAnswers, v.UseQuestionDeductions, now, a.UserID, id)}
	if r.Str("status") == domain.RoomOpen {
		atts, err := s.DB.Query(ctx, "SELECT id, started_at FROM attempts WHERE room_id = ? AND status = 'in_progress'", id)
		if err != nil {
			return RoomView{}, err
		}
		for _, at := range atts {
			st := parseTP(at.NStr("started_at"))
			if st == nil {
				continue
			}
			stmts = append(stmts, store.S("UPDATE attempts SET deadline_at = ?, updated_at = ? WHERE id = ?", tsp(domain.AttemptDeadline(*st, duration, closes)), now, at.Str("id")))
		}
	}
	stmts = append(stmts, s.audit(a, "rooms.update", "room", id, roomFromRow(r), in))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return RoomView{}, err
	}
	return s.GetRoom(ctx, a, id)
}

// OpenRoom opens a session now (RM-03).
func (s *Service) OpenRoom(ctx context.Context, a *Actor, id string) (RoomView, error) {
	r, err := s.loadRoom(ctx, a, id, "edit")
	if err != nil {
		return RoomView{}, err
	}
	st := r.Str("status")
	if st == domain.RoomOpen {
		return s.roomView(ctx, a, r)
	}
	if st != domain.RoomDraft && st != domain.RoomScheduled {
		return RoomView{}, domain.ErrConflict("A closed session cannot be opened again")
	}
	if c := parseTP(r.NStr("closes_at")); c != nil && !c.After(s.now()) {
		return RoomView{}, domain.ErrConflict("The closing time has passed; change it first")
	}
	now := s.nowS()
	if err := s.DB.Batch(ctx, store.S("UPDATE rooms SET status = 'open', opened_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?", now, now, a.UserID, id),
		s.audit(a, "rooms.open", "room", id, nil, map[string]string{"by": "manual"})); err != nil {
		return RoomView{}, err
	}
	return s.GetRoom(ctx, a, id)
}

// CloseRoom closes now and auto-submits attempts in progress with their saved answers (RM-04).
func (s *Service) CloseRoom(ctx context.Context, a *Actor, id string) (RoomView, error) {
	r, err := s.loadRoom(ctx, a, id, "edit")
	if err != nil {
		return RoomView{}, err
	}
	st := r.Str("status")
	if st == domain.RoomClosed || st == domain.RoomArchived {
		return s.roomView(ctx, a, r)
	}
	now := s.nowS()
	if err := s.DB.Batch(ctx,
		store.S("UPDATE rooms SET status = 'closed', closed_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?", now, now, a.UserID, id),
		store.S("UPDATE attempts SET status = 'auto_submitted', submitted_at = ?, updated_at = ? WHERE room_id = ? AND status = 'in_progress'", now, now, id),
		s.audit(a, "rooms.close", "room", id, nil, map[string]string{"by": "manual"})); err != nil {
		return RoomView{}, err
	}
	if _, err := s.gradePending(ctx, id, 25); err != nil {
		return RoomView{}, err
	}
	return s.GetRoom(ctx, a, id)
}

// ArchiveRoom archives a closed session.
func (s *Service) ArchiveRoom(ctx context.Context, a *Actor, id string) (RoomView, error) {
	r, err := s.loadRoom(ctx, a, id, "edit")
	if err != nil {
		return RoomView{}, err
	}
	if r.Str("status") != domain.RoomClosed {
		return RoomView{}, domain.ErrConflict("Only closed sessions can be archived")
	}
	if err := s.DB.Batch(ctx, store.S("UPDATE rooms SET status = 'archived', updated_at = ?, version = version + 1 WHERE id = ?", s.nowS(), id),
		s.audit(a, "rooms.archive", "room", id, nil, nil)); err != nil {
		return RoomView{}, err
	}
	return s.GetRoom(ctx, a, id)
}

// DeleteRoom soft-deletes a session that is not open.
func (s *Service) DeleteRoom(ctx context.Context, a *Actor, id string) error {
	r, err := s.loadRoom(ctx, a, id, "delete")
	if err != nil {
		return err
	}
	if r.Str("status") == domain.RoomOpen {
		return domain.ErrConflict("Close the session before deleting it")
	}
	return s.DB.Batch(ctx, store.S("UPDATE rooms SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "rooms.delete", "room", id, nil, nil))
}

// ---------- Grading and results ----------

type answerVal struct {
	Sel  []int   `json:"sel,omitempty"`
	Text *string `json:"text,omitempty"`
}

type gradeVal struct {
	Marks    float64 `json:"marks"`
	Feedback string  `json:"feedback,omitempty"`
	By       string  `json:"by,omitempty"`
	At       string  `json:"at,omitempty"`
}

type layoutItem struct {
	ID      string `json:"id"`
	Section string `json:"section"`
	Opts    []int  `json:"opts,omitempty"`
}

type attemptLayout struct {
	Items []layoutItem `json:"items"`
}

// scoreAttempt computes MCQ and descriptive scores; graded is true when nothing is pending.
func effectiveDeduction(it PaperItem, room store.Row) float64 {
	if it.Section != "mcq" {
		return 0
	}
	if room.Bool("use_question_deductions") {
		return it.NegativeMark
	}
	return room.Float("negative_mark")
}

func scoreAttempt(r store.Row, items map[string]PaperItem, room store.Row) (mcq, desc float64, graded bool) {
	var answers map[string]answerVal
	var grades map[string]gradeVal
	var layout attemptLayout
	_ = r.JSON("answers_json", &answers)
	_ = r.JSON("grading_json", &grades)
	_ = r.JSON("layout_json", &layout)
	graded = true
	for _, li := range layout.Items {
		it, ok := items[li.ID]
		if !ok {
			continue
		}
		if it.Section == "mcq" {
			mcq += domain.GradeMCQ(it.Options, answers[li.ID].Sel, it.Marks, scoringOf(it), effectiveDeduction(it, room))
			continue
		}
		g, ok := grades[li.ID]
		if !ok {
			ans := answers[li.ID]
			if ans.Text == nil || strings.TrimSpace(*ans.Text) == "" {
				continue // unanswered descriptive questions score 0 and need no grading
			}
			graded = false
			continue
		}
		desc += g.Marks
	}
	if mcq < 0 {
		mcq = 0 // a score never goes below 0 (spec 5.1)
	}
	return domain.Round2(mcq), domain.Round2(desc), graded
}

func scoringOf(it PaperItem) string {
	if it.Type == domain.TypeMCQMulti && it.ScoringMode == "partial" {
		return "partial"
	}
	return "all_or_nothing"
}

func (s *Service) roomItems(ctx context.Context, paperID string) (map[string]PaperItem, []PaperItem, error) {
	list, err := s.paperItems(ctx, paperID)
	if err != nil {
		return nil, nil, err
	}
	m := map[string]PaperItem{}
	for _, it := range list {
		m[it.ID] = it
	}
	return m, list, nil
}

// gradePending grades submitted attempts that have no score yet, in small groups (spec 7.5).
func (s *Service) gradePending(ctx context.Context, roomID string, limit int) (int, error) {
	room, err := s.DB.One(ctx, "SELECT paper_id, negative_mark, use_question_deductions FROM rooms WHERE id = ?", roomID)
	if err != nil || room == nil {
		return 0, err
	}
	rows, err := s.DB.Query(ctx, `SELECT * FROM attempts WHERE room_id = ? AND status IN ('submitted','auto_submitted') AND mcq_score IS NULL LIMIT ?`, roomID, limit)
	if err != nil || len(rows) == 0 {
		return 0, err
	}
	items, _, err := s.roomItems(ctx, room.Str("paper_id"))
	if err != nil {
		return 0, err
	}
	var stmts []store.Stmt
	for _, r := range rows {
		stmts = append(stmts, s.scoreStmt(r, items, room))
	}
	return len(rows), s.DB.Batch(ctx, stmts...)
}

func (s *Service) scoreStmt(r store.Row, items map[string]PaperItem, room store.Row) store.Stmt {
	mcq, desc, graded := scoreAttempt(r, items, room)
	status := r.Str("status")
	if graded && status != domain.AttemptInProgress {
		status = domain.AttemptGraded
	}
	return store.S("UPDATE attempts SET mcq_score = ?, descriptive_score = ?, total_score = ?, status = ?, updated_at = ? WHERE id = ?",
		mcq, desc, domain.Round2(mcq+desc), status, s.nowS(), r.Str("id"))
}

// ResultRow is one participant in the results table (RM-10).
type ResultRow struct {
	AttemptID        string   `json:"attemptId"`
	Name             string   `json:"name"`
	Email            string   `json:"email,omitempty"`
	RollNumber       string   `json:"rollNumber,omitempty"`
	Guest            bool     `json:"guest"`
	AttemptNo        int      `json:"attemptNo"`
	SetCode          string   `json:"setCode"`
	Status           string   `json:"status"`
	StartedAt        string   `json:"startedAt"`
	SubmittedAt      *string  `json:"submittedAt"`
	TimeTakenSeconds *int     `json:"timeTakenSeconds"`
	MCQScore         *float64 `json:"mcqScore"`
	DescriptiveScore *float64 `json:"descriptiveScore"`
	TotalScore       *float64 `json:"totalScore"`
	MaxScore         float64  `json:"maxScore"`
	TabSwitches      int      `json:"tabSwitches"`
}

// QuestionStat is per-question accuracy.
type QuestionStat struct {
	ItemID   string  `json:"itemId"`
	Number   int     `json:"number"`
	Section  string  `json:"section"`
	Stem     string  `json:"stem"`
	Marks    float64 `json:"marks"`
	Answered int     `json:"answered"`
	Correct  int     `json:"correct"`
	Accuracy float64 `json:"accuracy"`
	AvgMarks float64 `json:"averageMarks"`
}

// RoomResults is the results page data; Excel is built in the browser.
type RoomResults struct {
	Room      RoomView       `json:"room"`
	Rows      []ResultRow    `json:"rows"`
	Questions []QuestionStat `json:"questions"`
}

// GetRoomResults returns scores, statuses, times and per-question accuracy.
func (s *Service) GetRoomResults(ctx context.Context, a *Actor, id string) (RoomResults, error) {
	r, err := s.loadRoom(ctx, a, id, "view")
	if err != nil {
		return RoomResults{}, err
	}
	for i := 0; i < 8; i++ { // grade any pending attempts in small groups
		n, err := s.gradePending(ctx, id, 25)
		if err != nil {
			return RoomResults{}, err
		}
		if n < 25 {
			break
		}
	}
	room, err := s.roomView(ctx, a, r)
	if err != nil {
		return RoomResults{}, err
	}
	rows, err := s.DB.Query(ctx, `SELECT a.*, u.full_name, u.email, u.roll_number FROM attempts a LEFT JOIN users u ON u.id = a.user_id
		WHERE a.room_id = ? AND a.deleted_at IS NULL ORDER BY a.started_at`, id)
	if err != nil {
		return RoomResults{}, err
	}
	items, list, err := s.roomItems(ctx, r.Str("paper_id"))
	if err != nil {
		return RoomResults{}, err
	}
	res := RoomResults{Room: room, Rows: []ResultRow{}, Questions: []QuestionStat{}}
	stats := map[string]*QuestionStat{}
	for i, it := range list {
		qs := &QuestionStat{ItemID: it.ID, Number: i + 1, Section: it.Section, Stem: truncate(it.Stem, 120), Marks: it.Marks}
		stats[it.ID] = qs
	}
	for _, at := range rows {
		row := ResultRow{AttemptID: at.Str("id"), Guest: at.Str("user_id") == "", AttemptNo: at.Int("attempt_no"), SetCode: at.Str("set_code"),
			Status: at.Str("status"), StartedAt: at.Str("started_at"), SubmittedAt: at.NStr("submitted_at"), MCQScore: at.NFloat("mcq_score"),
			DescriptiveScore: at.NFloat("descriptive_score"), TotalScore: at.NFloat("total_score"), MaxScore: at.Float("max_score"),
			TabSwitches: at.Int("tab_switch_count")}
		if row.Guest {
			row.Name, row.RollNumber = at.Str("guest_name"), at.Str("guest_roll_number")
		} else {
			row.Name, row.Email, row.RollNumber = at.Str("full_name"), at.Str("email"), at.Str("roll_number")
		}
		if st, sub := parseTP(at.NStr("started_at")), parseTP(at.NStr("submitted_at")); st != nil && sub != nil {
			secs := int(sub.Sub(*st).Seconds())
			row.TimeTakenSeconds = &secs
		}
		res.Rows = append(res.Rows, row)
		if row.Status == domain.AttemptInProgress {
			continue
		}
		var answers map[string]answerVal
		var grades map[string]gradeVal
		_ = at.JSON("answers_json", &answers)
		_ = at.JSON("grading_json", &grades)
		for itemID, ans := range answers {
			it, ok := items[itemID]
			st := stats[itemID]
			if !ok || st == nil {
				continue
			}
			if it.Section == "mcq" && len(ans.Sel) > 0 {
				st.Answered++
				if domain.GradeMCQ(it.Options, ans.Sel, 1, "all_or_nothing", 0) == 1 {
					st.Correct++
				}
			}
			if it.Section == "descriptive" && ans.Text != nil && strings.TrimSpace(*ans.Text) != "" {
				st.Answered++
				if g, ok := grades[itemID]; ok {
					st.AvgMarks += g.Marks
					st.Correct++ // graded count for descriptive
				}
			}
		}
	}
	for _, it := range list {
		st := stats[it.ID]
		if st.Section == "mcq" && st.Answered > 0 {
			st.Accuracy = domain.Round2(float64(st.Correct) * 100 / float64(st.Answered))
		}
		if st.Section == "descriptive" && st.Correct > 0 {
			st.AvgMarks = domain.Round2(st.AvgMarks / float64(st.Correct))
		}
		res.Questions = append(res.Questions, *st)
	}
	return res, nil
}

// GradingQueue is the descriptive grading screen data (RM-09).
type GradingQueue struct {
	Room     RoomView         `json:"room"`
	Items    []PaperItem      `json:"items"`
	Attempts []GradingAttempt `json:"attempts"`
}

// GradingAttempt holds one participant's descriptive answers and grades.
type GradingAttempt struct {
	AttemptID string              `json:"attemptId"`
	Name      string              `json:"name"`
	Status    string              `json:"status"`
	Answers   map[string]string   `json:"answers"`
	Grades    map[string]gradeVal `json:"grades"`
	Pending   int                 `json:"pending"`
}

// GetGradingQueue lists submitted attempts with descriptive answers beside the model answers.
func (s *Service) GetGradingQueue(ctx context.Context, a *Actor, id string) (GradingQueue, error) {
	r, err := s.loadRoom(ctx, a, id, "grade")
	if err != nil {
		return GradingQueue{}, err
	}
	room, err := s.roomView(ctx, a, r)
	if err != nil {
		return GradingQueue{}, err
	}
	_, list, err := s.roomItems(ctx, r.Str("paper_id"))
	if err != nil {
		return GradingQueue{}, err
	}
	q := GradingQueue{Room: room, Items: []PaperItem{}, Attempts: []GradingAttempt{}}
	descIDs := map[string]bool{}
	for _, it := range list {
		if it.Section == "descriptive" {
			q.Items = append(q.Items, it)
			descIDs[it.ID] = true
		}
	}
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.status, a.answers_json, a.grading_json, a.guest_name, u.full_name FROM attempts a
		LEFT JOIN users u ON u.id = a.user_id WHERE a.room_id = ? AND a.deleted_at IS NULL AND a.status <> 'in_progress' ORDER BY a.started_at`, id)
	if err != nil {
		return q, err
	}
	for _, at := range rows {
		var answers map[string]answerVal
		ga := GradingAttempt{AttemptID: at.Str("id"), Status: at.Str("status"), Answers: map[string]string{}, Grades: map[string]gradeVal{}}
		ga.Name = at.Str("full_name")
		if ga.Name == "" {
			ga.Name = at.Str("guest_name") + " (guest)"
		}
		_ = at.JSON("answers_json", &answers)
		_ = at.JSON("grading_json", &ga.Grades)
		for itemID, v := range answers {
			if descIDs[itemID] && v.Text != nil && strings.TrimSpace(*v.Text) != "" {
				ga.Answers[itemID] = *v.Text
				if _, ok := ga.Grades[itemID]; !ok {
					ga.Pending++
				}
			}
		}
		if ga.Grades == nil {
			ga.Grades = map[string]gradeVal{}
		}
		q.Attempts = append(q.Attempts, ga)
	}
	sort.SliceStable(q.Attempts, func(i, j int) bool { return q.Attempts[i].Pending > q.Attempts[j].Pending })
	return q, nil
}

// GradesInput sets marks and feedback for descriptive answers.
type GradesInput struct {
	Grades map[string]struct {
		Marks    float64 `json:"marks"`
		Feedback string  `json:"feedback"`
	} `json:"grades"`
}

// SaveGrades merges grades into grading_json and recalculates the total (RM-09).
func (s *Service) SaveGrades(ctx context.Context, a *Actor, attemptID string, in GradesInput) (map[string]any, error) {
	at, err := s.DB.One(ctx, "SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", attemptID)
	if err != nil {
		return nil, err
	}
	if at == nil {
		return nil, domain.ErrNotFound("Attempt")
	}
	room, err := s.loadRoom(ctx, a, at.Str("room_id"), "grade")
	if err != nil {
		return nil, err
	}
	if at.Str("status") == domain.AttemptInProgress {
		return nil, domain.ErrConflict("The attempt is still in progress")
	}
	items, _, err := s.roomItems(ctx, room.Str("paper_id"))
	if err != nil {
		return nil, err
	}
	var grades map[string]gradeVal
	_ = at.JSON("grading_json", &grades)
	if grades == nil {
		grades = map[string]gradeVal{}
	}
	before := store.MustJSON(grades)
	now := s.nowS()
	for itemID, g := range in.Grades {
		it, ok := items[itemID]
		if !ok || it.Section != "descriptive" {
			return nil, domain.ErrInvalid("grades", "Unknown descriptive question")
		}
		if g.Marks < 0 || g.Marks > it.Marks {
			return nil, domain.ErrInvalid("grades", "Marks must be between 0 and "+strconv.FormatFloat(it.Marks, 'f', -1, 64))
		}
		grades[itemID] = gradeVal{Marks: domain.Round2(g.Marks), Feedback: truncate(strings.TrimSpace(g.Feedback), 2000), By: a.UserID, At: now}
	}
	at["grading_json"] = store.MustJSON(grades)
	if err := s.DB.Batch(ctx,
		store.S("UPDATE attempts SET grading_json = ?, updated_at = ? WHERE id = ?", store.MustJSON(grades), now, attemptID),
		s.scoreStmt(at, items, room),
		s.audit(a, "rooms.grade", "attempt", attemptID, before, in)); err != nil {
		return nil, err
	}
	mcq, desc, graded := scoreAttempt(at, items, room)
	return map[string]any{"mcqScore": mcq, "descriptiveScore": desc, "totalScore": domain.Round2(mcq + desc), "graded": graded}, nil
}
