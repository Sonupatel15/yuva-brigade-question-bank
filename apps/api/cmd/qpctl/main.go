// Command qpctl is the operations CLI: setup, keys, migrations, bootstrap, seed, test data,
// password migration, email test, health checks (doctor), export/import and jobs.
// Secrets are always read from files or the environment, never from command-line arguments.
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"qpp/api/internal/app"
	"qpp/api/internal/auth"
	"qpp/api/internal/config"
	"qpp/api/internal/devvars"
	"qpp/api/internal/platform"
	"qpp/api/internal/service"
	"qpp/api/internal/store"
)

const usage = `qpctl - Question Paper Platform operations

Usage (run from apps/api):
  qpctl setup local                         create .dev.vars and config/seed.local.json with generated secrets
  qpctl keys generate [--write FILE] [--out FILE]
                                            new Ed25519 JWT key; written to a file, never printed
  qpctl migrate --env local                 apply db/migrations to the local SQLite database
  qpctl bootstrap-admin --env ENV           create the first admin from ADMIN_EMAIL/ADMIN_DEFAULT_PASSWORD
  qpctl seed --env local [--file F]         create development users from config/seed.local.json
  qpctl test-data reset --env ENV           reload the sample rows into the test tables
  qpctl passwords migrate --env ENV         hash all plain passwords (PASSWORD_HASHING_ENABLED=true first)
  qpctl mail test --env ENV --to ADDRESS    queue and send a test email
  qpctl doctor --env ENV                    check configuration and write config/setup-status.json
  qpctl jobs sweep|daily --env ENV          run a scheduled job once
  qpctl export --env ENV --out DIR          export every table as JSON Lines with a manifest
  qpctl import --target sqlite:FILE --in DIR load an export into another database

ENV is local, staging or production. Remote environments (staging, production) are reached
through "npx wrangler d1 execute --remote"; their non-secret values and the bootstrap password
are read from apps/api/.<env>.vars (git-ignored), never from the command line.
`

type opts struct {
	env, envFile, file, to, out, in, target, write, database, migrations string
}

func main() {
	if len(os.Args) < 2 {
		fmt.Print(usage)
		os.Exit(2)
	}
	cmd := os.Args[1]
	args := os.Args[2:]
	sub := ""
	if (cmd == "setup" || cmd == "keys" || cmd == "test-data" || cmd == "passwords" || cmd == "mail" || cmd == "jobs") && len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	var o opts
	fs.StringVar(&o.env, "env", "local", "local | staging | production")
	fs.StringVar(&o.envFile, "env-file", "", "KEY=value file (default .dev.vars for local, .<env>.vars otherwise)")
	fs.StringVar(&o.file, "file", "../../config/seed.local.json", "seed file")
	fs.StringVar(&o.to, "to", "", "email address")
	fs.StringVar(&o.out, "out", "", "output file or directory")
	fs.StringVar(&o.in, "in", "", "input directory")
	fs.StringVar(&o.target, "target", "", "target database URL")
	fs.StringVar(&o.write, "write", "", "file to write the key into (KEY=value)")
	fs.StringVar(&o.database, "database", "", "D1 database name (default qp-staging / qp-prod)")
	fs.StringVar(&o.migrations, "migrations", "../../db/migrations", "migrations directory")
	_ = fs.Parse(args)
	if o.envFile == "" {
		o.envFile = ".dev.vars"
		if o.env != "local" {
			o.envFile = "." + o.env + ".vars"
		}
	}
	if err := run(cmd, sub, o); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(cmd, sub string, o opts) error {
	ctx := context.Background()
	switch cmd + " " + sub {
	case "setup local":
		return setupLocal()
	case "keys generate":
		return keysGenerate(o)
	}
	b, db, err := open(ctx, o)
	if err != nil {
		return err
	}
	defer db.Close()
	s := b.Service
	system := &service.Actor{Role: "admin", UserID: ""}
	switch cmd + " " + sub {
	case "migrate ":
		if o.env != "local" {
			return fmt.Errorf("remote databases are migrated with: npx wrangler d1 migrations apply %s --remote --env %s", dbName(o), o.env)
		}
		applied, err := store.Migrate(ctx, s.DB, o.migrations)
		for _, a := range applied {
			fmt.Println("applied", a)
		}
		if err == nil && len(applied) == 0 {
			fmt.Println("database is up to date")
		}
		return err
	case "bootstrap-admin ":
		msg, err := s.BootstrapAdmin(ctx)
		if err == nil {
			fmt.Println(msg)
		}
		return err
	case "seed ":
		data, err := os.ReadFile(o.file)
		if err != nil {
			return fmt.Errorf("read %s (create it with `qpctl setup local`): %w", o.file, err)
		}
		var users []service.SeedUser
		if err := json.Unmarshal(data, &users); err != nil {
			var wrapped struct {
				Users []service.SeedUser `json:"users"`
			}
			if err2 := json.Unmarshal(data, &wrapped); err2 != nil {
				return err
			}
			users = wrapped.Users
		}
		out, err := s.Seed(ctx, users)
		for _, l := range out {
			fmt.Println(l)
		}
		if err == nil {
			admin, _ := s.DB.One(ctx, "SELECT id FROM users WHERE role = 'admin' LIMIT 1")
			if admin != nil {
				system.UserID = admin.Str("id")
			}
			res, err := s.ResetTestData(ctx, system)
			fmt.Println("test tables loaded:", res)
			return err
		}
		return err
	case "test-data reset":
		admin, _ := s.DB.One(ctx, "SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1")
		if admin != nil {
			system.UserID = admin.Str("id")
		}
		res, err := s.ResetTestData(ctx, system)
		fmt.Println("test tables loaded:", res)
		return err
	case "passwords migrate":
		n, err := s.MigratePasswords(ctx)
		fmt.Printf("%d plain passwords hashed with %s\n", n, s.Passwords.Scheme)
		return err
	case "mail test":
		if o.to == "" {
			return errors.New("--to is required")
		}
		if err := s.Mail.SyncSenders(ctx); err != nil {
			return err
		}
		if err := s.DB.Batch(ctx, s.Mail.Enqueue(o.to, "test", map[string]string{})); err != nil {
			return err
		}
		n, err := s.Mail.ProcessDue(ctx, 5)
		if err != nil {
			return err
		}
		if n == 0 {
			r, _ := s.DB.One(ctx, "SELECT last_error FROM mail_outbox WHERE to_email = ? ORDER BY created_at DESC LIMIT 1", strings.ToLower(o.to))
			return fmt.Errorf("email not sent yet: %s (it stays queued and is retried)", r.Str("last_error"))
		}
		fmt.Println("test email sent to", o.to, "(mail mode:", s.Cfg.MailMode+")")
		return nil
	case "doctor ":
		return doctor(ctx, b, o)
	case "jobs sweep":
		rep, err := s.Sweep(ctx)
		fmt.Println(rep)
		return err
	case "jobs daily":
		rep, err := s.Daily(ctx)
		fmt.Println(rep)
		return err
	case "export ":
		return exportAll(ctx, s.DB, o.out)
	case "import ":
		return importAll(ctx, o)
	}
	fmt.Print(usage)
	return fmt.Errorf("unknown command %q", strings.TrimSpace(cmd+" "+sub))
}

func dbName(o opts) string {
	if o.database != "" {
		return o.database
	}
	if o.env == "production" {
		return "qp-prod"
	}
	return "qp-" + o.env
}

func open(ctx context.Context, o opts) (*app.Built, *sql.DB, error) {
	get := devvars.Getter(o.envFile)
	cfg, err := config.Load(func(k string) string {
		if k == "APP_ENV" {
			return o.env
		}
		return get(k)
	})
	if err != nil && !strings.Contains(err.Error(), "JWT_PRIVATE_KEY_CURRENT") {
		return nil, nil, err
	}
	if cfg.JWTPrivateKeyCurrent == "" {
		cfg.JWTPrivateKeyCurrent = auth.GenerateKey(time.Now()) // the CLI never signs user tokens
	}
	var db *sql.DB
	if o.env == "local" || o.env == "test" {
		path := strings.TrimPrefix(strings.TrimPrefix(cfg.DatabaseURL, "sqlite:"), "file:")
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		db, err = sql.Open("sqlite", cfg.DatabaseURL)
		if err == nil {
			db.SetMaxOpenConns(1)
			_, _ = db.Exec("PRAGMA foreign_keys = ON")
		}
	} else {
		registerWrangler()
		db, err = sql.Open("wrangler", dbName(o)+"|"+o.env)
	}
	if err != nil {
		return nil, nil, err
	}
	b, err := app.Build(cfg, app.Options{DB: db, Files: app.DiskFiles{Dir: cfg.FilesDir}, StartTLS: true})
	if err != nil {
		return nil, nil, err
	}
	return b, db, nil
}

// ---------- setup and keys ----------

func keysGenerate(o opts) error {
	key := auth.GenerateKey(time.Now())
	switch {
	case o.write != "":
		name := "JWT_PRIVATE_KEY_CURRENT"
		existing := devvars.Load(o.write)
		if cur := existing[name]; cur != "" {
			if err := devvars.Set(o.write, "JWT_PRIVATE_KEY_PREVIOUS", cur); err != nil {
				return err
			}
			fmt.Println("previous key moved to JWT_PRIVATE_KEY_PREVIOUS (still accepted during rotation)")
		}
		if err := devvars.Set(o.write, name, key); err != nil {
			return err
		}
		fmt.Println("new key written to", o.write, "as", name)
	case o.out != "":
		if err := os.WriteFile(o.out, []byte(key), 0o600); err != nil {
			return err
		}
		fmt.Printf("key written to %s (mode 0600). Upload it, then delete the file:\n  npx wrangler secret put JWT_PRIVATE_KEY_CURRENT --env staging < %s\n", o.out, o.out)
	default:
		return errors.New("use --write .dev.vars (local) or --out FILE (for wrangler secret put); keys are never printed")
	}
	return nil
}

func setupLocal() error {
	const vars = ".dev.vars"
	if _, err := os.Stat(vars); errors.Is(err, os.ErrNotExist) {
		example, err := os.ReadFile(".dev.vars.example")
		if err != nil {
			return fmt.Errorf("run from apps/api (missing .dev.vars.example): %w", err)
		}
		if err := os.WriteFile(vars, example, 0o600); err != nil {
			return err
		}
		fmt.Println("created", vars, "from .dev.vars.example")
	}
	existing := devvars.Load(vars)
	if existing["JWT_PRIVATE_KEY_CURRENT"] == "" {
		if err := devvars.Set(vars, "JWT_PRIVATE_KEY_CURRENT", auth.GenerateKey(time.Now())); err != nil {
			return err
		}
		fmt.Println("generated JWT_PRIVATE_KEY_CURRENT in", vars)
	}
	if existing["ADMIN_DEFAULT_PASSWORD"] == "" {
		if err := devvars.Set(vars, "ADMIN_DEFAULT_PASSWORD", "Adm#"+platform.RandomToken(6)[:8]); err != nil {
			return err
		}
		fmt.Println("generated ADMIN_DEFAULT_PASSWORD in", vars, "(open the file to read it; change it at first login)")
	}
	seedPath := "../../config/seed.local.json"
	if _, err := os.Stat(seedPath); errors.Is(err, os.ErrNotExist) {
		data, err := os.ReadFile("../../config/seed.example.json")
		if err != nil {
			return err
		}
		var users []service.SeedUser
		if err := json.Unmarshal(data, &users); err != nil {
			return err
		}
		for i := range users {
			if users[i].Role != "admin" {
				users[i].Password = "Dev#" + platform.RandomToken(6)[:8]
			}
		}
		out, _ := json.MarshalIndent(users, "", "  ")
		if err := os.WriteFile(seedPath, out, 0o600); err != nil {
			return err
		}
		fmt.Println("created config/seed.local.json with generated passwords (git-ignored)")
	}
	fmt.Println("next: go run ./cmd/qpctl migrate --env local && go run ./cmd/qpctl seed --env local")
	return nil
}

// ---------- doctor ----------

type check struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"` // NOT_STARTED | WAITING_FOR_OWNER | CONFIGURED | VERIFIED
	Detail string `json:"detail"`
}

func doctor(ctx context.Context, b *app.Built, o opts) error {
	s := b.Service
	cfg := s.Cfg
	var checks []check
	add := func(id, title, status, detail string) { checks = append(checks, check{id, title, status, detail}) }
	h, _ := s.Health(ctx)
	if h.Database == "ok" && h.SchemaVersion >= cfg.MinSchemaVersion {
		add("database", "Database reachable and migrated", "VERIFIED", fmt.Sprintf("schema version %d", h.SchemaVersion))
	} else {
		add("database", "Database reachable and migrated", "NOT_STARTED", "run migrations ("+h.Database+")")
	}
	vars := devvars.Load(o.envFile)
	if vars["JWT_PRIVATE_KEY_CURRENT"] != "" || o.env != "local" {
		st := "CONFIGURED"
		detail := "key present in " + o.envFile
		if o.env != "local" {
			st, detail = "WAITING_FOR_OWNER", "set with `npx wrangler secret put JWT_PRIVATE_KEY_CURRENT --env "+o.env+"` (cannot be read back)"
		}
		add("jwt", "JWT signing key", st, detail)
	} else {
		add("jwt", "JWT signing key", "NOT_STARTED", "run `qpctl keys generate --write .dev.vars`")
	}
	if cfg.AdminEmail != "" && cfg.AdminDefaultPassword != "" {
		add("admin_secret", "Bootstrap admin email and password", "CONFIGURED", cfg.AdminEmail)
	} else {
		add("admin_secret", "Bootstrap admin email and password", "WAITING_FOR_OWNER", "set ADMIN_EMAIL and ADMIN_DEFAULT_PASSWORD in "+o.envFile)
	}
	if r, _ := s.DB.One(ctx, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL"); r != nil && r.Int("n") > 0 {
		add("admin", "First admin exists", "VERIFIED", "")
	} else {
		add("admin", "First admin exists", "NOT_STARTED", "run `qpctl bootstrap-admin --env "+o.env+"`")
	}
	switch {
	case cfg.MailMode != "smtp":
		add("mail", "Email senders", "WAITING_FOR_OWNER", "MAIL_MODE=log (mock); add app passwords to MAIL_SENDERS and set MAIL_MODE=smtp")
	case len(s.Mail.Senders) > 0:
		add("mail", "Email senders", "CONFIGURED", fmt.Sprintf("%d sender(s); verify with `qpctl mail test`", len(s.Mail.Senders)))
	default:
		add("mail", "Email senders", "NOT_STARTED", "MAIL_SENDERS is empty")
	}
	if cfg.TurnstileSecret != "" || o.env == "local" {
		st := "CONFIGURED"
		if o.env == "local" {
			st = "VERIFIED"
		}
		add("turnstile", "Turnstile (public forms)", st, map[bool]string{true: "not required locally", false: "secret present"}[o.env == "local"])
	} else {
		add("turnstile", "Turnstile (public forms)", "WAITING_FOR_OWNER", "create a widget and set TURNSTILE_SECRET / TURNSTILE_SITE_KEY")
	}
	if cfg.PasswordHashingEnabled {
		add("hashing", "Password hashing", "CONFIGURED", cfg.PasswordScheme)
	} else {
		add("hashing", "Password hashing", "WAITING_FOR_OWNER", "PASSWORD_HASHING_ENABLED=false (spec 9.3 decision); enable before real students use the system")
	}
	for _, c := range checks {
		fmt.Printf("%-18s %-28s %s\n", c.Status, c.Title, c.Detail)
	}
	path := "../../config/setup-status.json"
	status := map[string]any{}
	if data, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(data, &status)
	}
	status[o.env] = map[string]any{"checkedAt": platform.FormatTime(time.Now()), "checks": checks}
	out, _ := json.MarshalIndent(status, "", "  ")
	if err := os.WriteFile(path, out, 0o644); err == nil {
		fmt.Println("\nstatus written to config/setup-status.json")
	}
	return nil
}

// ---------- export / import (spec 16.1) ----------

var tables = []string{"app_meta", "counters", "users", "refresh_tokens", "auth_tokens", "mail_senders", "mail_outbox", "subjects", "topics",
	"tags", "import_batches", "questions", "question_tags", "question_versions", "test_mcq_questions", "test_descriptive_questions",
	"templates", "blueprints", "papers", "paper_items", "paper_sets", "exports", "rooms", "attempts", "audit_logs"}

func exportAll(ctx context.Context, db *store.DB, dir string) error {
	if dir == "" {
		return errors.New("--out DIR is required")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	manifest := map[string]any{"exportedAt": platform.FormatTime(time.Now()), "tables": map[string]any{}}
	for _, t := range tables {
		rows, err := db.Query(ctx, "SELECT * FROM "+t)
		if err != nil {
			return fmt.Errorf("%s: %w", t, err)
		}
		f, err := os.OpenFile(filepath.Join(dir, t+".jsonl"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		h := sha256.New()
		w := bufio.NewWriter(f)
		for _, r := range rows {
			line, _ := json.Marshal(r)
			_, _ = w.Write(append(line, '\n'))
			h.Write(append(line, '\n'))
		}
		_ = w.Flush()
		_ = f.Close()
		manifest["tables"].(map[string]any)[t] = map[string]any{"rows": len(rows), "sha256": hex.EncodeToString(h.Sum(nil))}
		fmt.Printf("%-28s %d rows\n", t, len(rows))
	}
	out, _ := json.MarshalIndent(manifest, "", "  ")
	return os.WriteFile(filepath.Join(dir, "manifest.json"), out, 0o600)
}

func importAll(ctx context.Context, o opts) error {
	if o.in == "" || o.target == "" {
		return errors.New("--in DIR and --target URL are required")
	}
	if !strings.HasPrefix(o.target, "sqlite:") {
		return errors.New("this build imports into sqlite:FILE; for PostgreSQL add the pgx driver (see db/migrations-postgres/README.md)")
	}
	raw, err := sql.Open("sqlite", strings.TrimPrefix(o.target, "sqlite:"))
	if err != nil {
		return err
	}
	defer raw.Close()
	raw.SetMaxOpenConns(1)
	db := store.Open(raw, false)
	if _, err := store.Migrate(ctx, db, o.migrations); err != nil {
		return err
	}
	_, _ = raw.Exec("PRAGMA foreign_keys = OFF")
	for _, t := range tables {
		f, err := os.Open(filepath.Join(o.in, t+".jsonl"))
		if err != nil {
			return err
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 4<<20), 4<<20)
		n := 0
		for sc.Scan() {
			var row map[string]any
			if err := json.Unmarshal(sc.Bytes(), &row); err != nil {
				f.Close()
				return err
			}
			cols := make([]string, 0, len(row))
			for c := range row {
				cols = append(cols, c)
			}
			sort.Strings(cols)
			args := make([]any, len(cols))
			for i, c := range cols {
				args[i] = row[c]
			}
			if _, err := raw.ExecContext(ctx, "INSERT OR REPLACE INTO "+t+"("+strings.Join(cols, ",")+") VALUES ("+store.Placeholders(len(cols))+")", args...); err != nil {
				f.Close()
				return fmt.Errorf("%s: %w", t, err)
			}
			n++
		}
		f.Close()
		fmt.Printf("%-28s %d rows\n", t, n)
	}
	_, _ = raw.Exec("PRAGMA foreign_keys = ON")
	return nil
}
