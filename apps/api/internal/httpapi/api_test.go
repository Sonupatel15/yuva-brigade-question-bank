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
	"qpp/api/internal/mail"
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
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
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

type testMailTransport func(mail.Message) error

func (f testMailTransport) Send(_ context.Context, _ mail.SenderCredential, msg mail.Message) error {
	return f(msg)
}

func TestMailDiagnosticOnlyAttemptsItsOwnMessage(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	s := e.b.Service
	if err := s.DB.Batch(ctx, s.Mail.Enqueue("older@example.test", "test", nil)); err != nil {
		t.Fatal(err)
	}
	var recipients []string
	s.Mail.Transport = testMailTransport(func(msg mail.Message) error {
		recipients = append(recipients, msg.To)
		if msg.To == "diagnostic@example.test" {
			return fmt.Errorf("SMTP connection refused")
		}
		return nil
	})
	if err := s.Mail.SendTest(ctx, "diagnostic@example.test"); err == nil || !strings.Contains(err.Error(), "SMTP connection refused") {
		t.Fatalf("diagnostic must report its own delivery failure, got %v", err)
	}
	if len(recipients) != 1 || recipients[0] != "diagnostic@example.test" {
		t.Fatalf("unexpected SMTP recipients: %v", recipients)
	}
	e.clock.T = e.clock.T.Add(16 * time.Minute)
	s.Mail.Transport = e.b.Mailbox
	if err := s.Mail.SendTest(ctx, "success@example.test"); err != nil {
		t.Fatal(err)
	}
	messages := e.b.Mailbox.Recent(3)
	if len(messages) != 1 || messages[0].To != "success@example.test" {
		t.Fatalf("expected to send only the new diagnostic, got %v", messages)
	}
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

func TestAdminAccountCreation(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()
	const password = "Temp#1234"
	missing := map[string]any{"email": "invite@example.test", "fullName": "Invite User", "role": "student", "useTemporaryPassword": true}
	if code := admin.do("POST", "/api/v1/users", missing, nil); code != 422 {
		t.Fatalf("manual creation without a password: got %d, want 422", code)
	}
	delete(missing, "useTemporaryPassword")
	var invited struct{ Status string }
	admin.must("POST", "/api/v1/users", missing, &invited)
	if invited.Status != "pending" {
		t.Fatalf("email invitation status: %q", invited.Status)
	}
	for _, role := range []string{"student", "setter", "admin"} {
		t.Run(role, func(t *testing.T) {
			email := role + "@example.test"
			input := map[string]any{"email": email, "fullName": "New Account", "role": role, "useTemporaryPassword": true, "tempPassword": password}
			var data json.RawMessage
			admin.must("POST", "/api/v1/users", input, &data)
			var created struct {
				ID, Role, Status   string
				MustChangePassword bool
			}
			if err := json.Unmarshal(data, &created); err != nil {
				t.Fatal(err)
			}
			if created.Role != role || created.Status != "active" || !created.MustChangePassword || bytes.Contains(data, []byte(password)) {
				t.Fatal("expected an active account with a required password change and no password in the response")
			}
			c := e.client()
			c.login(email, password)
			var denied json.RawMessage
			if code := c.do("GET", "/api/v1/questions", nil, &denied); code != 403 || !bytes.Contains(denied, []byte("password_change_required")) {
				t.Fatalf("expected forced password change, got %d %s", code, denied)
			}
			c.must("POST", "/api/v1/auth/change-password", map[string]string{"currentPassword": password, "newPassword": "New#2027"}, nil)
			path := "/api/v1/users/" + created.ID
			admin.must("PATCH", path, map[string]string{"status": "disabled"}, nil)
			if code := c.do("POST", "/api/v1/auth/refresh", nil, nil); code != 401 {
				t.Fatalf("disabled account could refresh: %d", code)
			}
			admin.must("PATCH", path, map[string]string{"status": "active"}, nil)
			c.login(email, "New#2027")
		})
	}
}

func mcq(n int, diff int, topic string) map[string]any {
	return map[string]any{"row": n + 1, "slNo": fmt.Sprint(n), "question": fmt.Sprintf("Sample question number %d about %s?", n, topic),
		"options":       []string{fmt.Sprintf("Alpha %d", n), fmt.Sprintf("Beta %d", n), fmt.Sprintf("Gamma %d", n), fmt.Sprintf("Delta %d", n)},
		"correctAnswer": "2", "difficulty": fmt.Sprint(diff), "marks": "", "topic": topic, "subject": "History", "tags": "sample; t" + fmt.Sprint(diff)}
}

func TestStaffSharingAndTemplateDefaults(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()
	owner := e.userClient(admin, "owner@example.test", "setter")
	teacher := e.userClient(admin, "teacher@example.test", "setter")
	var account service.UserView
	teacher.must("GET", "/api/v1/me", nil, &account)
	groupInput := service.TeacherGroup{Name: "Moderators", Members: []string{account.ID}}
	admin.must("POST", "/api/v1/teacher-groups", groupInput, nil)
	var directory service.TeacherDirectory
	admin.must("GET", "/api/v1/staff-directory", nil, &directory)
	if len(directory.Groups) != 1 || len(directory.Groups[0].Members) != 1 {
		t.Fatal("expected populated teacher group")
	}
	groupID := directory.Groups[0].ID

	var templates []service.TemplateView
	teacher.must("GET", "/api/v1/templates", nil, &templates)
	platformTemplate := templates[0].ID
	if code := teacher.do("PATCH", "/api/v1/templates/"+platformTemplate, map[string]string{"name": "Forbidden edit"}, nil); code != 403 {
		t.Fatalf("admin template cannot be edited by a teacher; got %d", code)
	}
	var tpl service.TemplateView
	owner.must("POST", "/api/v1/templates", map[string]string{"name": "Teacher template"}, &tpl)
	owner.must("PUT", "/api/v1/templates/personal-default", map[string]string{"templateId": tpl.ID}, nil)
	teacher.must("GET", "/api/v1/templates", nil, &templates)
	for _, entry := range templates {
		if entry.IsPersonalDefault || (entry.ID == tpl.ID && entry.CanEdit) {
			t.Fatal("template defaults and edit rights must not leak between teachers")
		}
	}

	var q service.QuestionView
	owner.must("POST", "/api/v1/questions", map[string]any{"type": "descriptive", "stem": "Explain the answer", "modelAnswer": "A model answer", "difficulty": 2}, &q)
	var paper service.PaperView
	owner.must("POST", "/api/v1/papers", map[string]any{"selectionMode": "manual", "pinnedQuestionIds": []string{q.ID},
		"details": map[string]string{"title": "Shared exam"}}, &paper)
	if paper.TemplateID != tpl.ID {
		t.Fatal("generation did not use the owner's personal default")
	}
	paperPath := "/api/v1/papers/" + paper.ID
	if code := teacher.do("GET", paperPath, nil, nil); code != 404 {
		t.Fatalf("unshared paper was visible: %d", code)
	}
	paperShare := "/api/v1/staff-shares/papers/" + paper.ID
	owner.must("PUT", paperShare, map[string]any{"grants": []service.ShareGrant{{TargetType: "group", TargetID: groupID, Permission: "view"}}}, nil)
	var library service.Page[service.PaperView]
	teacher.must("GET", "/api/v1/papers", nil, &library)
	if len(library.Items) != 1 || library.Items[0].CanEdit || library.Items[0].CanShare {
		t.Fatal("view-only group grant did not yield read-only library access")
	}
	if code := teacher.do("POST", paperPath+"/keep", nil, nil); code != 403 {
		t.Fatalf("view-only teacher could modify a paper: %d", code)
	}
	if code := teacher.do("POST", paperPath+"/finalise", nil, nil); code != 403 {
		t.Fatalf("view-only teacher could finalise a paper: %d", code)
	}
	owner.must("PUT", paperShare, map[string]any{"grants": []service.ShareGrant{{TargetType: "teacher", TargetID: account.ID, Permission: "edit"}}}, nil)
	teacher.must("POST", paperPath+"/keep", nil, nil)
	if code := teacher.do("PUT", paperShare, map[string]any{"grants": []any{}}, nil); code != 404 {
		t.Fatalf("editor could change paper access: %d", code)
	}
	admin.must("POST", paperPath+"/finalise", nil, &paper)
	if paper.Status != "finalised" {
		t.Fatalf("administrator could not finalise another staff member's paper: %+v", paper)
	}
	var room service.RoomView
	owner.must("POST", "/api/v1/rooms", map[string]any{"paperId": paper.ID}, &room)
	roomPath := "/api/v1/rooms/" + room.ID
	owner.must("PUT", "/api/v1/staff-shares/rooms/"+room.ID, map[string]any{"grants": []service.ShareGrant{{TargetType: "group", TargetID: groupID, Permission: "grade"}}}, nil)
	teacher.must("GET", roomPath+"/grading", nil, nil)
	if code := teacher.do("POST", roomPath+"/open", nil, nil); code != 403 {
		t.Fatalf("grading grant unexpectedly allowed room management: %d", code)
	}
	groupInput.Members = []string{}
	admin.must("PUT", "/api/v1/teacher-groups/"+groupID, groupInput, nil)
	if code := teacher.do("GET", roomPath+"/grading", nil, nil); code != 404 {
		t.Fatalf("removing group membership did not revoke grading access: %d", code)
	}
	admin.must("GET", roomPath+"/grading", nil, nil)
	owner.must("PUT", paperShare, map[string]any{"grants": []service.ShareGrant{}}, nil)
	owner.must("PUT", "/api/v1/staff-shares/rooms/"+room.ID, map[string]any{"grants": []service.ShareGrant{{TargetType: "teacher", TargetID: account.ID, Permission: "edit"}}}, nil)
	if code := teacher.do("GET", paperPath, nil, nil); code != 404 {
		t.Fatalf("session editor unexpectedly gained access to the paper: %d", code)
	}
	teacher.must("GET", roomPath, nil, &room)
	if !room.CanEdit || room.CanGrade || len(room.PaperSets) != 1 || room.PaperSets[0] != "A" {
		t.Fatalf("session editor needs the available set codes without broader access: %+v", room)
	}
	teacher.must("PATCH", roomPath, map[string]any{"title": "Edited session", "setMode": "single", "setCode": "A", "version": room.Version}, &room)
	if room.Title != "Edited session" {
		t.Fatalf("session-only editor could not save changes: %+v", room)
	}
	teacher.must("POST", roomPath+"/open", nil, nil)
	teacher.must("POST", roomPath+"/close", nil, &room)
	if room.Status != "closed" {
		t.Fatalf("session-only editor could not close the session: %+v", room)
	}
}

func TestQuestionAndPaperLanguageFilters(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()
	const stem = "\u0c95\u0ca8\u0ccd\u0ca8\u0ca1 language question"
	var question service.QuestionView
	admin.must("POST", "/api/v1/questions", map[string]any{"type": "descriptive", "stem": stem, "modelAnswer": "A model answer", "difficulty": 2, "language": "Kannada"}, &question)
	if question.Language != "kn" || question.Stem != stem {
		t.Fatalf("language or Unicode text did not round-trip: %+v", question)
	}
	var questions service.Page[service.QuestionView]
	admin.must("GET", "/api/v1/questions?language=hi", nil, &questions)
	if len(questions.Items) != 0 {
		t.Fatal("wrong language matched")
	}
	admin.must("GET", "/api/v1/questions?language=kn", nil, &questions)
	if len(questions.Items) != 1 || questions.Total == nil || *questions.Total != 1 {
		t.Fatal("Kannada filter did not match")
	}
	var available service.Availability
	admin.must("POST", "/api/v1/questions/availability", map[string]any{"filters": map[string]any{"languages": []string{"kn"}}}, &available)
	if available.Descriptive[1] != 1 {
		t.Fatalf("automatic selection did not match an untagged Kannada question: %+v", available)
	}
	var paper service.PaperView
	admin.must("POST", "/api/v1/papers", map[string]any{"selectionMode": "manual", "pinnedQuestionIds": []string{question.ID}, "details": map[string]string{"title": "Kannada paper"}}, &paper)
	admin.must("PATCH", "/api/v1/questions/"+question.ID, map[string]any{"partial": true, "language": "en"}, nil)
	var papers service.Page[service.PaperView]
	admin.must("GET", "/api/v1/papers?language=kn&from=2026-12-01&to=2026-12-01", nil, &papers)
	if len(papers.Items) != 1 || papers.Items[0].ID != paper.ID {
		t.Fatal("saved paper did not retain the Kannada language snapshot")
	}
}

func TestQuestionEditorAutoDetectsOnlyWhenRequestedOrOnCreate(t *testing.T) {
	admin := setup(t).adminClient()
	var question service.QuestionView
	admin.must("POST", "/api/v1/questions", map[string]any{
		"type": "descriptive", "stem": "भारत की राजधानी क्या है?", "modelAnswer": "नई दिल्ली", "difficulty": 2,
	}, &question)
	if question.Language != "hi" {
		t.Fatalf("omitted language on create = %q; want hi", question.Language)
	}
	path := "/api/v1/questions/" + question.ID
	admin.must("PATCH", path, map[string]any{"partial": true, "language": "und"}, &question)
	if question.Language != "und" {
		t.Fatalf("explicit Unspecified = %q; want und", question.Language)
	}
	admin.must("PATCH", path, map[string]any{"partial": true, "stem": "भारताची राजधानी कोणती आहे?"}, &question)
	if question.Language != "und" {
		t.Fatalf("omitted language on edit = %q; want und", question.Language)
	}
	admin.must("PATCH", path, map[string]any{"partial": true, "language": "auto"}, &question)
	if question.Language != "mr" {
		t.Fatalf("explicit auto after edit = %q; want mr", question.Language)
	}
}

func TestImportLanguageReviewAndTwoOptions(t *testing.T) {
	e := setup(t)
	staff := e.adminClient()
	var batch service.CreateImportResult
	staff.must("POST", "/api/v1/imports", map[string]any{"fileName": "languages.xlsx", "fileSha256": strings.Repeat("c", 64), "totalRows": 5}, &batch)
	path := "/api/v1/imports/" + batch.Batch.ID
	rows := []map[string]any{
		{"row": 2, "question": "\u0c88 \u0c89\u0ca4\u0ccd\u0ca4\u0cb0 \u0cb8\u0cb0\u0cbf\u0caf\u0cc7?", "options": []string{"Yes", "No"}, "correctAnswer": "B"},
		{"row": 3, "question": "What is given \u0c87\u0cb2\u0ccd\u0cb2\u0cbf?", "options": []string{"Yes", "No"}, "correctAnswer": "A"},
		{"row": 4, "question": "Where is the palace?", "language": "Kannada", "options": []string{"Here", "There"}, "correctAnswer": "B"},
		{"row": 5, "question": "Is the data correct?", "options": []string{"Yes"}, "correctAnswer": "A"},
		{"row": 6, "question": "2 + 2 = ?", "options": []string{"ನಾಲ್ಕು", "ಐದು"}, "correctAnswer": "A"},
	}
	for _, row := range rows {
		row["difficulty"] = "2"
	}
	chunk := map[string]any{"mcq": rows, "final": true}
	var report []service.ImportRowResult
	staff.must("POST", path+"/rows", chunk, &report)
	if len(report) != 5 || report[0].Language != "kn" || !report[0].DetectedLanguage ||
		report[1].Language != "und" || report[1].LanguageReview == "" ||
		report[2].Language != "kn" || report[2].DetectedLanguage || report[2].LanguageReview != "" ||
		report[3].Status != "invalid" || report[3].Stem != rows[3]["question"] ||
		report[4].Language != "kn" || !report[4].DetectedLanguage {
		t.Fatalf("unexpected report: %+v", report)
	}
	var committed service.ImportBatchView
	staff.must("POST", path+"/commit", chunk, &committed)
	staff.must("GET", path, nil, &committed)
	if committed.InsertedRows != 4 || committed.InvalidRows != 1 || len(committed.Rows) != 5 {
		t.Fatalf("unexpected commit: %+v", committed)
	}
	var question service.QuestionView
	staff.must("GET", "/api/v1/questions/"+committed.Rows[0].QuestionID, nil, &question)
	if question.Language != "kn" || question.Stem != rows[0]["question"] ||
		len(question.Options) != 2 || question.Options[0].Text != "Yes" || question.Options[0].Correct || !question.Options[1].Correct {
		t.Fatalf("unexpected question: %+v", question)
	}
}

func TestEndToEnd(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()

	// ----- roles -----
	setter := e.userClient(admin, "setter@example.test", "setter")
	student := e.userClient(admin, "student@example.test", "student")
	if code := admin.do("POST", "/api/v1/users", map[string]string{"email": "x@example.test", "fullName": "X", "role": "manager"}, nil); code != 422 {
		t.Fatalf("retired role must not be created: %d", code)
	}
	if code := setter.do("GET", "/api/v1/users", nil, nil); code != 403 {
		t.Fatalf("setter cannot list users: %d", code)
	}
	if code := setter.do("PATCH", "/api/v1/settings", map[string]any{"readOnly": false}, nil); code != 403 {
		t.Fatalf("setter cannot change settings: %d", code)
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
	// Other setters cannot see it; administrators can.
	other := e.userClient(admin, "setter2@example.test", "setter")
	if code := other.do("GET", "/api/v1/papers/"+paper.ID, nil, nil); code != 404 {
		t.Fatalf("other setter must not see paper: %d", code)
	}
	admin.must("GET", "/api/v1/papers/"+paper.ID, nil, nil)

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
	admin.must("GET", "/api/v1/audit-logs?action=rooms.", nil, &audit)
	if len(audit.Items) < 3 {
		t.Fatal("audit log should record room actions")
	}
	var health service.Health
	e.client().must("GET", "/api/v1/health", nil, &health)
	if health.SchemaVersion != config.MinSchemaVersion || health.PasswordHashing {
		t.Fatalf("health %+v", health)
	}
}

func TestLegacyManagerAndQuestionMigration(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	full := filepath.Join("..", "..", "..", "..", "db", "migrations")
	for _, name := range []string{"0001_initial_schema.sql", "0002_reference_settings.sql", "0003_remove_test_data.sql"} {
		body, err := os.ReadFile(filepath.Join(full, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = raw.Close() })
	raw.SetMaxOpenConns(1)
	db := store.Open(raw, false)
	if _, err := store.Migrate(ctx, db, dir); err != nil {
		t.Fatal(err)
	}
	if err := db.Batch(ctx,
		store.S(`INSERT INTO users(id,email,full_name,password_hash,password_scheme,role,created_at,updated_at,token_version)
			VALUES ('owner','legacy@example.test','Previous Manager','test','plain','manager','a','a',3)`),
		store.S(`INSERT INTO refresh_tokens(id,user_id,family_id,token_hash,issued_at,expires_at) VALUES ('r','owner','f','hash','a','b')`),
		store.S(`INSERT INTO subjects(id,name,created_at,updated_at) VALUES ('s','History','a','a')`),
		store.S(`INSERT INTO topics(id,subject_id,name,created_at,updated_at) VALUES ('t','s','Empires','a','a')`),
		store.S(`INSERT INTO questions(id,type,stem,marks,difficulty,subject_id,topic_id,content_hash,created_at,updated_at,created_by,updated_by)
			VALUES ('q','descriptive','Explain an empire',5,2,'s','t','hash','a','a','owner','owner')`),
	); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Migrate(ctx, db, full); err != nil {
		t.Fatal(err)
	}
	got, err := db.One(ctx, `SELECT u.role, u.token_version, r.revoke_reason, q.negative_mark
		FROM users u JOIN refresh_tokens r ON r.user_id = u.id AND r.revoked_at IS NOT NULL
		JOIN questions q ON q.created_by = u.id
		JOIN question_subjects s ON s.question_id = q.id AND s.subject_id = 's'
		JOIN question_topics t ON t.question_id = q.id AND t.topic_id = 't'
		WHERE u.id = 'owner' AND q.id = 'q'`)
	if err != nil || got == nil || got.Str("role") != "setter" || got.Int("token_version") != 4 ||
		got.Str("revoke_reason") != "role_changed" || got.Float("negative_mark") != 0 {
		t.Fatalf("migration did not preserve ownership and taxonomy or retire credentials: row=%v, err=%v", got, err)
	}
}

func TestClassificationsAndDeductionSnapshots(t *testing.T) {
	e := setup(t)
	staff := e.adminClient()
	var batch service.CreateImportResult
	staff.must("POST", "/api/v1/imports", map[string]any{"fileName": "multi.xlsx", "fileSha256": strings.Repeat("b", 64), "totalRows": 1}, &batch)
	row := mcq(1, 2, "Empires")
	row["subject"] = "History; Literature"
	row["topic"], row["tags"], row["negativeMark"] = "History > Empires; Literature > Poetry", "essay; archive", "0.75"
	chunk := map[string]any{"mcq": []map[string]any{row}, "final": true}
	staff.must("POST", "/api/v1/imports/"+batch.Batch.ID+"/rows", chunk, nil)
	staff.must("POST", "/api/v1/imports/"+batch.Batch.ID+"/commit", chunk, nil)

	var taxonomy service.Taxonomy
	staff.must("GET", "/api/v1/taxonomy", nil, &taxonomy)
	var literatureID, poetryID string
	for _, s := range taxonomy.Subjects {
		if s.Name == "Literature" && s.Count == 1 {
			literatureID = s.ID
		}
	}
	for _, topic := range taxonomy.Topics {
		if topic.Name == "Poetry" && topic.Count == 1 {
			poetryID = topic.ID
		}
	}
	if literatureID == "" || poetryID == "" {
		t.Fatal("secondary classifications were not counted")
	}
	var list service.Page[service.QuestionView]
	staff.must("GET", "/api/v1/questions?subject="+literatureID+"&topic="+poetryID, nil, &list)
	if len(list.Items) != 1 || len(list.Items[0].Subjects) != 2 || len(list.Items[0].Topics) != 2 || len(list.Items[0].Tags) != 2 || list.Items[0].NegativeMark != 0.75 {
		t.Fatalf("multi-value import not preserved: %+v", list.Items)
	}
	imported := list.Items[0]
	var desc service.QuestionView
	staff.must("POST", "/api/v1/questions", map[string]any{"type": "descriptive", "stem": "Explain a shared idea", "modelAnswer": "A model answer",
		"difficulty": 2, "topic": "> Ideas; > Examples"}, &desc)
	staff.must("GET", "/api/v1/questions?subject="+literatureID+",other", nil, &list)
	if len(list.Items) != 2 || len(desc.Topics) != 2 || desc.NegativeMark != 0 {
		t.Fatalf("Other must include questions with no subjects even if they have topics: %+v", list.Items)
	}
	var availability service.Availability
	staff.must("POST", "/api/v1/questions/availability", map[string]any{"filters": map[string]any{"includeTopicIds": []string{poetryID}}}, &availability)
	if availability.MCQ[1] != 1 || availability.Descriptive[1] != 0 {
		t.Fatalf("generation did not use secondary topic: %+v", availability)
	}

	var templates []service.TemplateView
	staff.must("GET", "/api/v1/templates", nil, &templates)
	gen := map[string]any{"selectionMode": "manual", "pinnedQuestionIds": []string{imported.ID, desc.ID},
		"details": map[string]string{"title": "Mixed classification exam"}, "templateId": templates[0].ID}
	var paper, zeroPaper service.PaperView
	staff.must("POST", "/api/v1/papers", gen, &paper)
	gen["negativeMarkOverride"] = 0
	staff.must("POST", "/api/v1/papers", gen, &zeroPaper)
	if paper.Items[0].NegativeMark != 0.75 || paper.Items[1].NegativeMark != 0 || zeroPaper.Items[0].NegativeMark != 0 {
		t.Fatalf("bad deductions in generated papers: %+v %+v", paper.Items, zeroPaper.Items)
	}
	staff.must("PATCH", "/api/v1/questions/"+imported.ID, map[string]any{"partial": true, "negativeMark": 0.5}, nil)
	staff.must("POST", "/api/v1/questions/"+imported.ID+"/versions/1/restore", nil, &imported)
	if len(imported.Subjects) != 2 || len(imported.Topics) != 2 || imported.NegativeMark != 0.75 {
		t.Fatalf("version restore lost classifications or deduction: %+v", imported)
	}
	staff.must("PATCH", "/api/v1/questions/"+imported.ID, map[string]any{"partial": true, "negativeMark": 0.5}, nil)
	staff.must("POST", "/api/v1/papers/"+paper.ID+"/keep", nil, nil)

	for _, tc := range []struct {
		name     string
		override any
		want     float64
	}{{"paper deduction", nil, 0.75}, {"explicit zero", 0, 0}, {"session override", 0.25, 0.25}} {
		t.Run(tc.name, func(t *testing.T) {
			sub := *e
			sub.t = t
			staff := *staff
			staff.e = &sub
			var room service.RoomView
			staff.must("POST", "/api/v1/rooms", map[string]any{"paperId": paper.ID, "negativeMark": tc.override,
				"durationMinutes": 20, "resultsVisibility": "immediate", "showCorrectAnswers": true}, &room)
			staff.must("POST", "/api/v1/rooms/"+room.ID+"/open", nil, &room)
			guest := sub.client()
			var joined service.JoinResult
			guest.must("POST", "/api/v1/join/"+room.Code, map[string]string{"guestName": "Test guest"}, &joined)
			url := "/api/v1/attempts/" + joined.AttemptID
			var att service.AttemptView
			guest.must("GET", url, nil, &att)
			answers := map[string]any{}
			for _, q := range att.Questions {
				if q.Section == "mcq" {
					if q.NegativeMark != tc.want {
						t.Fatalf("player deduction = %v, want %v", q.NegativeMark, tc.want)
					}
					answers[q.ItemID] = map[string]any{"sel": []int{0}} // mcq(1, ...) marks option 2 correct.
				}
			}
			guest.must("PATCH", url+"/answers", map[string]any{"answers": answers}, nil)
			guest.must("POST", url+"/submit", nil, nil)
			guest.must("GET", url, nil, &att)
			if att.Result == nil || att.Result.TotalScore != 0 {
				t.Fatalf("total must not go below 0: %+v", att.Result)
			}
			for _, q := range att.Result.Questions {
				want := 0.0
				if _, ok := answers[q.ItemID]; ok {
					want = -tc.want
				}
				if q.Awarded != want {
					t.Fatalf("item score = %v, want %v", q.Awarded, want)
				}
			}
		})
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
	login := map[string]string{"email": "ravi@example.test", "password": "Kaveri#77", "role": "admin"}
	if code := c.do("POST", "/api/v1/auth/login", login, &body); code != 403 || body["error"]["code"] != "login_role_mismatch" {
		t.Fatalf("mismatched login role: %d %v", code, body)
	}
	if code := c.do("GET", "/api/v1/me", nil, nil); code != 401 {
		t.Fatalf("role mismatch created a session: %d", code)
	}
	login["role"] = "student"
	c.must("POST", "/api/v1/auth/login", login, nil)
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
