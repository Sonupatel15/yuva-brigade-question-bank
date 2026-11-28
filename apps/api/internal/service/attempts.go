package service

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"strings"
	"time"

	"qpp/api/internal/auth"
	"qpp/api/internal/domain"
	"qpp/api/internal/generator"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// JoinInfo is the public session information (never questions, spec 20.2).
type JoinInfo struct {
	Code                  string  `json:"code"`
	Title                 string  `json:"title"`
	Status                string  `json:"status"`
	OpensAt               *string `json:"opensAt"`
	ClosesAt              *string `json:"closesAt"`
	DurationMinutes       *int    `json:"durationMinutes"`
	AccessMode            string  `json:"accessMode"`
	QuestionCount         int     `json:"questionCount"`
	TotalMarks            float64 `json:"totalMarks"`
	NegativeMark          float64 `json:"negativeMark"`
	HasQuestionDeductions bool    `json:"hasQuestionDeductions"`
	ServerTime            string  `json:"serverTime"`
	ExistingAttemptID     string  `json:"existingAttemptId,omitempty"`
	AttemptsUsed          int     `json:"attemptsUsed"`
	MaxAttempts           int     `json:"maxAttempts"`
	TurnstileSiteKey      string  `json:"turnstileSiteKey,omitempty"`
}

func (s *Service) roomByCode(ctx context.Context, code string) (store.Row, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	r, err := s.DB.One(ctx, `SELECT r.*, p.total_marks, p.mcq_count, p.descriptive_count FROM rooms r JOIN papers p ON p.id = r.paper_id
		WHERE r.code = ? AND r.deleted_at IS NULL`, code)
	if err != nil {
		return nil, err
	}
	if r == nil {
		return nil, domain.ErrNotFound("Session")
	}
	return s.applyDue(ctx, r)
}

// GetJoinInfo returns what the join page needs.
func (s *Service) GetJoinInfo(ctx context.Context, a *Actor, code string) (JoinInfo, error) {
	r, err := s.roomByCode(ctx, code)
	if err != nil {
		return JoinInfo{}, err
	}
	info := JoinInfo{Code: r.Str("code"), Title: r.Str("title"), Status: r.Str("status"), OpensAt: r.NStr("opens_at"), ClosesAt: r.NStr("closes_at"),
		DurationMinutes: r.NInt("duration_minutes"), AccessMode: r.Str("access_mode"), QuestionCount: r.Int("mcq_count") + r.Int("descriptive_count"),
		TotalMarks: r.Float("total_marks"), NegativeMark: r.Float("negative_mark"), ServerTime: s.nowS(), MaxAttempts: r.Int("max_attempts"),
		TurnstileSiteKey: s.Cfg.TurnstileSiteKey}
	if r.Bool("use_question_deductions") {
		info.NegativeMark = 0
		deduction, err := s.DB.One(ctx, "SELECT 1 AS found FROM paper_items WHERE paper_id = ? AND section = 'mcq' AND deleted_at IS NULL AND negative_mark > 0 LIMIT 1", r.Str("paper_id"))
		if err != nil {
			return JoinInfo{}, err
		}
		info.HasQuestionDeductions = deduction != nil
	}
	if a.IsUser() {
		rows, err := s.DB.Query(ctx, "SELECT id, status FROM attempts WHERE room_id = ? AND user_id = ? AND deleted_at IS NULL", r.Str("id"), a.UserID)
		if err != nil {
			return info, err
		}
		info.AttemptsUsed = len(rows)
		for _, at := range rows {
			if at.Str("status") == domain.AttemptInProgress {
				info.ExistingAttemptID = at.Str("id")
			}
		}
	}
	return info, nil
}

// JoinInput starts or resumes an attempt.
type JoinInput struct {
	GuestName      string `json:"guestName"`
	GuestRoll      string `json:"guestRollNumber"`
	ResumeKey      string `json:"resumeKey"`
	TurnstileToken string `json:"turnstileToken"`
}

// JoinResult tells the browser which attempt to open. GuestToken is set as an HttpOnly cookie.
type JoinResult struct {
	AttemptID  string    `json:"attemptId"`
	ResumeKey  string    `json:"resumeKey,omitempty"`
	Resumed    bool      `json:"resumed"`
	GuestToken string    `json:"-"`
	GuestExp   time.Time `json:"-"`
}

// Join implements spec 20.2: no late-join setting; anyone joins while open and gets the remaining time.
func (s *Service) Join(ctx context.Context, a *Actor, code string, in JoinInput) (JoinResult, error) {
	r, err := s.roomByCode(ctx, code)
	if err != nil {
		return JoinResult{}, err
	}
	roomID := r.Str("id")
	if key := strings.TrimSpace(in.ResumeKey); key != "" {
		at, err := s.DB.One(ctx, "SELECT id, deadline_at FROM attempts WHERE room_id = ? AND guest_key_hash = ? AND deleted_at IS NULL", roomID, platform.SHA256Hex(key))
		if err != nil {
			return JoinResult{}, err
		}
		if at == nil {
			return JoinResult{}, domain.ErrInvalid("resumeKey", "This resume key does not match an attempt in this session")
		}
		return s.guestResult(at.Str("id"), roomID, parseTP(at.NStr("deadline_at")), "", true)
	}
	if a.IsUser() {
		if at, err := s.DB.One(ctx, "SELECT id FROM attempts WHERE room_id = ? AND user_id = ? AND status = 'in_progress' AND deleted_at IS NULL", roomID, a.UserID); err != nil {
			return JoinResult{}, err
		} else if at != nil {
			return JoinResult{AttemptID: at.Str("id"), Resumed: true}, nil
		}
	}
	switch r.Str("status") {
	case domain.RoomOpen:
	case domain.RoomDraft, domain.RoomScheduled:
		return JoinResult{}, &domain.Error{Code: "session_not_open", Status: 409, Message: "This session has not opened yet"}
	default:
		return JoinResult{}, &domain.Error{Code: "session_closed", Status: 409, Message: "This session is closed"}
	}
	guest := !a.IsUser()
	if guest {
		if r.Str("access_mode") != "guest_allowed" {
			return JoinResult{}, &domain.Error{Code: "login_required", Status: 401, Message: "Please log in to join this session"}
		}
		if strings.TrimSpace(in.GuestName) == "" || len(in.GuestName) > 120 {
			return JoinResult{}, domain.ErrInvalid("guestName", "Please enter your name")
		}
		if s.VerifyTurnstile != nil && !s.VerifyTurnstile(ctx, in.TurnstileToken, a.IP) {
			return JoinResult{}, domain.ErrInvalid("turnstileToken", "Verification check failed, please try again")
		}
		if ok, err := s.hit(ctx, "join:ip", a.IP, 120); err != nil || !ok {
			return JoinResult{}, domain.ErrRateLimited()
		}
	}
	attemptNo := 1
	if !guest {
		c, err := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM attempts WHERE room_id = ? AND user_id = ? AND deleted_at IS NULL", roomID, a.UserID)
		if err != nil {
			return JoinResult{}, err
		}
		if c.Int("n") >= r.Int("max_attempts") {
			return JoinResult{}, &domain.Error{Code: "attempts_exhausted", Status: 409, Message: "You have used all attempts for this session"}
		}
		attemptNo = c.Int("n") + 1
	}
	// Layout: set order, then per-student shuffles (option values stay original positions).
	setCode := r.Str("set_code")
	if r.Str("set_mode") == "random" {
		sets, err := s.DB.Query(ctx, "SELECT set_code FROM paper_sets WHERE paper_id = ? ORDER BY set_code", r.Str("paper_id"))
		if err != nil {
			return JoinResult{}, err
		}
		if len(sets) > 0 {
			setCode = sets[rand.IntN(len(sets))].Str("set_code")
		}
	}
	if setCode == "" {
		setCode = "A"
	}
	sr, err := s.DB.One(ctx, "SELECT order_json FROM paper_sets WHERE paper_id = ? AND set_code = ?", r.Str("paper_id"), setCode)
	if err != nil || sr == nil {
		return JoinResult{}, domain.ErrConflict("The paper of this session has no question set")
	}
	var order setOrder
	_ = sr.JSON("order_json", &order)
	rng := generator.NewRand(int64(rand.Uint64() >> 12))
	mcq, desc := append([]string{}, order.MCQ...), append([]string{}, order.Descriptive...)
	if r.Bool("shuffle_questions") {
		rng.Shuffle(len(mcq), func(i, j int) { mcq[i], mcq[j] = mcq[j], mcq[i] })
		rng.Shuffle(len(desc), func(i, j int) { desc[i], desc[j] = desc[j], desc[i] })
	}
	layout := attemptLayout{}
	for _, id := range mcq {
		opts := append([]int{}, order.Options[id]...)
		if r.Bool("shuffle_options") {
			rng.Shuffle(len(opts), func(i, j int) { opts[i], opts[j] = opts[j], opts[i] })
		}
		layout.Items = append(layout.Items, layoutItem{ID: id, Section: "mcq", Opts: opts})
	}
	for _, id := range desc {
		layout.Items = append(layout.Items, layoutItem{ID: id, Section: "descriptive"})
	}
	now := s.now()
	deadline := domain.AttemptDeadline(now, r.NInt("duration_minutes"), parseTP(r.NStr("closes_at")))
	id := platform.NewID()
	var userID, guestName, guestRoll, keyHash any
	resumeKey := ""
	if guest {
		resumeKey = platform.RandomToken(16)
		guestName, guestRoll, keyHash = strings.TrimSpace(in.GuestName), strPtr(in.GuestRoll), platform.SHA256Hex(resumeKey)
	} else {
		userID = a.UserID
	}
	err = s.DB.Batch(ctx, store.S(`INSERT INTO attempts(id, room_id, user_id, guest_name, guest_roll_number, guest_key_hash, attempt_no, set_code,
		layout_json, answers_json, status, started_at, deadline_at, max_score, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'in_progress', ?, ?, ?, ?, ?)`, id, roomID, userID, guestName, guestRoll, keyHash, attemptNo, setCode,
		store.MustJSON(layout), ts(now), tsp(deadline), r.Float("total_marks"), ts(now), ts(now)))
	if err != nil {
		return JoinResult{}, err
	}
	if guest {
		return s.guestResult(id, roomID, deadline, resumeKey, false)
	}
	return JoinResult{AttemptID: id}, nil
}

func (s *Service) guestResult(attemptID, roomID string, deadline *time.Time, resumeKey string, resumed bool) (JoinResult, error) {
	exp := s.now().Add(24 * time.Hour)
	if deadline != nil {
		exp = deadline.Add(10 * time.Minute)
		if exp.Before(s.now().Add(10 * time.Minute)) {
			exp = s.now().Add(10 * time.Minute) // enough to read released results
		}
	}
	tok, err := s.Keys.Sign(auth.Claims{Sub: attemptID, Role: string(domain.RoleGuest), Iat: s.now().Unix(), Exp: exp.Unix(),
		Iss: issuer, Aud: audience, Jti: platform.NewID(), Room: roomID, Attempt: attemptID})
	if err != nil {
		return JoinResult{}, err
	}
	return JoinResult{AttemptID: attemptID, ResumeKey: resumeKey, Resumed: resumed, GuestToken: tok, GuestExp: exp}, nil
}

// StudentQuestion is a question without answers (separate type, so answers cannot leak, spec 10).
type StudentQuestion struct {
	ItemID       string          `json:"itemId"`
	Number       int             `json:"number"`
	Section      string          `json:"section"`
	Multi        bool            `json:"multi"`
	Stem         string          `json:"stem"`
	Marks        float64         `json:"marks"`
	NegativeMark float64         `json:"negativeMark"`
	Options      []StudentOption `json:"options,omitempty"`
}

// StudentOption carries the original option position as value.
type StudentOption struct {
	Value int    `json:"value"`
	Label string `json:"label"`
	Text  string `json:"text"`
}

// AttemptView is the test player payload.
type AttemptView struct {
	ID                string                     `json:"id"`
	Status            string                     `json:"status"`
	RoomTitle         string                     `json:"roomTitle"`
	RoomStatus        string                     `json:"roomStatus"`
	ServerTime        string                     `json:"serverTime"`
	StartedAt         string                     `json:"startedAt"`
	DeadlineAt        *string                    `json:"deadlineAt"`
	DurationMinutes   *int                       `json:"durationMinutes"`
	SubmittedAt       *string                    `json:"submittedAt"`
	NegativeMark      float64                    `json:"negativeMark"`
	MaxScore          float64                    `json:"maxScore"`
	Questions         []StudentQuestion          `json:"questions"`
	Answers           map[string]json.RawMessage `json:"answers"`
	Result            *AttemptResult             `json:"result,omitempty"`
	ResultsVisibility string                     `json:"resultsVisibility"`
}

// AttemptResult is released according to results_visibility (spec 20.3).
type AttemptResult struct {
	Status           string           `json:"status"`
	MCQScore         float64          `json:"mcqScore"`
	DescriptiveScore float64          `json:"descriptiveScore"`
	TotalScore       float64          `json:"totalScore"`
	MaxScore         float64          `json:"maxScore"`
	PendingGrading   bool             `json:"pendingGrading"`
	Questions        []QuestionResult `json:"questions"`
}

// QuestionResult is per-question feedback.
type QuestionResult struct {
	ItemID        string  `json:"itemId"`
	Awarded       float64 `json:"awarded"`
	Max           float64 `json:"max"`
	Correct       *bool   `json:"correct,omitempty"`
	CorrectValues []int   `json:"correctValues,omitempty"`
	ModelAnswer   string  `json:"modelAnswer,omitempty"`
	Explanation   string  `json:"explanation,omitempty"`
	Feedback      string  `json:"feedback,omitempty"`
}

func (s *Service) ownedAttempt(ctx context.Context, a *Actor, id string) (store.Row, store.Row, error) {
	at, err := s.DB.One(ctx, "SELECT * FROM attempts WHERE id = ? AND deleted_at IS NULL", id)
	if err != nil {
		return nil, nil, err
	}
	if at == nil || !(a.IsUser() && at.Str("user_id") == a.UserID) && !(a.GuestAttemptID != "" && a.GuestAttemptID == id) {
		return nil, nil, domain.ErrNotFound("Attempt")
	}
	room, err := s.DB.One(ctx, "SELECT r.* FROM rooms r WHERE r.id = ?", at.Str("room_id"))
	if err != nil || room == nil {
		return nil, nil, domain.ErrNotFound("Attempt")
	}
	if room, err = s.applyDue(ctx, room); err != nil {
		return nil, nil, err
	}
	at, err = s.DB.One(ctx, "SELECT * FROM attempts WHERE id = ?", id) // status may have changed
	return at, room, err
}

// GetAttempt returns questions in the attempt's order without answers, plus server time.
func (s *Service) GetAttempt(ctx context.Context, a *Actor, id string) (AttemptView, error) {
	at, room, err := s.ownedAttempt(ctx, a, id)
	if err != nil {
		return AttemptView{}, err
	}
	if at.Str("status") != domain.AttemptInProgress && at.NFloat("mcq_score") == nil {
		if _, err := s.gradePending(ctx, room.Str("id"), 25); err != nil {
			return AttemptView{}, err
		}
		if at, err = s.DB.One(ctx, "SELECT * FROM attempts WHERE id = ?", id); err != nil {
			return AttemptView{}, err
		}
	}
	items, _, err := s.roomItems(ctx, room.Str("paper_id"))
	if err != nil {
		return AttemptView{}, err
	}
	v := AttemptView{ID: id, Status: at.Str("status"), RoomTitle: room.Str("title"), RoomStatus: room.Str("status"), ServerTime: s.nowS(),
		StartedAt: at.Str("started_at"), DeadlineAt: at.NStr("deadline_at"), DurationMinutes: room.NInt("duration_minutes"), SubmittedAt: at.NStr("submitted_at"),
		NegativeMark: room.Float("negative_mark"), MaxScore: at.Float("max_score"), Questions: []StudentQuestion{},
		Answers: map[string]json.RawMessage{}, ResultsVisibility: room.Str("results_visibility")}
	if room.Bool("use_question_deductions") {
		v.NegativeMark = 0
	}
	var layout attemptLayout
	_ = at.JSON("layout_json", &layout)
	_ = at.JSON("answers_json", &v.Answers)
	for n, li := range layout.Items {
		it, ok := items[li.ID]
		if !ok {
			continue
		}
		q := StudentQuestion{ItemID: li.ID, Number: n + 1, Section: it.Section, Stem: it.Stem, Marks: it.Marks, NegativeMark: effectiveDeduction(it, room), Multi: it.Type == domain.TypeMCQMulti}
		for pos, orig := range li.Opts {
			if orig < len(it.Options) {
				q.Options = append(q.Options, StudentOption{Value: orig, Label: labels[pos], Text: it.Options[orig].Text})
			}
		}
		v.Questions = append(v.Questions, q)
	}
	if v.Status != domain.AttemptInProgress && resultsReleased(room) {
		v.Result = buildResult(at, room, items, layout)
	}
	return v, nil
}

func resultsReleased(room store.Row) bool {
	switch room.Str("results_visibility") {
	case "immediate":
		return true
	case "after_close":
		st := room.Str("status")
		return st == domain.RoomClosed || st == domain.RoomArchived
	}
	return false
}

func buildResult(at, room store.Row, items map[string]PaperItem, layout attemptLayout) *AttemptResult {
	var answers map[string]answerVal
	var grades map[string]gradeVal
	_ = at.JSON("answers_json", &answers)
	_ = at.JSON("grading_json", &grades)
	showCorrect := room.Bool("show_correct_answers")
	mcq, desc, graded := scoreAttempt(at, items, room)
	res := &AttemptResult{Status: at.Str("status"), MCQScore: mcq, DescriptiveScore: desc, TotalScore: domain.Round2(mcq + desc),
		MaxScore: at.Float("max_score"), PendingGrading: !graded, Questions: []QuestionResult{}}
	for _, li := range layout.Items {
		it, ok := items[li.ID]
		if !ok {
			continue
		}
		qr := QuestionResult{ItemID: li.ID, Max: it.Marks}
		if it.Section == "mcq" {
			qr.Awarded = domain.GradeMCQ(it.Options, answers[li.ID].Sel, it.Marks, scoringOf(it), effectiveDeduction(it, room))
			c := qr.Awarded == it.Marks
			qr.Correct = &c
			if showCorrect {
				qr.CorrectValues = domain.CorrectIndexes(it.Options)
				qr.Explanation = it.Explanation
			}
		} else {
			if g, ok := grades[li.ID]; ok {
				qr.Awarded, qr.Feedback = g.Marks, g.Feedback
			}
			if showCorrect {
				qr.ModelAnswer = it.ModelAnswer
			}
		}
		res.Questions = append(res.Questions, qr)
	}
	return res
}

// SaveAnswersInput holds only changed answers (batched autosave, spec 20.3).
type SaveAnswersInput struct {
	Answers map[string]json.RawMessage `json:"answers"`
}

// SaveAnswers merges changed answers into answers_json with a single-row update.
func (s *Service) SaveAnswers(ctx context.Context, a *Actor, id string, in SaveAnswersInput) (map[string]string, error) {
	at, _, err := s.ownedAttempt(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if at.Str("status") != domain.AttemptInProgress {
		return nil, &domain.Error{Code: "attempt_closed", Status: 409, Message: "This attempt has been submitted"}
	}
	now := s.now()
	if d := parseTP(at.NStr("deadline_at")); d != nil && now.After(d.Add(30*time.Second)) {
		return nil, &domain.Error{Code: "deadline_passed", Status: 409, Message: "Time is up; answers can no longer be changed"}
	}
	var layout attemptLayout
	_ = at.JSON("layout_json", &layout)
	valid := map[string]layoutItem{}
	for _, li := range layout.Items {
		valid[li.ID] = li
	}
	var answers map[string]answerVal
	_ = at.JSON("answers_json", &answers)
	if answers == nil {
		answers = map[string]answerVal{}
	}
	if len(in.Answers) > 500 {
		return nil, domain.ErrInvalid("answers", "Too many answers in one save")
	}
	for itemID, raw := range in.Answers {
		li, ok := valid[itemID]
		if !ok {
			continue
		}
		var v answerVal
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, domain.ErrInvalid("answers", "Invalid answer format")
		}
		if li.Section == "mcq" {
			allowed := map[int]bool{}
			for _, o := range li.Opts {
				allowed[o] = true
			}
			var sel []int
			for _, x := range v.Sel {
				if allowed[x] {
					sel = append(sel, x)
				}
			}
			answers[itemID] = answerVal{Sel: sel}
		} else {
			text := ""
			if v.Text != nil {
				text = *v.Text
			}
			if len(text) > 20000 {
				text = text[:20000]
			}
			answers[itemID] = answerVal{Text: &text}
		}
	}
	_, err = s.DB.Exec(ctx, "UPDATE attempts SET answers_json = ?, last_saved_at = ?, updated_at = ? WHERE id = ? AND status = 'in_progress'",
		store.MustJSON(answers), ts(now), ts(now), id)
	return map[string]string{"savedAt": ts(now)}, err
}

// SubmitAttempt submits and grades MCQs immediately.
func (s *Service) SubmitAttempt(ctx context.Context, a *Actor, id string) (AttemptView, error) {
	at, room, err := s.ownedAttempt(ctx, a, id)
	if err != nil {
		return AttemptView{}, err
	}
	if at.Str("status") == domain.AttemptInProgress {
		now := s.nowS()
		items, _, err := s.roomItems(ctx, room.Str("paper_id"))
		if err != nil {
			return AttemptView{}, err
		}
		at["status"] = domain.AttemptSubmitted
		if err := s.DB.Batch(ctx,
			store.S("UPDATE attempts SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ? AND status = 'in_progress'", now, now, id),
			s.scoreStmt(at, items, room)); err != nil {
			return AttemptView{}, err
		}
	}
	return s.GetAttempt(ctx, a, id)
}

// EventInput records informational events (RM-12).
type EventInput struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

// RecordEvent counts tab switches.
func (s *Service) RecordEvent(ctx context.Context, a *Actor, id string, in EventInput) error {
	if _, _, err := s.ownedAttempt(ctx, a, id); err != nil {
		return err
	}
	if in.Type != "tab_switch" || in.Count < 1 || in.Count > 100 {
		return nil
	}
	_, err := s.DB.Exec(ctx, "UPDATE attempts SET tab_switch_count = tab_switch_count + ? WHERE id = ? AND status = 'in_progress'", in.Count, id)
	return err
}

// MyAttempt is one row of "My tests" (RM-13).
type MyAttempt struct {
	AttemptID   string   `json:"attemptId"`
	RoomTitle   string   `json:"roomTitle"`
	RoomCode    string   `json:"roomCode"`
	Status      string   `json:"status"`
	StartedAt   string   `json:"startedAt"`
	SubmittedAt *string  `json:"submittedAt"`
	TotalScore  *float64 `json:"totalScore"`
	MaxScore    float64  `json:"maxScore"`
	Released    bool     `json:"released"`
}

// MyAttempts lists the actor's attempts with released results.
func (s *Service) MyAttempts(ctx context.Context, a *Actor) ([]MyAttempt, error) {
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.status, a.started_at, a.submitted_at, a.total_score, a.max_score, r.title, r.code, r.status AS room_status,
		r.results_visibility FROM attempts a JOIN rooms r ON r.id = a.room_id WHERE a.user_id = ? AND a.deleted_at IS NULL ORDER BY a.started_at DESC LIMIT 200`, a.UserID)
	if err != nil {
		return nil, err
	}
	out := []MyAttempt{}
	for _, r := range rows {
		room := store.Row{"status": r["room_status"], "results_visibility": r["results_visibility"]}
		m := MyAttempt{AttemptID: r.Str("id"), RoomTitle: r.Str("title"), RoomCode: r.Str("code"), Status: r.Str("status"),
			StartedAt: r.Str("started_at"), SubmittedAt: r.NStr("submitted_at"), MaxScore: r.Float("max_score")}
		m.Released = m.Status != domain.AttemptInProgress && resultsReleased(room)
		if m.Released {
			m.TotalScore = r.NFloat("total_score")
		}
		out = append(out, m)
	}
	return out, nil
}
