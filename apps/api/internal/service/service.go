// Package service holds all business rules. It depends only on ports (store, mail, files,
// clock), never on Cloudflare, so it runs unchanged on Workers and natively (spec 7.3).
package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/auth"
	"qpp/api/internal/config"
	"qpp/api/internal/domain"
	"qpp/api/internal/generator"
	"qpp/api/internal/mail"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// Files is the object storage port (R2 on Workers, local disk or S3 elsewhere). Logos only.
type Files interface {
	Put(ctx context.Context, key string, data []byte, contentType string) error
	Get(ctx context.Context, key string) ([]byte, string, error)
}

// Service is the application core.
type Service struct {
	DB        *store.DB
	Cfg       config.Config
	Clock     platform.Clock
	Passwords auth.Passwords
	Keys      auth.Keys
	Mail      *mail.Service
	Files     Files
	// After runs work after the response is sent (waitUntil on Workers, a goroutine natively).
	After func(func(context.Context))
	// VerifyTurnstile checks a Turnstile token; nil means Turnstile is not configured (local).
	VerifyTurnstile func(ctx context.Context, token, ip string) bool
}

// Actor is the caller of a service method.
type Actor struct {
	UserID    string
	Role      domain.Role
	Email     string
	Name      string
	IP        string
	RequestID string
	UserAgent string
	// Guest attempt tokens
	GuestAttemptID string
	GuestRoomID    string
	MustChange     bool
}

// Can checks a permission.
func (a *Actor) Can(p domain.Permission) bool { return a != nil && domain.Can(a.Role, p) }

// IsUser reports whether the actor is a logged-in account (not a guest or anonymous).
func (a *Actor) IsUser() bool { return a != nil && a.UserID != "" }

const (
	issuer   = "qp-api"
	audience = "qp-web"
	// AccessTTL is 6 hours by review decision (spec 9.1).
	AccessTTL      = 6 * time.Hour
	RefreshTTL     = 7 * 24 * time.Hour
	RefreshTTLLong = 30 * 24 * time.Hour
	untaggedLabel  = "Untagged (Others)"
)

func (s *Service) now() time.Time { return s.Clock.Now() }
func (s *Service) nowS() string   { return platform.FormatTime(s.Clock.Now()) }
func ts(t time.Time) string       { return platform.FormatTime(t) }
func tsp(t *time.Time) *string {
	if t == nil {
		return nil
	}
	v := ts(*t)
	return &v
}

func parseTP(p *string) *time.Time {
	if p == nil || *p == "" {
		return nil
	}
	t, err := platform.ParseTime(*p)
	if err != nil {
		return nil
	}
	return &t
}

// audit returns an audit statement to add to the same batch as the change (spec 12.3).
func (s *Service) audit(a *Actor, action, entityType, entityID string, before, after any) store.Stmt {
	var actorID, role, ip, rid *string
	if a != nil {
		if a.UserID != "" {
			actorID = &a.UserID
		} else if a.GuestAttemptID != "" {
			g := "guest:" + a.GuestAttemptID
			actorID = &g
		}
		r := string(a.Role)
		if r != "" {
			role = &r
		}
		if a.IP != "" {
			ip = &a.IP
		}
		if a.RequestID != "" {
			rid = &a.RequestID
		}
	}
	return store.S(`INSERT INTO audit_logs(id, occurred_at, actor_id, actor_role, action, entity_type, entity_id, before_json, after_json, ip_address, request_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		platform.NewID(), s.nowS(), actorID, role, action, nullIfEmpty(entityType), nullIfEmpty(entityID),
		jsonOrNil(before), jsonOrNil(after), ip, rid)
}

func jsonOrNil(v any) any {
	if v == nil {
		return nil
	}
	return store.MustJSON(v)
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func strPtr(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

// ---------- Settings ----------

// Settings are admin-editable values stored in app_meta (spec 7.5, 14.2).
type Settings struct {
	DifficultyTable         generator.Table `json:"difficultyTable"`
	SelfRegistrationEnabled bool            `json:"selfRegistrationEnabled"`
	DraftRetentionDays      int             `json:"draftRetentionDays"`
	PurgeEnabled            bool            `json:"purgeEnabled"`
	PurgeAfterDays          int             `json:"purgeAfterDays"`
	ReadOnly                bool            `json:"readOnly"`
}

// LoadSettings reads settings with safe defaults.
func (s *Service) LoadSettings(ctx context.Context) (Settings, error) {
	st := Settings{DifficultyTable: generator.DefaultTable, SelfRegistrationEnabled: s.Cfg.SelfRegistrationEnabled,
		DraftRetentionDays: 14, PurgeAfterDays: 180}
	rows, err := s.DB.Query(ctx, "SELECT key, value FROM app_meta WHERE key LIKE 'settings.%' OR key = 'read_only'")
	if err != nil {
		return st, err
	}
	for _, r := range rows {
		v := r.Str("value")
		switch r.Str("key") {
		case "settings.difficulty_table":
			var raw map[string][generator.Levels]int
			if json.Unmarshal([]byte(v), &raw) == nil && len(raw) == 5 {
				t := generator.Table{}
				for k, row := range raw {
					n, _ := strconv.Atoi(k)
					t[n] = row
				}
				st.DifficultyTable = t
			}
		case "settings.self_registration_enabled":
			st.SelfRegistrationEnabled = v == "true"
		case "settings.draft_retention_days":
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				st.DraftRetentionDays = n
			}
		case "settings.purge_enabled":
			st.PurgeEnabled = v == "true"
		case "settings.purge_after_days":
			if n, err := strconv.Atoi(v); err == nil && n >= 30 {
				st.PurgeAfterDays = n
			}
		case "read_only":
			st.ReadOnly = v == "true"
		}
	}
	return st, nil
}

// ---------- Rate limits (D1 counters; KV is not used on the free plan) ----------

// hit increments a per-hour counter and reports whether the limit is still respected.
func (s *Service) hit(ctx context.Context, scope, id string, limit int) (bool, error) {
	bucket := s.now().Format("2006010215")
	name := "rl:" + bucket + ":" + scope + ":" + strings.ToLower(id)
	r, err := s.DB.One(ctx, `INSERT INTO counters(name, value) VALUES (?, 1)
		ON CONFLICT(name) DO UPDATE SET value = counters.value + 1 RETURNING value`, name)
	if err != nil {
		return false, err
	}
	return r.Int("value") <= limit, nil
}

// nextPublicID assigns QP-YYYY-NNNNNN from the counters table (LIB-01).
func (s *Service) nextPublicID(ctx context.Context) (string, error) {
	r, err := s.DB.One(ctx, "UPDATE counters SET value = value + 1 WHERE name = 'paper_public_id' RETURNING value")
	if err != nil {
		return "", err
	}
	if r == nil {
		return "", errors.New("counter paper_public_id missing")
	}
	return fmt.Sprintf("QP-%d-%06d", s.now().Year(), r.Int("value")), nil
}

// afterResponse schedules background work (emails) without delaying the response.
func (s *Service) afterResponse(fn func(context.Context)) {
	if s.After != nil {
		s.After(fn)
		return
	}
	fn(context.Background())
}

// kickMail sends queued emails after the response; failures stay queued for the cron retry.
func (s *Service) kickMail() {
	if s.Mail == nil {
		return
	}
	s.afterResponse(func(ctx context.Context) {
		if _, err := s.Mail.ProcessDue(ctx, 5); err != nil {
			slog.Error("process mail outbox", "err", err)
		}
	})
}

// Page is a cursor-paginated list.
type Page[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
	Total      *int   `json:"total,omitempty"`
}

func clampLimit(n int) int {
	if n <= 0 || n > 200 {
		return 50
	}
	return n
}
