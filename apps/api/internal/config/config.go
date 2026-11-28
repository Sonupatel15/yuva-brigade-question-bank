// Package config loads settings from environment variables (or Worker vars and secrets).
package config

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// DefaultPasswordHashingEnabled is false by review decision of 26 Nov 2026 (spec 9.3).
// Override per environment without a code change: PASSWORD_HASHING_ENABLED=true.
const DefaultPasswordHashingEnabled = false

// DefaultPasswordScheme is used only when hashing is enabled.
const DefaultPasswordScheme = "argon2id"

// AppVersion is overwritten at build time with -ldflags "-X qpp/api/internal/config.AppVersion=1.2.0".
var AppVersion = "1.2.0-dev"

// Commit is overwritten at build time.
var Commit = "unknown"

// MinSchemaVersion is the oldest schema this build can serve (spec 15.1).
const MinSchemaVersion = 8

// Config is the full runtime configuration.
type Config struct {
	AppEnv                  string // local | staging | production | test
	PublicOrigin            string
	ListenAddr              string
	DatabaseURL             string // native server only, e.g. file:./.data/local.db
	FilesDir                string // native server logo storage
	PasswordHashingEnabled  bool
	PasswordScheme          string // argon2id | pbkdf2_sha256
	PBKDF2Iterations        int
	AdminEmail              string
	AdminDefaultPassword    string
	SelfRegistrationEnabled bool
	JWTPrivateKeyCurrent    string // "<kid>:<base64url seed>"
	JWTPrivateKeyPrevious   string
	MailSenders             string // JSON list [{"email":"...","appPassword":"...","displayName":"..."}]
	MailMode                string // smtp | log (log = mock transport, nothing leaves the machine)
	SMTPHost                string
	SMTPPort                int
	TurnstileSecret         string
	TurnstileSiteKey        string
	CookieSecure            bool
	MinSchemaVersion        int
}

// Load reads configuration through a getter (os.Getenv natively, Worker env in Wasm).
func Load(get func(string) string) (Config, error) {
	c := Config{
		AppEnv:                  def(get("APP_ENV"), "local"),
		PublicOrigin:            strings.TrimRight(def(get("PUBLIC_ORIGIN"), "http://localhost:5173"), "/"),
		ListenAddr:              def(get("LISTEN_ADDR"), ":8787"),
		DatabaseURL:             def(get("DATABASE_URL"), "file:.data/local.db"),
		FilesDir:                def(get("FILES_DIR"), ".data/files"),
		PasswordHashingEnabled:  boolOr(get("PASSWORD_HASHING_ENABLED"), DefaultPasswordHashingEnabled),
		PasswordScheme:          def(get("PASSWORD_SCHEME"), DefaultPasswordScheme),
		PBKDF2Iterations:        intOr(get("PBKDF2_ITERATIONS"), 100000),
		AdminEmail:              strings.ToLower(strings.TrimSpace(get("ADMIN_EMAIL"))),
		AdminDefaultPassword:    get("ADMIN_DEFAULT_PASSWORD"),
		SelfRegistrationEnabled: boolOr(get("SELF_REGISTRATION_ENABLED"), true),
		JWTPrivateKeyCurrent:    get("JWT_PRIVATE_KEY_CURRENT"),
		JWTPrivateKeyPrevious:   get("JWT_PRIVATE_KEY_PREVIOUS"),
		MailSenders:             get("MAIL_SENDERS"),
		MailMode:                def(get("MAIL_MODE"), "log"),
		SMTPHost:                def(get("SMTP_HOST"), "smtp.gmail.com"),
		SMTPPort:                intOr(get("SMTP_PORT"), 587),
		TurnstileSecret:         get("TURNSTILE_SECRET"),
		TurnstileSiteKey:        get("TURNSTILE_SITE_KEY"),
		MinSchemaVersion:        intOr(get("MIN_SCHEMA_VERSION"), MinSchemaVersion),
	}
	c.CookieSecure = boolOr(get("COOKIE_SECURE"), strings.HasPrefix(c.PublicOrigin, "https://"))
	switch c.AppEnv {
	case "local", "test", "staging", "production":
	default:
		return c, fmt.Errorf("APP_ENV must be local, test, staging, or production")
	}
	if c.PasswordScheme != "argon2id" && c.PasswordScheme != "pbkdf2_sha256" {
		return c, fmt.Errorf("PASSWORD_SCHEME must be argon2id or pbkdf2_sha256, got %q", c.PasswordScheme)
	}
	if c.IsDeployed() && c.JWTPrivateKeyCurrent == "" {
		return c, fmt.Errorf("JWT_PRIVATE_KEY_CURRENT is required in %s", c.AppEnv)
	}
	return c, nil
}

// IsDeployed is true for staging and production.
func (c Config) IsDeployed() bool { return c.AppEnv == "staging" || c.AppEnv == "production" }

// ValidateServing checks production requirements without preventing maintenance commands.
func (c Config) ValidateServing() error {
	if c.AppEnv != "production" {
		return nil
	}
	origin, err := url.Parse(c.PublicOrigin)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil ||
		origin.Path != "" || origin.RawQuery != "" || origin.ForceQuery || strings.Contains(c.PublicOrigin, "#") {
		return fmt.Errorf("PUBLIC_ORIGIN must be an HTTPS origin in production")
	}
	if !c.CookieSecure {
		return fmt.Errorf("COOKIE_SECURE must not be disabled in production")
	}
	if !c.PasswordHashingEnabled {
		return fmt.Errorf("PASSWORD_HASHING_ENABLED must be true in production")
	}
	if c.MailMode != "smtp" {
		return fmt.Errorf("MAIL_MODE must be smtp in production")
	}
	if (c.TurnstileSiteKey == "") != (c.TurnstileSecret == "") || strings.HasPrefix(c.TurnstileSiteKey, "<") {
		return fmt.Errorf("configure both Turnstile keys or leave both unset")
	}
	return nil
}

func def(v, d string) string {
	if strings.TrimSpace(v) == "" {
		return d
	}
	return strings.TrimSpace(v)
}

func boolOr(v string, d bool) bool {
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return d
	}
	return b
}

func intOr(v string, d int) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return d
	}
	return n
}
