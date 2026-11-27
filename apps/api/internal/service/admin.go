package service

import (
	"context"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/config"
	"qpp/api/internal/domain"
	"qpp/api/internal/generator"
	"qpp/api/internal/store"
)

// SettingsView is the admin settings screen data.
type SettingsView struct {
	Settings
	PasswordHashingEnabled bool   `json:"passwordHashingEnabled"`
	PasswordScheme         string `json:"passwordScheme"`
	MailMode               string `json:"mailMode"`
	AppEnv                 string `json:"appEnv"`
	WritesToday            int    `json:"writesToday"`
	WriteLimit             int    `json:"writeLimit"`
	WriteWarning           bool   `json:"writeWarning"`
}

// FreePlanDailyWrites is the D1 free allowance (spec 7.5).
const FreePlanDailyWrites = 100000

// GetSettings returns settings plus read-only environment flags and the write estimate.
func (s *Service) GetSettings(ctx context.Context) (SettingsView, error) {
	st, err := s.LoadSettings(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	v := SettingsView{Settings: st, PasswordHashingEnabled: s.Passwords.HashingEnabled, PasswordScheme: s.Passwords.Scheme,
		MailMode: s.Cfg.MailMode, AppEnv: s.Cfg.AppEnv, WriteLimit: FreePlanDailyWrites}
	if r, err := s.DB.One(ctx, "SELECT value FROM app_meta WHERE key = ?", "writes."+s.now().Format("2006-01-02")); err == nil && r != nil {
		v.WritesToday = r.Int("value")
	}
	v.WriteWarning = v.WritesToday >= FreePlanDailyWrites*70/100
	return v, nil
}

// SettingsPatch updates admin-editable settings.
type SettingsPatch struct {
	DifficultyTable         map[string][generator.Levels]int `json:"difficultyTable"`
	SelfRegistrationEnabled *bool                            `json:"selfRegistrationEnabled"`
	DraftRetentionDays      *int                             `json:"draftRetentionDays"`
	PurgeEnabled            *bool                            `json:"purgeEnabled"`
	PurgeAfterDays          *int                             `json:"purgeAfterDays"`
	ReadOnly                *bool                            `json:"readOnly"`
}

// UpdateSettings validates and stores settings (admin only), audited.
func (s *Service) UpdateSettings(ctx context.Context, a *Actor, in SettingsPatch) (SettingsView, error) {
	before, err := s.LoadSettings(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	now := s.nowS()
	set := func(key, val string) store.Stmt {
		return store.S(`INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, val, now)
	}
	var stmts []store.Stmt
	if in.DifficultyTable != nil {
		if len(in.DifficultyTable) != 5 {
			return SettingsView{}, domain.ErrInvalid("difficultyTable", "Provide rows for levels 1 to 5")
		}
		for lvl := 1; lvl <= 5; lvl++ {
			row, ok := in.DifficultyTable[strconv.Itoa(lvl)]
			sum := 0
			for _, p := range row {
				if p < 0 {
					ok = false
				}
				sum += p
			}
			if !ok || sum != 100 {
				return SettingsView{}, domain.ErrInvalid("difficultyTable", "Each level must have five non-negative percentages adding up to 100 (level "+strconv.Itoa(lvl)+")")
			}
		}
		stmts = append(stmts, set("settings.difficulty_table", store.MustJSON(in.DifficultyTable)))
	}
	if in.SelfRegistrationEnabled != nil {
		stmts = append(stmts, set("settings.self_registration_enabled", strconv.FormatBool(*in.SelfRegistrationEnabled)))
	}
	if in.DraftRetentionDays != nil {
		if *in.DraftRetentionDays < 1 || *in.DraftRetentionDays > 365 {
			return SettingsView{}, domain.ErrInvalid("draftRetentionDays", "1 to 365 days")
		}
		stmts = append(stmts, set("settings.draft_retention_days", strconv.Itoa(*in.DraftRetentionDays)))
	}
	if in.PurgeEnabled != nil {
		stmts = append(stmts, set("settings.purge_enabled", strconv.FormatBool(*in.PurgeEnabled)))
	}
	if in.PurgeAfterDays != nil {
		if *in.PurgeAfterDays < 30 {
			return SettingsView{}, domain.ErrInvalid("purgeAfterDays", "At least 30 days")
		}
		stmts = append(stmts, set("settings.purge_after_days", strconv.Itoa(*in.PurgeAfterDays)))
	}
	if in.ReadOnly != nil {
		stmts = append(stmts, set("read_only", strconv.FormatBool(*in.ReadOnly)))
	}
	if len(stmts) == 0 {
		return s.GetSettings(ctx)
	}
	stmts = append(stmts, s.audit(a, "settings.update", "settings", "", before, in))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return SettingsView{}, err
	}
	return s.GetSettings(ctx)
}

// SenderView is a mail sender's health (no credentials).
type SenderView struct {
	ID                  string  `json:"id"`
	Email               string  `json:"email"`
	DisplayName         string  `json:"displayName"`
	Enabled             bool    `json:"enabled"`
	DailyLimit          int     `json:"dailyLimit"`
	SentToday           int     `json:"sentToday"`
	LastUsedAt          *string `json:"lastUsedAt"`
	ConsecutiveFailures int     `json:"consecutiveFailures"`
	CooldownUntil       *string `json:"cooldownUntil"`
	LastError           *string `json:"lastError"`
	HasCredential       bool    `json:"hasCredential"`
}

// OutboxSummary counts queued and failed emails.
type OutboxSummary struct {
	Queued int `json:"queued"`
	Sent   int `json:"sent"`
	Failed int `json:"failed"`
}

// ListSenders returns sender health and outbox counts.
func (s *Service) ListSenders(ctx context.Context) (map[string]any, error) {
	rows, err := s.DB.Query(ctx, "SELECT * FROM mail_senders ORDER BY email")
	if err != nil {
		return nil, err
	}
	day := s.now().Format("2006-01-02")
	creds := map[string]bool{}
	for _, c := range s.Mail.Senders {
		creds[c.Email] = c.AppPassword != ""
	}
	out := []SenderView{}
	for _, r := range rows {
		v := SenderView{ID: r.Str("id"), Email: r.Str("email"), DisplayName: r.Str("display_name"), Enabled: r.Bool("enabled"),
			DailyLimit: r.Int("daily_limit"), LastUsedAt: r.NStr("last_used_at"), ConsecutiveFailures: r.Int("consecutive_failures"),
			CooldownUntil: r.NStr("cooldown_until"), LastError: r.NStr("last_error"), HasCredential: creds[r.Str("email")] || s.Mail.Mock}
		if r.Str("sent_day") == day {
			v.SentToday = r.Int("sent_count")
		}
		out = append(out, v)
	}
	var sum OutboxSummary
	counts, err := s.DB.Query(ctx, "SELECT status, COUNT(*) AS n FROM mail_outbox GROUP BY status")
	if err != nil {
		return nil, err
	}
	for _, c := range counts {
		switch c.Str("status") {
		case "queued":
			sum.Queued = c.Int("n")
		case "sent":
			sum.Sent = c.Int("n")
		case "failed":
			sum.Failed = c.Int("n")
		}
	}
	return map[string]any{"senders": out, "outbox": sum, "mailMode": s.Cfg.MailMode}, nil
}

// SenderPatch enables, disables or limits a sender.
type SenderPatch struct {
	Enabled    *bool `json:"enabled"`
	DailyLimit *int  `json:"dailyLimit"`
	ClearError bool  `json:"clearCooldown"`
}

// UpdateSender changes a sender.
func (s *Service) UpdateSender(ctx context.Context, a *Actor, id string, in SenderPatch) (map[string]any, error) {
	sets := []string{"updated_at = ?"}
	args := []any{s.nowS()}
	if in.Enabled != nil {
		sets, args = append(sets, "enabled = ?"), append(args, *in.Enabled)
	}
	if in.DailyLimit != nil {
		if *in.DailyLimit < 1 || *in.DailyLimit > 2000 {
			return nil, domain.ErrInvalid("dailyLimit", "1 to 2,000")
		}
		sets, args = append(sets, "daily_limit = ?"), append(args, *in.DailyLimit)
	}
	if in.ClearError {
		sets = append(sets, "cooldown_until = NULL", "consecutive_failures = 0", "last_error = NULL")
	}
	if err := s.DB.Batch(ctx, store.S("UPDATE mail_senders SET "+strings.Join(sets, ", ")+" WHERE id = ?", append(args, id)...),
		s.audit(a, "settings.mail_sender", "mail_sender", id, nil, in)); err != nil {
		return nil, err
	}
	return s.ListSenders(ctx)
}

// AuditView is one audit log row.
type AuditView struct {
	ID         string  `json:"id"`
	OccurredAt string  `json:"occurredAt"`
	ActorID    *string `json:"actorId"`
	ActorName  string  `json:"actorName,omitempty"`
	ActorRole  *string `json:"actorRole"`
	Action     string  `json:"action"`
	EntityType *string `json:"entityType"`
	EntityID   *string `json:"entityId"`
	Before     any     `json:"before,omitempty"`
	After      any     `json:"after,omitempty"`
	IP         *string `json:"ip,omitempty"`
}

// ListAudit searches the append-only audit log.
func (s *Service) ListAudit(ctx context.Context, action, actor, entityType, entityID, from, to, cursor string, limit int) (Page[AuditView], error) {
	where := []string{"1 = 1"}
	var args []any
	if action != "" {
		where, args = append(where, "l.action LIKE ?"), append(args, action+"%")
	}
	if actor != "" {
		where, args = append(where, "l.actor_id = ?"), append(args, actor)
	}
	if entityType != "" {
		where, args = append(where, "l.entity_type = ?"), append(args, entityType)
	}
	if entityID != "" {
		where, args = append(where, "l.entity_id = ?"), append(args, entityID)
	}
	if from != "" {
		where, args = append(where, "l.occurred_at >= ?"), append(args, from)
	}
	if to != "" {
		where, args = append(where, "l.occurred_at <= ?"), append(args, to+"T23:59:59.999Z")
	}
	limit = clampLimit(limit)
	offset, _ := strconv.Atoi(cursor)
	rows, err := s.DB.Query(ctx, `SELECT l.*, u.full_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id WHERE `+strings.Join(where, " AND ")+
		` ORDER BY l.occurred_at DESC, l.id DESC LIMIT ? OFFSET ?`, append(args, limit+1, offset)...)
	if err != nil {
		return Page[AuditView]{}, err
	}
	p := Page[AuditView]{Items: []AuditView{}}
	for i, r := range rows {
		if i == limit {
			p.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		v := AuditView{ID: r.Str("id"), OccurredAt: r.Str("occurred_at"), ActorID: r.NStr("actor_id"), ActorName: r.Str("full_name"),
			ActorRole: r.NStr("actor_role"), Action: r.Str("action"), EntityType: r.NStr("entity_type"), EntityID: r.NStr("entity_id"), IP: r.NStr("ip_address")}
		if r.Str("before_json") != "" {
			v.Before = r.RawJSON("before_json")
		}
		if r.Str("after_json") != "" {
			v.After = r.RawJSON("after_json")
		}
		p.Items = append(p.Items, v)
	}
	return p, nil
}

// Health is GET /health (spec 15.5, 22.4).
type Health struct {
	Status           string `json:"status"`
	AppVersion       string `json:"appVersion"`
	Commit           string `json:"commit"`
	SchemaVersion    int    `json:"schemaVersion"`
	MinSchemaVersion int    `json:"minSchemaVersion"`
	PasswordHashing  bool   `json:"password_hashing"`
	Environment      string `json:"environment"`
	Database         string `json:"database"`
	ServerTime       string `json:"serverTime"`
}

// Health checks D1 connectivity and the schema version.
func (s *Service) Health(ctx context.Context) (Health, error) {
	h := Health{Status: "ok", AppVersion: config.AppVersion, Commit: config.Commit, MinSchemaVersion: s.Cfg.MinSchemaVersion,
		PasswordHashing: s.Passwords.HashingEnabled, Environment: s.Cfg.AppEnv, Database: "ok", ServerTime: s.nowS()}
	v, err := store.SchemaVersion(ctx, s.DB)
	if err != nil {
		h.Status, h.Database = "error", "unreachable"
		return h, nil
	}
	h.SchemaVersion = v
	if v < s.Cfg.MinSchemaVersion {
		h.Status = "schema_too_old"
	}
	return h, nil
}

// ---------- Scheduled jobs (two cron schedules, spec 7.2) ----------

// JobReport summarises a cron run.
type JobReport map[string]int

// Sweep runs every 30 minutes: due room changes, expired attempts, grading, email retries.
func (s *Service) Sweep(ctx context.Context) (JobReport, error) {
	rep := JobReport{}
	now := s.nowS()
	rows, err := s.DB.Query(ctx, `SELECT * FROM rooms WHERE deleted_at IS NULL AND (
		(status = 'scheduled' AND (opens_at <= ? OR closes_at <= ?)) OR (status = 'open' AND closes_at <= ?) OR status = 'open')`, now, now, now)
	if err != nil {
		return rep, err
	}
	for _, r := range rows {
		before := r.Str("status")
		r, err = s.applyDue(ctx, r)
		if err != nil {
			return rep, err
		}
		if r.Str("status") != before {
			rep["roomsChanged"]++
		}
	}
	closed, err := s.DB.Query(ctx, "SELECT DISTINCT room_id FROM attempts WHERE status IN ('submitted','auto_submitted') AND mcq_score IS NULL LIMIT 20")
	if err != nil {
		return rep, err
	}
	for _, c := range closed {
		n, err := s.gradePending(ctx, c.Str("room_id"), 25)
		if err != nil {
			return rep, err
		}
		rep["attemptsGraded"] += n
	}
	if s.Mail != nil {
		n, err := s.Mail.ProcessDue(ctx, 20)
		if err != nil {
			return rep, err
		}
		rep["emailsSent"] = n
	}
	return rep, nil
}

// Daily runs at 02:00 UTC: token cleanup, rate-limit counters, old drafts, optional purge.
func (s *Service) Daily(ctx context.Context) (JobReport, error) {
	rep := JobReport{}
	st, err := s.LoadSettings(ctx)
	if err != nil {
		return rep, err
	}
	now := s.now()
	n, err := s.DB.Exec(ctx, "DELETE FROM auth_tokens WHERE expires_at < ?", ts(now.Add(-24*time.Hour)))
	if err != nil {
		return rep, err
	}
	rep["authTokensRemoved"] = int(n)
	if n, err = s.DB.Exec(ctx, "DELETE FROM refresh_tokens WHERE expires_at < ?", ts(now.Add(-24*time.Hour))); err != nil {
		return rep, err
	}
	rep["refreshTokensRemoved"] = int(n)
	if n, err = s.DB.Exec(ctx, "DELETE FROM counters WHERE name LIKE 'rl:%' AND name < ?", "rl:"+now.Add(-2*time.Hour).Format("2006010215")); err != nil {
		return rep, err
	}
	rep["rateCountersRemoved"] = int(n)
	if n, err = s.DB.Exec(ctx, "DELETE FROM app_meta WHERE key LIKE 'writes.%' AND key < ?", "writes."+now.Add(-40*24*time.Hour).Format("2006-01-02")); err != nil {
		return rep, err
	}
	cutoff := ts(now.Add(-time.Duration(st.DraftRetentionDays) * 24 * time.Hour))
	if n, err = s.DB.Exec(ctx, `UPDATE papers SET deleted_at = ?, version = version + 1 WHERE status = 'draft' AND deleted_at IS NULL AND created_at < ?
		AND NOT EXISTS (SELECT 1 FROM exports e WHERE e.paper_id = papers.id) AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.paper_id = papers.id)`,
		ts(now), cutoff); err != nil {
		return rep, err
	}
	rep["draftsCleaned"] = int(n)
	if st.PurgeEnabled {
		purgeBefore := ts(now.Add(-time.Duration(st.PurgeAfterDays) * 24 * time.Hour))
		ids, err := s.DB.Query(ctx, `SELECT id FROM questions q WHERE q.deleted_at IS NOT NULL AND q.deleted_at < ?
			AND NOT EXISTS (SELECT 1 FROM paper_items pi WHERE pi.question_id = q.id)
			AND NOT EXISTS (SELECT 1 FROM test_mcq_questions t WHERE t.promoted_question_id = q.id)
			AND NOT EXISTS (SELECT 1 FROM test_descriptive_questions t WHERE t.promoted_question_id = q.id) LIMIT 200`, purgeBefore)
		if err != nil {
			return rep, err
		}
		var stmts []store.Stmt
		for _, r := range ids {
			id := r.Str("id")
			stmts = append(stmts, store.S("DELETE FROM question_tags WHERE question_id = ?", id),
				store.S("DELETE FROM question_versions WHERE question_id = ?", id), store.S("DELETE FROM questions WHERE id = ?", id))
		}
		if len(stmts) > 0 {
			stmts = append(stmts, s.audit(&Actor{Role: "system"}, "data.purge", "question", "", nil, map[string]int{"count": len(ids)}))
			if err := s.DB.Batch(ctx, stmts...); err != nil {
				return rep, err
			}
		}
		rep["questionsPurged"] = len(ids)
	}
	if rep["draftsCleaned"] > 0 {
		_ = s.DB.Batch(ctx, s.audit(&Actor{Role: "system"}, "papers.auto_cleanup", "paper", "", nil, map[string]int{"count": rep["draftsCleaned"]}))
	}
	return rep, nil
}
