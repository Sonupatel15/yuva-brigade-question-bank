// Command server runs the API natively (local development or any cloud) with SQLite or
// PostgreSQL. It can also serve the built web app so everything runs on one origin.
package main

import (
	"context"
	"database/sql"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"qpp/api/internal/app"
	"qpp/api/internal/config"
	"qpp/api/internal/devvars"
	"qpp/api/internal/store"
)

func main() {
	envFile := flag.String("env-file", ".dev.vars", "file with KEY=value lines (git-ignored)")
	webDir := flag.String("web", "", "optional path to the built web app (apps/web/dist)")
	migrations := flag.String("migrations", "../../db/migrations", "migrations directory (applied automatically for local SQLite)")
	flag.Parse()
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))

	get := devvars.Getter(*envFile)
	cfg, err := config.Load(get)
	if err != nil {
		slog.Error("config", "err", err)
		os.Exit(1)
	}
	if err := cfg.ValidateServing(); err != nil {
		slog.Error("config", "err", err)
		os.Exit(1)
	}
	driver, dsn, postgres := databaseFrom(cfg.DatabaseURL)
	if !postgres {
		_ = os.MkdirAll(filepath.Dir(strings.TrimPrefix(dsn, "file:")), 0o755)
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		slog.Error("open database", "err", err)
		os.Exit(1)
	}
	if !postgres {
		db.SetMaxOpenConns(1)
		_, _ = db.Exec("PRAGMA foreign_keys = ON")
		_, _ = db.Exec("PRAGMA journal_mode = WAL")
	}
	ctx := context.Background()
	if !postgres && *migrations != "" {
		applied, err := store.Migrate(ctx, store.Open(db, false), *migrations)
		if err != nil {
			slog.Error("migrate", "err", err)
			os.Exit(1)
		}
		for _, m := range applied {
			slog.Info("migration applied", "name", m)
		}
	}
	b, err := app.Build(cfg, app.Options{DB: db, Postgres: postgres, Files: app.DiskFiles{Dir: cfg.FilesDir}, StartTLS: true,
		After: func(fn func(context.Context)) {
			go func() {
				c, cancel := context.WithTimeout(context.Background(), 60*time.Second)
				defer cancel()
				fn(c)
			}()
		}})
	if err != nil {
		slog.Error("build", "err", err)
		os.Exit(1)
	}
	if err := b.Startup(ctx); err != nil {
		slog.Error("startup", "err", err)
		os.Exit(1)
	}
	if *webDir != "" {
		b.API.Static = spa(*webDir)
	}
	srv := &http.Server{Addr: cfg.ListenAddr, Handler: b.API.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go cronLoop(ctx, b)
	go func() {
		slog.Info("listening", "addr", cfg.ListenAddr, "env", cfg.AppEnv, "mailMode", cfg.MailMode, "passwordHashing", cfg.PasswordHashingEnabled)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("listen", "err", err)
			os.Exit(1)
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	shutdown, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdown)
}

func databaseFrom(url string) (driver, dsn string, postgres bool) {
	if strings.HasPrefix(url, "postgres://") || strings.HasPrefix(url, "postgresql://") {
		return "pgx", url, true
	}
	return "sqlite", strings.TrimPrefix(url, "sqlite:"), false
}

// cronLoop mirrors the two Worker cron schedules natively: every 30 minutes and daily 02:00 UTC.
func cronLoop(ctx context.Context, b *app.Built) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	lastDaily := ""
	for now := range t.C {
		now = now.UTC()
		if now.Minute()%30 == 0 {
			if rep, err := b.Service.Sweep(ctx); err != nil {
				slog.Error("sweep", "err", err)
			} else {
				slog.Info("sweep", "report", rep)
			}
		}
		if day := now.Format("2006-01-02"); now.Hour() == 2 && lastDaily != day {
			lastDaily = day
			if rep, err := b.Service.Daily(ctx); err != nil {
				slog.Error("daily", "err", err)
			} else {
				slog.Info("daily", "report", rep)
			}
		}
	}
}

// spa serves static files and falls back to index.html for client-side routes.
func spa(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := filepath.Join(dir, filepath.Clean("/"+r.URL.Path))
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			if !strings.Contains(filepath.Base(r.URL.Path), ".") {
				w.Header().Set("Cache-Control", "no-cache")
				http.ServeFile(w, r, filepath.Join(dir, "index.html"))
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		fs.ServeHTTP(w, r)
	})
}
