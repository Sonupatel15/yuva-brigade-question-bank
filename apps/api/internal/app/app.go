// Package app wires configuration, the database and adapters into a Service. It is shared by the
// Worker entry, the native server and qpctl, so every entry point behaves the same way.
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"qpp/api/internal/auth"
	"qpp/api/internal/config"
	"qpp/api/internal/httpapi"
	"qpp/api/internal/mail"
	"qpp/api/internal/platform"
	"qpp/api/internal/service"
	"qpp/api/internal/store"
)

// Options are the platform-specific pieces supplied by each entry point.
type Options struct {
	DB          *sql.DB
	Postgres    bool
	NativeBatch store.BatchFunc
	Files       service.Files
	Dialer      mail.Dialer
	StartTLS    bool
	After       func(func(context.Context))
	Clock       platform.Clock
}

// Built is the assembled application.
type Built struct {
	Service *service.Service
	API     *httpapi.API
	Mailbox *mail.LogTransport
}

// Build assembles the service. In local/test environments without JWT keys, an ephemeral key is
// generated (tokens then do not survive restarts); deployed environments require real keys.
func Build(cfg config.Config, o Options) (*Built, error) {
	if o.Clock == nil {
		o.Clock = platform.SystemClock{}
	}
	db := store.Open(o.DB, o.Postgres)
	db.NativeBatch = o.NativeBatch
	db.Now = func() time.Time { return o.Clock.Now() }

	keyStr := cfg.JWTPrivateKeyCurrent
	if keyStr == "" {
		if cfg.IsDeployed() {
			return nil, errors.New("JWT_PRIVATE_KEY_CURRENT is required")
		}
		slog.Warn("JWT_PRIVATE_KEY_CURRENT not set; using an ephemeral development key (run `qpctl keys generate`)")
		keyStr = auth.GenerateKey(time.Now())
	}
	keys, err := auth.LoadKeys(keyStr, cfg.JWTPrivateKeyPrevious)
	if err != nil {
		return nil, err
	}
	senders, err := mail.ParseSenders(cfg.MailSenders)
	if err != nil {
		return nil, err
	}
	var transport mail.Transport
	var mailbox *mail.LogTransport
	mock := cfg.MailMode != "smtp"
	if mock {
		if cfg.AppEnv == "production" {
			slog.Warn("MAIL_MODE is not smtp in production: emails are NOT delivered")
		}
		mailbox = &mail.LogTransport{}
		transport = mailbox
	} else {
		if len(senders) == 0 {
			return nil, errors.New("MAIL_MODE=smtp requires MAIL_SENDERS")
		}
		if !o.StartTLS && cfg.SMTPPort != 465 {
			return nil, errors.New("this runtime requires SMTP_PORT=465 for implicit TLS")
		}
		dial := o.Dialer
		if dial == nil {
			dial = mail.NativeDialer
		}
		transport = &mail.SMTPTransport{Host: cfg.SMTPHost, Port: cfg.SMTPPort, Dial: dial, StartTLSAvailable: o.StartTLS}
	}
	ms := &mail.Service{DB: db, Clock: o.Clock, Transport: transport, Senders: senders, Origin: cfg.PublicOrigin, Mock: mock}
	svc := &service.Service{DB: db, Cfg: cfg, Clock: o.Clock, Keys: keys, Mail: ms, Files: o.Files, After: o.After,
		Passwords: auth.Passwords{HashingEnabled: cfg.PasswordHashingEnabled, Scheme: cfg.PasswordScheme, PBKDF2Iterations: cfg.PBKDF2Iterations}}
	if cfg.TurnstileSecret != "" {
		svc.VerifyTurnstile = TurnstileVerifier(cfg.TurnstileSecret)
	}
	if svc.Passwords.HashingEnabled == false && cfg.AppEnv == "production" {
		slog.Warn("PASSWORD_HASHING_ENABLED=false: passwords are stored as readable text (spec 9.3). Enable before real students use the system.")
	}
	api := &httpapi.API{S: svc, Mailbox: mailbox}
	return &Built{Service: svc, API: api, Mailbox: mailbox}, nil
}

// Startup syncs mail senders and checks the schema version (refuses to serve if too old).
func (b *Built) Startup(ctx context.Context) error {
	v, err := store.SchemaVersion(ctx, b.Service.DB)
	if err != nil {
		return fmt.Errorf("database not reachable or not migrated: %w", err)
	}
	if v < b.Service.Cfg.MinSchemaVersion {
		return fmt.Errorf("schema version %d is older than required %d; apply migrations first", v, b.Service.Cfg.MinSchemaVersion)
	}
	return b.Service.Mail.SyncSenders(ctx)
}

// TurnstileVerifier verifies tokens with Cloudflare's siteverify endpoint.
func TurnstileVerifier(secret string) func(ctx context.Context, token, ip string) bool {
	client := &http.Client{Timeout: 8 * time.Second}
	return func(ctx context.Context, token, ip string) bool {
		if strings.TrimSpace(token) == "" {
			return false
		}
		form := url.Values{"secret": {secret}, "response": {token}}
		if ip != "" {
			form.Set("remoteip", ip)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://challenges.cloudflare.com/turnstile/v0/siteverify", strings.NewReader(form.Encode()))
		if err != nil {
			return false
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		var out struct {
			Success bool `json:"success"`
		}
		return json.NewDecoder(resp.Body).Decode(&out) == nil && out.Success
	}
}

// DiskFiles stores logos on local disk (native server; S3/R2 adapters implement the same port).
type DiskFiles struct{ Dir string }

func (d DiskFiles) path(key string) (string, error) {
	clean := filepath.Clean("/" + key)
	if strings.Contains(clean, "..") {
		return "", errors.New("invalid key")
	}
	return filepath.Join(d.Dir, clean), nil
}

// Put writes an object.
func (d DiskFiles) Put(_ context.Context, key string, data []byte, contentType string) error {
	p, err := d.path(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(p+".type", []byte(contentType), 0o644); err != nil {
		return err
	}
	return os.WriteFile(p, data, 0o644)
}

// Get reads an object.
func (d DiskFiles) Get(_ context.Context, key string) ([]byte, string, error) {
	p, err := d.path(key)
	if err != nil {
		return nil, "", err
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return nil, "", err
	}
	ct, _ := os.ReadFile(p + ".type")
	return data, string(ct), nil
}
