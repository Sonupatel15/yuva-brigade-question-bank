package httpapi_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"qpp/api/internal/app"
	"qpp/api/internal/config"
	"qpp/api/internal/platform"
	"qpp/api/internal/service"
	"qpp/api/internal/store"
	_ "qpp/api/internal/testdb"
)

type env struct {
	t     *testing.T
	srv   *httptest.Server
	b     *app.Built
	clock *platform.FixedClock
}

func setup(t *testing.T) *env {
	t.Helper()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	if _, err := store.Migrate(context.Background(), store.Open(db, false), "../../../../db/migrations"); err != nil {
		t.Fatal(err)
	}
	vars := map[string]string{"APP_ENV": "test", "ADMIN_EMAIL": "sonu.patel@jtdfoundation.org", "ADMIN_DEFAULT_PASSWORD": "Start#2026",
		"PUBLIC_ORIGIN": "http://example.test", "MAIL_MODE": "log"}
	cfg, err := config.Load(func(k string) string { return vars[k] })
	if err != nil {
		t.Fatal(err)
	}
	clock := &platform.FixedClock{T: time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)}
	b, err := app.Build(cfg, app.Options{DB: db, Files: app.DiskFiles{Dir: dir}, Clock: clock, After: func(fn func(context.Context)) { fn(context.Background()) }})
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Startup(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Service.BootstrapAdmin(context.Background()); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(b.API.Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, b: b, clock: clock}
}

type client struct {
	e    *env
	http *http.Client
}

func (e *env) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{e: e, http: &http.Client{Jar: jar}}
}

func (c *client) do(method, path string, body any, out any) int {
	c.e.t.Helper()
	var rd *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req, _ := http.NewRequest(method, c.e.srv.URL+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Requested-With", "qp-web")
	resp, err := c.http.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer resp.Body.Close()
	if out != nil {
		_ = json.NewDecoder(resp.Body).Decode(out)
	}
	return resp.StatusCode
}

func (c *client) must(method, path string, body any, out any) {
	c.e.t.Helper()
	var raw json.RawMessage
	code := c.do(method, path, body, &raw)
	if code >= 300 {
		c.e.t.Fatalf("%s %s -> %d %s", method, path, code, string(raw))
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			c.e.t.Fatal(err)
		}
	}
}

func (c *client) login(email, pw string) {
	c.must("POST", "/api/v1/auth/login", map[string]string{"email": email, "password": pw}, nil)
}

func (e *env) adminClient() *client {
	c := e.client()
	c.login("sonu.patel@jtdfoundation.org", "Start#2026")
	var meErr map[string]any
	if code := c.do("GET", "/api/v1/questions", nil, &meErr); code != 403 {
		e.t.Fatalf("must_change_password should block other endpoints, got %d", code)
	}
	c.must("POST", "/api/v1/auth/change-password", map[string]string{"currentPassword": "Start#2026", "newPassword": "Ganga#2027"}, nil)
	return c
}

func (e *env) userClient(admin *client, email, role string) *client {
	admin.must("POST", "/api/v1/users", map[string]string{"email": email, "fullName": role + " user", "role": role, "tempPassword": "Temp#1234"}, nil)
	c := e.client()
	c.login(email, "Temp#1234")
	c.must("POST", "/api/v1/auth/change-password", map[string]string{"currentPassword": "Temp#1234", "newPassword": "Yamuna#22"}, nil)
	return c
}

func mcq(n int, diff int, topic string) map[string]any {
	return map[string]any{"row": n + 1, "slNo": fmt.Sprint(n), "question": fmt.Sprintf("Sample question number %d about %s?", n, topic),
		"options": []string{fmt.Sprintf("Alpha %d", n), fmt.Sprintf("Beta %d", n), fmt.Sprintf("Gamma %d", n), fmt.Sprintf("Delta %d", n)},
		"correctAnswer": "2", "difficulty": fmt.Sprint(diff), "marks": "", "topic": topic, "subject": "History", "tags": "sample; t" + fmt.Sprint(diff)}
}

func TestEndToEnd(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()

	// ----- roles -----
	setter := e.userClient(admin, "setter@example.test", "setter")
	manager := e.userClient(admin, "manager@example.test", "manager")
	student := e.userClient(admin, "student@example.test", "student")
	if code := manager.do("POST", "/api/v1/users", map[string]string{"email": "x@example.test", "fullName": "X", "role": "admin"}, nil); code != 403 {
		t.Fatalf("manager must not create admins: %d", code)
	}
	var users service.Page[service.UserView]
	manager.must("GET", "/api/v1/users", nil, &users)
	for _, u := range users.Items {
		if u.Role == "admin" || u.Role == "manager" {
			t.Fatal("manager must only see setters and students")
		}
	}
	if code := manager.do("DELETE", "/api/v1/users/"+users.Items[0].ID, nil, nil); code != 403 {
		t.Fatalf("manager must not delete users: %d", code)
	}
	if code := manager.do("PATCH", "/api/v1/settings", map[string]any{"readOnly": false}, nil); code != 403 {
		t.Fatalf("manager must not change settings: %d", code)
	}
	if code := student.do("GET", "/api/v1/questions", nil, nil); code != 403 {
		t.Fatalf("student must not see questions: %d", code)
	}
	if code := e.client().do("GET", "/api/v1/questions", nil, nil); code != 401 {
		t.Fatalf("anonymous must get 401: %d", code)
	}
	// CSRF header required
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/auth/login", strings.NewReader(`{}`))
	if resp, _ := http.DefaultClient.Do(req); resp.StatusCode != 403 {
		t.Fatalf("missing X-Requested-With must be rejected: %d", resp.StatusCode)
	}

	// ----- import with duplicates -----
	var created service.CreateImportResult
	setter.must("POST", "/api/v1/imports", map[string]any{"fileName": "bank.xlsx", "fileSha256": strings.Repeat("a", 64), "totalRows": 60}, &created)
	var rows []map[string]any
	for i := 1; i <= 50; i++ {
		rows = append(rows, mcq(i, (i%5)+1, []string{"Mughals", "Marathas"}[i%2]))
	}
	dup := mcq(1, 2, "Marathas")
	dup["row"] = 99
	dup["options"] = []string{"Delta 1", "gamma 1", "Beta 1", "Alpha 1"} // reordered duplicate within file
	rows = append(rows, dup)
	bad := mcq(77, 9, "x")
	bad["row"] = 100
	rows = append(rows, bad)
	desc := []map[string]any{}
	for i := 1; i <= 8; i++ {
		desc = append(desc, map[string]any{"row": i + 1, "question": fmt.Sprintf("Explain topic %d in detail.", i), "answer": "Model answer " + fmt.Sprint(i),
			"difficulty": fmt.Sprint((i % 5) + 1), "marks": "5"})
	}
	chunk := map[string]any{"mcq": rows, "descriptive": desc}
	var results []service.ImportRowResult
	setter.must("POST", "/api/v1/imports/"+created.Batch.ID+"/rows", chunk, &results)
	counts := map[string]int{}
	for _, r := range results {
		counts[r.Status]++
	}
	if counts["new"] != 58 || counts["duplicate_in_file"] != 1 || counts["invalid"] != 1 {
		t.Fatalf("unexpected preview counts %v", counts)
	}
	chunk["final"] = true
	var batch service.ImportBatchView
	setter.must("POST", "/api/v1/imports/"+created.Batch.ID+"/commit", chunk, &batch)
	if batch.InsertedRows != 58 || batch.Status != "committed" {
		t.Fatalf("commit: %+v", batch)
	}
	// re-import same file: duplicates against bank, answer conflict detection
	var again service.CreateImportResult
	setter.must("POST", "/api/v1/imports", map[string]any{"fileName": "bank.xlsx", "fileSha256": strings.Repeat("a", 64), "totalRows": 2}, &again)
	if len(again.PreviousImports) != 1 {
		t.Fatal("same file hash should be reported (IMP-06)")
	}
	conf := mcq(3, 4, "Marathas")
	conf["correctAnswer"] = "3"
	setter.must("POST", "/api/v1/imports/"+again.Batch.ID+"/rows", map[string]any{"mcq": []map[string]any{mcq(2, 3, "Mughals"), conf}}, &results)
	if results[0].Status != "duplicate" || results[1].Status != "answer_conflict" {
		t.Fatalf("expected duplicate and answer_conflict, got %s %s", results[0].Status, results[1].Status)
	}

	// ----- question edit with optimistic locking and versions -----
	var list service.Page[service.QuestionView]
	setter.must("GET", "/api/v1/questions?type=mcq&limit=5", nil, &list)
	if list.Total == nil || *list.Total != 50 {
		t.Fatalf("expected 50 MCQs, got %v", list.Total)
	}
	q := list.Items[0]
	edit := map[string]any{"type": "mcq", "stem": q.Stem + " (edited)", "options": q.Options, "difficulty": q.Difficulty, "marks": 2, "version": q.Version}
	var edited service.QuestionView
	setter.must("PATCH", "/api/v1/questions/"+q.ID, edit, &edited)
	if code := setter.do("PATCH", "/api/v1/questions/"+q.ID, edit, nil); code != 409 {
		t.Fatalf("stale version must conflict: %d", code)
	}
	var versions []service.VersionView
	setter.must("GET", "/api/v1/questions/"+q.ID+"/versions", nil, &versions)
	if len(versions) != 1 {
		t.Fatalf("expected one previous version, got %d", len(versions))
	}
	setter.must("DELETE", "/api/v1/questions/"+list.Items[1].ID, nil, nil)
	var deleted service.Page[service.QuestionView]
	setter.must("GET", "/api/v1/questions/deleted", nil, &deleted)
	if len(deleted.Items) != 1 {
		t.Fatal("recycle bin should hold one question")
	}
	setter.must("POST", "/api/v1/questions/"+list.Items[1].ID+"/restore", nil, nil)

	// ----- availability and mixed paper -----
	var av service.Availability
	setter.must("POST", "/api/v1/questions/availability", map[string]any{"filters": map[string]any{}}, &av)
	if av.MCQ[0]+av.MCQ[1]+av.MCQ[2]+av.MCQ[3]+av.MCQ[4] != 50 {
		t.Fatalf("availability %v", av)
	}
	gen := map[string]any{"selectionMode": "mixed", "pinnedQuestionIds": []string{q.ID}, "mcqCount": 20, "descriptiveCount": 3, "level": 3,
		"sets": 2, "shuffleOptions": true, "details": map[string]any{"title": "Unit Test 1", "examName": "Mid-term", "durationMinutes": 60}}
	var paper service.PaperView
	setter.must("POST", "/api/v1/papers", gen, &paper)
	if paper.MCQCount != 20 || paper.DescriptiveCount != 3 || !strings.HasPrefix(paper.PublicID, "QP-2026-") {
		t.Fatalf("paper: %d %d %s", paper.MCQCount, paper.DescriptiveCount, paper.PublicID)
	}
	pinnedFound := false
	for _, it := range paper.Items {
		if it.QuestionID == q.ID && it.IsPinned {
			pinnedFound = true
		}
	}
	if !pinnedFound {
		t.Fatal("pinned question missing")
	}
	gen["mcqCount"] = 500
	var errBody map[string]map[string]any
	if code := setter.do("POST", "/api/v1/papers", gen, &errBody); code != 422 || errBody["error"]["code"] != "insufficient_questions" {
		t.Fatalf("shortfall expected: %d %v", code, errBody)
	}
	// other setters cannot see it; managers can
	other := e.userClient(admin, "setter2@example.test", "setter")
	if code := other.do("GET", "/api/v1/papers/"+paper.ID, nil, nil); code != 404 {
		t.Fatalf("other setter must not see paper: %d", code)
	}
	manager.must("GET", "/api/v1/papers/"+paper.ID, nil, nil)

	// render model: question paper hides answers; key shows them; numbering matches
	var qp, key service.RenderModel
	setter.must("GET", "/api/v1/papers/"+paper.ID+"/render-model?set=B&kind=question_paper", nil, &qp)
	setter.must("GET", "/api/v1/papers/"+paper.ID+"/render-model?set=B&kind=answer_key", nil, &key)
	for _, sec := range qp.Sections {
		for _, it := range sec.Items {
			if it.Answer != nil {
				t.Fatal("answer leaked into question paper")
			}
		}
	}
	if key.Sections[0].Items[0].Answer == nil || key.Sections[0].Items[0].Number != qp.Sections[0].Items[0].Number ||
		key.Sections[0].Items[0].Text != qp.Sections[0].Items[0].Text {
		t.Fatal("answer key must match the paper numbering")
	}
	setter.must("POST", "/api/v1/papers/"+paper.ID+"/exports", map[string]string{"setCode": "B", "kind": "answer_key", "format": "docx"}, nil)

	// editor: replace, reorder, remove
	first := paper.Items[0]
	var p2 service.PaperView
	setter.must("POST", "/api/v1/papers/"+paper.ID+"/items/"+first.ID+"/replace", map[string]string{"mode": "random"}, &p2)
	if p2.MCQCount != 20 || p2.Items[0].ID == first.ID {
		t.Fatal("replace failed")
	}
	setter.must("POST", "/api/v1/papers/"+paper.ID+"/keep", nil, &p2)
	if p2.Status != "kept" {
		t.Fatal("keep failed")
	}

	// ----- online session -----
	closes := e.clock.T.Add(90 * time.Minute)
	var room service.RoomView
	setter.must("POST", "/api/v1/rooms", map[string]any{"paperId": paper.ID, "accessMode": "guest_allowed", "durationMinutes": 60,
		"closesAt": closes.Format(time.RFC3339), "negativeMark": 0.25, "resultsVisibility": "immediate", "showCorrectAnswers": true}, &room)
	if room.Status != "draft" || len(room.Code) != 6 {
		t.Fatalf("room %+v", room)
	}
	if code := setter.do("DELETE", "/api/v1/papers/"+paper.ID, nil, nil); code != 409 {
		t.Fatalf("paper with active session must not be deleted: %d", code)
	}
	guest := e.client()
	var jr map[string]any
	if code := guest.do("POST", "/api/v1/join/"+room.Code, map[string]any{"guestName": "Asha"}, &jr); code != 409 {
		t.Fatalf("closed room must reject joins: %d", code)
	}
	setter.must("POST", "/api/v1/rooms/"+room.ID+"/open", nil, &room)
	// a student who joins 50 minutes later gets only the 40 remaining minutes
	e.clock.Advance(50 * time.Minute)
	var join service.JoinResult
	guest.must("POST", "/api/v1/join/"+room.Code, map[string]any{"guestName": "Asha", "guestRollNumber": "12"}, &join)
	if join.ResumeKey == "" {
		t.Fatal("guest needs a resume key")
	}
	var att service.AttemptView
	guest.must("GET", "/api/v1/attempts/"+join.AttemptID, nil, &att)
	if att.DeadlineAt == nil || *att.DeadlineAt != platform.FormatTime(closes) {
		t.Fatalf("late joiner deadline should be the closing time, got %v", att.DeadlineAt)
	}
	raw, _ := json.Marshal(att)
	if strings.Contains(string(raw), "correct") || strings.Contains(string(raw), "modelAnswer") {
		t.Fatal("answers leaked to the student")
	}
	answers := map[string]any{}
	var descItem string
	for i, sq := range att.Questions {
		if sq.Section == "mcq" {
			answers[sq.ItemID] = map[string]any{"sel": []int{sq.Options[i%2].Value}}
		} else if descItem == "" {
			descItem = sq.ItemID
			answers[sq.ItemID] = map[string]any{"text": "My descriptive answer"}
		}
	}
	guest.must("PATCH", "/api/v1/attempts/"+join.AttemptID+"/answers", map[string]any{"answers": answers}, nil)
	// logged-in student joins too
	var sj service.JoinResult
	student.must("POST", "/api/v1/join/"+room.Code, map[string]any{}, &sj)
	var other2 map[string]any
	if code := student.do("GET", "/api/v1/attempts/"+join.AttemptID, nil, &other2); code != 404 {
		t.Fatalf("student must not read another attempt: %d", code)
	}
	// close now auto-submits both
	setter.must("POST", "/api/v1/rooms/"+room.ID+"/close", nil, &room)
	if room.Status != "closed" || room.Counts.Writing != 0 || room.Counts.Submitted != 2 {
		t.Fatalf("close: %+v", room.Counts)
	}
	var queue service.GradingQueue
	setter.must("GET", "/api/v1/rooms/"+room.ID+"/grading", nil, &queue)
	var gradeOut map[string]any
	for _, ga := range queue.Attempts {
		if _, ok := ga.Answers[descItem]; ok {
			setter.must("PUT", "/api/v1/attempts/"+ga.AttemptID+"/grades", map[string]any{"grades": map[string]any{descItem: map[string]any{"marks": 4, "feedback": "Good"}}}, &gradeOut)
		}
	}
	if gradeOut["graded"] != true {
		t.Fatalf("attempt should be fully graded: %v", gradeOut)
	}
	var res service.RoomResults
	setter.must("GET", "/api/v1/rooms/"+room.ID+"/results", nil, &res)
	if len(res.Rows) != 2 || res.Rows[0].TotalScore == nil {
		t.Fatalf("results %+v", res.Rows)
	}
	guest.must("GET", "/api/v1/attempts/"+join.AttemptID, nil, &att)
	if att.Result == nil || att.Result.PendingGrading || att.Result.TotalScore < 4 {
		t.Fatalf("guest result %+v", att.Result)
	}
	var mine []service.MyAttempt
	student.must("GET", "/api/v1/me/attempts", nil, &mine)
	if len(mine) != 1 || !mine[0].Released {
		t.Fatalf("my tests %+v", mine)
	}

	// ----- audit, settings, health -----
	var audit service.Page[service.AuditView]
	manager.must("GET", "/api/v1/audit-logs?action=rooms.", nil, &audit)
	if len(audit.Items) < 3 {
		t.Fatal("audit log should record room actions")
	}
	var health service.Health
	e.client().must("GET", "/api/v1/health", nil, &health)
	if health.SchemaVersion != 2 || health.PasswordHashing {
		t.Fatalf("health %+v", health)
	}
}

func TestAuthFlows(t *testing.T) {
	e := setup(t)
	c := e.client()
	c.must("POST", "/api/v1/auth/register", map[string]string{"fullName": "Ravi", "email": "ravi@example.test", "password": "Kaveri#77"}, nil)
	var body map[string]map[string]any
	if code := c.do("POST", "/api/v1/auth/login", map[string]string{"email": "ravi@example.test", "password": "Kaveri#77"}, &body); code != 403 || body["error"]["code"] != "email_unverified" {
		t.Fatalf("unverified login: %d %v", code, body)
	}
	token := lastToken(t, e, "ravi@example.test", "/verify-email")
	c.must("POST", "/api/v1/auth/verify-email", map[string]string{"token": token}, nil)
	c.login("ravi@example.test", "Kaveri#77")
	var me service.UserView
	c.must("GET", "/api/v1/me", nil, &me)
	if me.Role != "student" || !me.EmailVerified {
		t.Fatalf("me %+v", me)
	}
	// refresh rotation and reuse detection
	rtCookie := cookie(c, e.srv.URL+"/api/v1/auth", "qp_rt")
	c.must("POST", "/api/v1/auth/refresh", nil, nil)
	stolen := e.client()
	u := mustURL(e.srv.URL + "/api/v1/auth")
	stolen.http.Jar.SetCookies(u, []*http.Cookie{{Name: "qp_rt", Value: rtCookie, Path: "/api/v1/auth"}})
	if code := stolen.do("POST", "/api/v1/auth/refresh", nil, nil); code != 401 {
		t.Fatalf("reused refresh token must fail: %d", code)
	}
	if code := c.do("POST", "/api/v1/auth/refresh", nil, nil); code != 401 {
		t.Fatalf("whole family must be revoked after reuse: %d", code)
	}
	// forgot password, generic response, reset
	c.must("POST", "/api/v1/auth/forgot-password", map[string]string{"email": "nobody@example.test"}, nil)
	c.must("POST", "/api/v1/auth/forgot-password", map[string]string{"email": "ravi@example.test"}, nil)
	reset := lastToken(t, e, "ravi@example.test", "/reset-password")
	c.must("POST", "/api/v1/auth/reset-password", map[string]string{"token": reset, "password": "Godavari#1"}, nil)
	if code := c.do("POST", "/api/v1/auth/reset-password", map[string]string{"token": reset, "password": "Godavari#2"}, nil); code != 422 {
		t.Fatalf("reset token must be single-use: %d", code)
	}
	c.login("ravi@example.test", "Godavari#1")
	// lockout after 10 failures
	bad := e.client()
	for i := 0; i < 10; i++ {
		bad.do("POST", "/api/v1/auth/login", map[string]string{"email": "ravi@example.test", "password": "wrong-pass"}, nil)
	}
	if code := bad.do("POST", "/api/v1/auth/login", map[string]string{"email": "ravi@example.test", "password": "Godavari#1"}, &body); code != 403 || body["error"]["code"] != "account_locked" {
		t.Fatalf("expected lockout: %d %v", code, body)
	}
	e.clock.Advance(16 * time.Minute)
	bad.login("ravi@example.test", "Godavari#1")
}

func lastToken(t *testing.T, e *env, to, path string) string {
	t.Helper()
	_, _ = e.b.Service.Mail.ProcessDue(context.Background(), 50)
	for _, m := range e.b.Mailbox.Recent(50) {
		if m.To == to {
			if i := strings.Index(m.Body, path+"?token="); i >= 0 {
				rest := m.Body[i+len(path)+len("?token="):]
				return strings.Fields(rest)[0]
			}
		}
	}
	t.Fatalf("no email to %s with %s", to, path)
	return ""
}

func cookie(c *client, u, name string) string {
	for _, ck := range c.http.Jar.Cookies(mustURL(u)) {
		if ck.Name == name {
			return ck.Value
		}
	}
	return ""
}

func TestMain(m *testing.M) {
	if os.Getenv("PYSQLITE_SHIM") == "" {
		_ = os.Setenv("PYSQLITE_SHIM", "../../../../tools/sandbox/shim.py") // only used with -tags pysqlite
	}
	os.Exit(m.Run())
}
