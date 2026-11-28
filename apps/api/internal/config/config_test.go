package config

import (
	"strings"
	"testing"
)

func TestProductionServingConfig(t *testing.T) {
	tests := []struct {
		name  string
		key   string
		value string
	}{
		{name: "valid"},
		{name: "insecure origin", key: "PUBLIC_ORIGIN", value: "http://exam.example.test"},
		{name: "origin has path", key: "PUBLIC_ORIGIN", value: "https://exam.example.test/api"},
		{name: "insecure session cookies", key: "COOKIE_SECURE", value: "false"},
		{name: "plaintext passwords", key: "PASSWORD_HASHING_ENABLED", value: "false"},
		{name: "no email delivery", key: "MAIL_MODE", value: "log"},
		{name: "incomplete Turnstile setup", key: "TURNSTILE_SITE_KEY", value: "test-site-key"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			values := map[string]string{
				"APP_ENV": "production", "PUBLIC_ORIGIN": "https://exam.example.test",
				"PASSWORD_HASHING_ENABLED": "true", "MAIL_MODE": "smtp",
				"JWT_PRIVATE_KEY_CURRENT": "test-key-not-used",
			}
			values[tt.key] = tt.value
			cfg, err := Load(func(key string) string { return values[key] })
			if err != nil {
				t.Fatal(err)
			}
			err = cfg.ValidateServing()
			if tt.key == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(strings.Split(tt.key, "_")[0])) {
				t.Fatalf("expected serving config to reject %s, got %v", tt.key, err)
			}
		})
	}
}

func TestLoadRejectsUnknownEnvironment(t *testing.T) {
	if _, err := Load(func(key string) string {
		if key == "APP_ENV" {
			return "prod"
		}
		return ""
	}); err == nil {
		t.Fatal("an unknown environment must not bypass deployed configuration")
	}
}
