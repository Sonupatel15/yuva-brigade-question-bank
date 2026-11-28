// Package mail implements the email outbox, sender rotation and SMTP transport (spec 9.8).
package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// SenderCredential comes from the MAIL_SENDERS secret only; it is never stored in the database.
type SenderCredential struct {
	Email       string `json:"email"`
	AppPassword string `json:"appPassword"`
	DisplayName string `json:"displayName"`
}

// ParseSenders parses the MAIL_SENDERS JSON list.
func ParseSenders(raw string) ([]SenderCredential, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var list []SenderCredential
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return nil, fmt.Errorf("MAIL_SENDERS must be a JSON list: %w", err)
	}
	for i := range list {
		list[i].Email = strings.ToLower(strings.TrimSpace(list[i].Email))
		if list[i].DisplayName == "" {
			list[i].DisplayName = "Question Paper Platform"
		}
	}
	return list, nil
}

// Message is a rendered email.
type Message struct {
	From     string    `json:"from"`
	FromName string    `json:"fromName"`
	To       string    `json:"to"`
	Subject  string    `json:"subject"`
	Body     string    `json:"body"`
	SentAt   time.Time `json:"sentAt"`
}

// Transport sends one message with one sender's credentials.
type Transport interface {
	Send(ctx context.Context, cred SenderCredential, msg Message) error
}

// ErrAuth marks an authentication failure (the sender is disabled, spec 9.8).
var ErrAuth = errors.New("smtp authentication failed")

// LogTransport is the mock transport for local development and tests: nothing leaves the
// machine. Messages are kept in memory (dev mailbox) and logged.
type LogTransport struct {
	mu   sync.Mutex
	Sent []Message
}

func (t *LogTransport) Send(_ context.Context, _ SenderCredential, msg Message) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.Sent = append(t.Sent, msg)
	if len(t.Sent) > 200 {
		t.Sent = t.Sent[len(t.Sent)-200:]
	}
	slog.Info("mock email (MAIL_MODE=log)", "to", msg.To, "subject", msg.Subject)
	return nil
}

// Recent returns the last n messages, newest first.
func (t *LogTransport) Recent(n int) []Message {
	t.mu.Lock()
	defer t.mu.Unlock()
	var out []Message
	for i := len(t.Sent) - 1; i >= 0 && len(out) < n; i-- {
		out = append(out, t.Sent[i])
	}
	return out
}

// Service manages the outbox and rotation.
type Service struct {
	DB        *store.DB
	Clock     platform.Clock
	Transport Transport
	Senders   []SenderCredential
	Origin    string
	Mock      bool
}

// MaxAttempts per email (spec 9.8).
const MaxAttempts = 5

var backoff = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, time.Hour}

// SyncSenders upserts the configured senders into mail_senders (no credentials).
func (s *Service) SyncSenders(ctx context.Context) error {
	senders := s.Senders
	if s.Mock && len(senders) == 0 {
		senders = []SenderCredential{{Email: "mock-sender@localhost", DisplayName: "Question Paper Platform (mock)"}}
	}
	now := platform.FormatTime(s.Clock.Now())
	var stmts []store.Stmt
	for _, c := range senders {
		stmts = append(stmts, store.S(`INSERT INTO mail_senders(id, email, display_name, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET display_name = excluded.display_name`,
			platform.NewID(), c.Email, c.DisplayName, now, now))
	}
	return s.DB.Batch(ctx, stmts...)
}

// Enqueue returns the statement that queues an email; callers add it to their batch.
func (s *Service) Enqueue(to, template string, payload map[string]string) store.Stmt {
	return s.enqueue(platform.NewID(), to, template, payload)
}

func (s *Service) enqueue(id, to, template string, payload map[string]string) store.Stmt {
	now := platform.FormatTime(s.Clock.Now())
	return store.S(`INSERT INTO mail_outbox(id, to_email, template, payload_json, status, attempts, next_attempt_at, created_at)
		VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)`, id, strings.ToLower(to), template, store.MustJSON(payload), now, now)
}

// SendTest queues and attempts only the test message, leaving normal outbox processing alone.
func (s *Service) SendTest(ctx context.Context, to string) error {
	id := platform.NewID()
	if err := s.DB.Batch(ctx, s.enqueue(id, to, "test", map[string]string{})); err != nil {
		return err
	}
	row, err := s.DB.One(ctx, `SELECT id, to_email, template, payload_json, attempts FROM mail_outbox WHERE id = ? AND status = 'queued'`, id)
	if err != nil {
		return err
	}
	if row != nil {
		sent, err := s.sendOne(ctx, row)
		if err != nil || sent {
			return err
		}
	}
	result, err := s.DB.One(ctx, `SELECT status, last_error FROM mail_outbox WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if result == nil {
		return errors.New("test email is missing from the outbox")
	}
	switch status := result.Str("status"); status {
	case "sent":
		return nil
	case "queued":
		if reason := result.Str("last_error"); reason != "" {
			return fmt.Errorf("test email queued for retry: %s", reason)
		}
		return errors.New("test email queued; check Mail senders and the next retry")
	default:
		return fmt.Errorf("test email status %s: %s", status, result.Str("last_error"))
	}
}

func (s *Service) credential(email string) (SenderCredential, bool) {
	for _, c := range s.Senders {
		if c.Email == email {
			return c, true
		}
	}
	if s.Mock {
		return SenderCredential{Email: email, DisplayName: "Question Paper Platform (mock)"}, true
	}
	return SenderCredential{}, false
}

// pickSender selects the least recently used enabled sender under its daily limit and not in
// cooldown, and increments its counter in ONE statement (no double picks, spec 9.8).
func (s *Service) pickSender(ctx context.Context) (store.Row, error) {
	now := s.Clock.Now()
	ts, day := platform.FormatTime(now), now.Format("2006-01-02")
	return s.DB.One(ctx, `UPDATE mail_senders
		SET sent_count = CASE WHEN sent_day = ? THEN sent_count + 1 ELSE 1 END,
		    sent_day = ?, last_used_at = ?, updated_at = ?
		WHERE id = (SELECT id FROM mail_senders
		            WHERE enabled = 1 AND (cooldown_until IS NULL OR cooldown_until <= ?)
		              AND (sent_day IS NULL OR sent_day <> ? OR sent_count < daily_limit)
		            ORDER BY COALESCE(last_used_at, '') ASC, email ASC LIMIT 1)
		RETURNING id, email, display_name`, day, day, ts, ts, ts, day)
}

// ProcessDue sends up to limit due emails. It is called after responses (waitUntil) and by cron.
func (s *Service) ProcessDue(ctx context.Context, limit int) (sent int, err error) {
	now := s.Clock.Now()
	rows, err := s.DB.Query(ctx, `SELECT id, to_email, template, payload_json, attempts FROM mail_outbox
		WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`, platform.FormatTime(now), limit)
	if err != nil {
		return 0, err
	}
	for _, r := range rows {
		ok, err := s.sendOne(ctx, r)
		if err != nil {
			return sent, err
		}
		if ok {
			sent++
		}
	}
	return sent, nil
}

func (s *Service) sendOne(ctx context.Context, r store.Row) (bool, error) {
	var payload map[string]string
	_ = r.JSON("payload_json", &payload)
	subject, body := Render(r.Str("template"), payload, s.Origin)
	sender, err := s.pickSender(ctx)
	if err != nil {
		return false, err
	}
	now := s.Clock.Now()
	ts := platform.FormatTime(now)
	if sender == nil {
		// No sender available (all limited or cooling down): retry later without counting an attempt.
		_, err := s.DB.Exec(ctx, "UPDATE mail_outbox SET next_attempt_at = ?, last_error = ? WHERE id = ?",
			platform.FormatTime(now.Add(15*time.Minute)), "no sender available", r.Str("id"))
		return false, err
	}
	cred, ok := s.credential(sender.Str("email"))
	if !ok {
		_, err := s.DB.Exec(ctx, "UPDATE mail_senders SET enabled = 0, last_error = ?, updated_at = ? WHERE id = ?",
			"no credential in MAIL_SENDERS", ts, sender.Str("id"))
		return false, err
	}
	msg := Message{From: cred.Email, FromName: sender.Str("display_name"), To: r.Str("to_email"), Subject: subject, Body: body, SentAt: now}
	sendErr := s.Transport.Send(ctx, cred, msg)
	if sendErr == nil {
		return true, s.DB.Batch(ctx,
			store.S("UPDATE mail_outbox SET status = 'sent', sent_at = ?, sender_id = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?",
				ts, sender.Str("id"), r.Str("id")),
			store.S("UPDATE mail_senders SET consecutive_failures = 0, last_error = NULL WHERE id = ?", sender.Str("id")))
	}
	attempts := r.Int("attempts") + 1
	errText := truncate(sendErr.Error(), 300)
	var stmts []store.Stmt
	if errors.Is(sendErr, ErrAuth) {
		stmts = append(stmts,
			store.S("UPDATE mail_senders SET enabled = 0, last_error = ?, updated_at = ? WHERE id = ?", errText, ts, sender.Str("id")),
			auditStmt(ts, "mail.sender_disabled", "mail_sender", sender.Str("id"), map[string]string{"email": cred.Email, "error": errText}))
	} else {
		stmts = append(stmts,
			store.S(`UPDATE mail_senders SET cooldown_until = ?, consecutive_failures = consecutive_failures + 1,
				last_error = ?, updated_at = ? WHERE id = ?`, platform.FormatTime(now.Add(15*time.Minute)), errText, ts, sender.Str("id")),
			auditStmt(ts, "mail.sender_cooldown", "mail_sender", sender.Str("id"), map[string]string{"email": cred.Email}))
	}
	if attempts >= MaxAttempts {
		stmts = append(stmts,
			store.S("UPDATE mail_outbox SET status = 'failed', attempts = ?, last_error = ?, sender_id = ? WHERE id = ?",
				attempts, errText, sender.Str("id"), r.Str("id")),
			auditStmt(ts, "mail.failed", "mail_outbox", r.Str("id"), map[string]string{"to": r.Str("to_email")}))
	} else {
		next := now.Add(backoff[min(attempts-1, len(backoff)-1)])
		stmts = append(stmts, store.S("UPDATE mail_outbox SET attempts = ?, next_attempt_at = ?, last_error = ?, sender_id = ? WHERE id = ?",
			attempts, platform.FormatTime(next), errText, sender.Str("id"), r.Str("id")))
	}
	return false, s.DB.Batch(ctx, stmts...)
}

func auditStmt(ts, action, entityType, entityID string, after any) store.Stmt {
	return store.S(`INSERT INTO audit_logs(id, occurred_at, actor_role, action, entity_type, entity_id, after_json)
		VALUES (?, ?, 'system', ?, ?, ?, ?)`, platform.NewID(), ts, action, entityType, entityID, store.MustJSON(after))
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
