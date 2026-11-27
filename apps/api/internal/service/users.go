package service

import (
	"context"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/auth"
	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// UserFilter filters the user list.
type UserFilter struct {
	Q       string
	Role    string
	Status  string
	Deleted bool
	Cursor  string
	Limit   int
}

// ListUsers lists users. Managers see setters and students only.
func (s *Service) ListUsers(ctx context.Context, a *Actor, f UserFilter) (Page[UserView], error) {
	where := []string{"deleted_at IS NULL"}
	if f.Deleted {
		if !a.Can(domain.PermUsersDelete) {
			return Page[UserView]{}, domain.ErrForbidden("Only admins can see deleted users")
		}
		where = []string{"deleted_at IS NOT NULL"}
	}
	var args []any
	if a.Role == domain.RoleManager {
		where = append(where, "role IN ('setter','student')")
	}
	if f.Role != "" {
		where, args = append(where, "role = ?"), append(args, f.Role)
	}
	if f.Status != "" {
		where, args = append(where, "status = ?"), append(args, f.Status)
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		where = append(where, "(email LIKE ? OR full_name LIKE ? OR roll_number LIKE ?)")
		like := "%" + q + "%"
		args = append(args, like, like, like)
	}
	limit := clampLimit(f.Limit)
	offset, _ := strconv.Atoi(f.Cursor)
	rows, err := s.DB.Query(ctx, "SELECT * FROM users WHERE "+strings.Join(where, " AND ")+
		" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", append(args, limit+1, offset)...)
	if err != nil {
		return Page[UserView]{}, err
	}
	p := Page[UserView]{Items: []UserView{}}
	for i, r := range rows {
		if i == limit {
			p.NextCursor = strconv.Itoa(offset + limit)
			break
		}
		p.Items = append(p.Items, userView(r, false))
	}
	return p, nil
}

// CreateUserInput creates a user. With SendInvite (default) the user sets a password via email;
// with TempPassword the account is pending until the password is changed at first login.
type CreateUserInput struct {
	Email        string `json:"email"`
	FullName     string `json:"fullName"`
	Role         string `json:"role"`
	RollNumber   string `json:"rollNumber"`
	TempPassword string `json:"tempPassword"`
}

// CreateUser implements user creation by admins and managers (spec 2.1, 9.7).
func (s *Service) CreateUser(ctx context.Context, a *Actor, in CreateUserInput) (UserView, error) {
	stmts, view, err := s.createUserStmts(ctx, a, in)
	if err != nil {
		return UserView{}, err
	}
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		if store.IsUniqueViolation(err) {
			return UserView{}, domain.ErrDuplicate("A user with this email already exists")
		}
		return UserView{}, err
	}
	s.kickMail()
	return view, nil
}

func (s *Service) createUserStmts(ctx context.Context, a *Actor, in CreateUserInput) ([]store.Stmt, UserView, error) {
	email := normEmail(in.Email)
	var fe []domain.FieldError
	if !validEmail(email) {
		fe = append(fe, domain.FieldError{Field: "email", Message: "Enter a valid email address"})
	}
	if strings.TrimSpace(in.FullName) == "" {
		fe = append(fe, domain.FieldError{Field: "fullName", Message: "Name is required"})
	}
	if !domain.ValidRole(in.Role) {
		fe = append(fe, domain.FieldError{Field: "role", Message: "Choose a role"})
	}
	if in.TempPassword != "" {
		if msg := auth.CheckPolicy(in.TempPassword); msg != "" {
			fe = append(fe, domain.FieldError{Field: "tempPassword", Message: msg})
		}
	}
	if len(fe) > 0 {
		return nil, UserView{}, domain.ErrValidation(fe)
	}
	if !domain.CanManageUserRole(a.Role, domain.Role(in.Role)) {
		return nil, UserView{}, domain.ErrForbidden("You cannot create users with this role")
	}
	if existing, err := s.userByEmail(ctx, email); err != nil {
		return nil, UserView{}, err
	} else if existing != nil {
		return nil, UserView{}, domain.ErrDuplicate("A user with this email already exists")
	}
	now := s.nowS()
	id := platform.NewID()
	password := in.TempPassword
	mustChange := 1
	if password == "" {
		password = platform.RandomToken(24) // unusable until the invitation is accepted
		mustChange = 0
	}
	h, scheme := s.Passwords.Hash(password)
	stmts := []store.Stmt{store.S(`INSERT INTO users(id, email, full_name, password_hash, password_scheme, role, status, roll_number,
		must_change_password, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
		id, email, strings.TrimSpace(in.FullName), h, scheme, in.Role, strPtr(in.RollNumber), mustChange, now, a.UserID, now, a.UserID)}
	if in.TempPassword == "" {
		token := platform.RandomToken(32)
		stmts = append(stmts, s.tokenStmt(id, "invite", token, 72*time.Hour),
			s.Mail.Enqueue(email, "invite", map[string]string{"name": strings.TrimSpace(in.FullName), "token": token, "role": in.Role}))
	}
	stmts = append(stmts, s.audit(a, "users.create", "user", id, nil, map[string]string{"email": email, "role": in.Role}))
	return stmts, UserView{ID: id, Email: email, FullName: strings.TrimSpace(in.FullName), Role: in.Role, Status: "pending",
		RollNumber: strPtr(in.RollNumber), MustChangePassword: mustChange == 1, CreatedAt: now}, nil
}

// ImportUsersResult reports per-row results of a CSV import.
type ImportUsersResult struct {
	Created int              `json:"created"`
	Errors  []map[string]any `json:"errors"`
}

// ImportUsers bulk-creates users with invitations (CSV parsed in the browser).
func (s *Service) ImportUsers(ctx context.Context, a *Actor, rows []CreateUserInput) (ImportUsersResult, error) {
	res := ImportUsersResult{Errors: []map[string]any{}}
	if len(rows) > 500 {
		return res, domain.ErrInvalid("rows", "At most 500 users per file")
	}
	for i, r := range rows {
		r.TempPassword = ""
		if _, err := s.CreateUser(ctx, a, r); err != nil {
			msg := err.Error()
			if de, ok := domain.AsError(err); ok {
				msg = de.Message
				if fe, ok := de.Details.([]domain.FieldError); ok && len(fe) > 0 {
					msg = fe[0].Field + ": " + fe[0].Message
				}
			}
			res.Errors = append(res.Errors, map[string]any{"row": i + 2, "email": r.Email, "message": msg})
			continue
		}
		res.Created++
	}
	return res, nil
}

// UpdateUserInput changes a user (nil fields are unchanged).
type UpdateUserInput struct {
	FullName   *string `json:"fullName"`
	Role       *string `json:"role"`
	Status     *string `json:"status"` // active | disabled
	RollNumber *string `json:"rollNumber"`
}

func (s *Service) loadManagedUser(ctx context.Context, a *Actor, id string, deleted bool) (store.Row, error) {
	q := "SELECT * FROM users WHERE id = ? AND deleted_at IS NULL"
	if deleted {
		q = "SELECT * FROM users WHERE id = ? AND deleted_at IS NOT NULL"
	}
	u, err := s.DB.One(ctx, q, id)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, domain.ErrNotFound("User")
	}
	if !domain.CanManageUserRole(a.Role, domain.Role(u.Str("role"))) {
		return nil, domain.ErrForbidden("You cannot manage this user")
	}
	return u, nil
}

// UpdateUser changes name, role, status or roll number.
func (s *Service) UpdateUser(ctx context.Context, a *Actor, id string, in UpdateUserInput) (UserView, error) {
	u, err := s.loadManagedUser(ctx, a, id, false)
	if err != nil {
		return UserView{}, err
	}
	before := userView(u, false)
	now := s.nowS()
	sets := []string{"updated_at = ?", "updated_by = ?", "version = version + 1"}
	args := []any{now, a.UserID}
	revoke := false
	if in.FullName != nil && strings.TrimSpace(*in.FullName) != "" {
		sets, args = append(sets, "full_name = ?"), append(args, strings.TrimSpace(*in.FullName))
	}
	if in.RollNumber != nil {
		sets, args = append(sets, "roll_number = ?"), append(args, strPtr(*in.RollNumber))
	}
	if in.Role != nil && *in.Role != u.Str("role") {
		if !domain.ValidRole(*in.Role) || !domain.CanManageUserRole(a.Role, domain.Role(*in.Role)) {
			return UserView{}, domain.ErrForbidden("You cannot assign this role")
		}
		if id == a.UserID {
			return UserView{}, domain.ErrConflict("You cannot change your own role")
		}
		sets, args = append(sets, "role = ?", "token_version = token_version + 1"), append(args, *in.Role)
	}
	if in.Status != nil && *in.Status != u.Str("status") {
		switch *in.Status {
		case "disabled":
			if id == a.UserID {
				return UserView{}, domain.ErrConflict("You cannot disable your own account")
			}
			sets = append(sets, "status = 'disabled'", "token_version = token_version + 1")
			revoke = true
		case "active":
			sets = append(sets, "status = 'active'", "failed_login_count = 0", "locked_until = NULL")
		default:
			return UserView{}, domain.ErrInvalid("status", "Status can be set to active or disabled")
		}
	}
	stmts := []store.Stmt{store.S("UPDATE users SET "+strings.Join(sets, ", ")+" WHERE id = ?", append(args, id)...)}
	if revoke {
		stmts = append(stmts, store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'disabled' WHERE user_id = ? AND revoked_at IS NULL", now, id))
	}
	stmts = append(stmts, s.audit(a, "users.update", "user", id, before, in))
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return UserView{}, err
	}
	u, err = s.userByID(ctx, id)
	if err != nil || u == nil {
		return UserView{}, err
	}
	return userView(u, false), nil
}

// DeleteUser soft-deletes a user (admins only); history stays valid (spec 12.1).
func (s *Service) DeleteUser(ctx context.Context, a *Actor, id string) error {
	if id == a.UserID {
		return domain.ErrConflict("You cannot delete your own account")
	}
	u, err := s.loadManagedUser(ctx, a, id, false)
	if err != nil {
		return err
	}
	now := s.nowS()
	return s.DB.Batch(ctx,
		store.S("UPDATE users SET deleted_at = ?, deleted_by = ?, status = 'disabled', token_version = token_version + 1, version = version + 1 WHERE id = ?", now, a.UserID, id),
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'deleted' WHERE user_id = ? AND revoked_at IS NULL", now, id),
		s.audit(a, "users.delete", "user", id, userView(u, false), nil))
}

// RestoreUser restores a soft-deleted user as disabled (an admin re-enables explicitly).
func (s *Service) RestoreUser(ctx context.Context, a *Actor, id string) error {
	u, err := s.loadManagedUser(ctx, a, id, true)
	if err != nil {
		return err
	}
	if other, err := s.userByEmail(ctx, u.Str("email")); err != nil {
		return err
	} else if other != nil {
		return domain.ErrConflict("Another active user now uses this email address")
	}
	return s.DB.Batch(ctx,
		store.S("UPDATE users SET deleted_at = NULL, deleted_by = NULL, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?", s.nowS(), a.UserID, id),
		s.audit(a, "users.restore", "user", id, nil, nil))
}

// SendReset emails a reset link (or a new invitation for pending accounts).
func (s *Service) SendReset(ctx context.Context, a *Actor, id string) (Message, error) {
	u, err := s.loadManagedUser(ctx, a, id, false)
	if err != nil {
		return Message{}, err
	}
	token := platform.RandomToken(32)
	purpose, tpl, ttl := "password_reset", "password_reset", 30*time.Minute
	if u.Str("status") == "pending" {
		purpose, tpl, ttl = "invite", "invite", 72*time.Hour
	}
	err = s.DB.Batch(ctx, s.tokenStmt(id, purpose, token, ttl),
		s.Mail.Enqueue(u.Str("email"), tpl, map[string]string{"name": u.Str("full_name"), "token": token, "role": u.Str("role")}),
		s.audit(a, "users.send_reset", "user", id, nil, nil))
	s.kickMail()
	return Message{"An email with a link has been sent to " + u.Str("email") + "."}, err
}

// TempPasswordResult returns a generated temporary password once.
type TempPasswordResult struct {
	TempPassword string `json:"tempPassword"`
}

// SetTempPassword sets a temporary password that must be changed at next login.
func (s *Service) SetTempPassword(ctx context.Context, a *Actor, id string, password string) (TempPasswordResult, error) {
	if _, err := s.loadManagedUser(ctx, a, id, false); err != nil {
		return TempPasswordResult{}, err
	}
	if password == "" {
		password = "Tmp" + platform.RandomToken(6)[:8]
	}
	if msg := auth.CheckPolicy(password); msg != "" {
		return TempPasswordResult{}, domain.ErrInvalid("tempPassword", msg)
	}
	h, scheme := s.Passwords.Hash(password)
	now := s.nowS()
	err := s.DB.Batch(ctx,
		store.S(`UPDATE users SET password_hash = ?, password_scheme = ?, must_change_password = 1, status = 'pending',
			failed_login_count = 0, locked_until = NULL, token_version = token_version + 1, updated_at = ?, updated_by = ? WHERE id = ?`, h, scheme, now, a.UserID, id),
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'temp_password' WHERE user_id = ? AND revoked_at IS NULL", now, id),
		s.audit(a, "users.temp_password", "user", id, nil, nil))
	return TempPasswordResult{TempPassword: password}, err
}

// ---------- Bootstrap and seed (qpctl) ----------

// BootstrapAdmin creates the first admin from configuration (spec 9.6). No-op if an admin exists.
func (s *Service) BootstrapAdmin(ctx context.Context) (string, error) {
	if s.Cfg.AdminEmail == "" || s.Cfg.AdminDefaultPassword == "" {
		return "", domain.ErrInvalid("config", "ADMIN_EMAIL and ADMIN_DEFAULT_PASSWORD must be set (in .dev.vars or the environment)")
	}
	existing, err := s.DB.One(ctx, "SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1")
	if err != nil {
		return "", err
	}
	if existing != nil {
		return "An admin already exists; nothing changed.", s.ensureDefaultTemplate(ctx, existing.Str("id"))
	}
	id := platform.NewID()
	now := s.nowS()
	h, scheme := s.Passwords.Hash(s.Cfg.AdminDefaultPassword)
	err = s.DB.Batch(ctx,
		store.S(`INSERT INTO users(id, email, full_name, password_hash, password_scheme, role, status, must_change_password, email_verified_at, created_at, updated_at)
			VALUES (?, ?, 'Administrator', ?, ?, 'admin', 'pending', 1, ?, ?, ?)`, id, s.Cfg.AdminEmail, h, scheme, now, now, now),
		s.audit(&Actor{UserID: id, Role: domain.RoleAdmin}, "users.bootstrap_admin", "user", id, nil, map[string]string{"email": s.Cfg.AdminEmail}))
	if err != nil {
		return "", err
	}
	return "Admin " + s.Cfg.AdminEmail + " created. The password must be changed at first login.", s.ensureDefaultTemplate(ctx, id)
}

// SeedUser is one entry of config/seed.local.json.
type SeedUser struct {
	Email      string `json:"email"`
	FullName   string `json:"fullName"`
	Role       string `json:"role"`
	Password   string `json:"password"`
	RollNumber string `json:"rollNumber"`
}

// Seed creates local development users (refuses to run in production).
func (s *Service) Seed(ctx context.Context, users []SeedUser) ([]string, error) {
	if s.Cfg.AppEnv == "production" {
		return nil, domain.ErrForbidden("Seeding is not allowed in production")
	}
	var out []string
	for _, u := range users {
		email := normEmail(u.Email)
		if ex, err := s.userByEmail(ctx, email); err != nil {
			return out, err
		} else if ex != nil {
			out = append(out, email+": exists")
			continue
		}
		if !domain.ValidRole(u.Role) {
			out = append(out, email+": invalid role "+u.Role)
			continue
		}
		pw := u.Password
		mustChange := 0
		if u.Role == "admin" && pw == "" {
			pw, mustChange = s.Cfg.AdminDefaultPassword, 1
		}
		if pw == "" {
			out = append(out, email+": no password in seed file")
			continue
		}
		h, scheme := s.Passwords.Hash(pw)
		now := s.nowS()
		status := "active"
		if mustChange == 1 {
			status = "pending"
		}
		name := u.FullName
		if name == "" {
			name = strings.Split(email, "@")[0]
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO users(id, email, full_name, password_hash, password_scheme, role, status, roll_number,
			must_change_password, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			platform.NewID(), email, name, h, scheme, u.Role, status, strPtr(u.RollNumber), mustChange, now, now, now); err != nil {
			return out, err
		}
		out = append(out, email+": created ("+u.Role+")")
	}
	admin, err := s.DB.One(ctx, "SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1")
	if err == nil && admin != nil {
		err = s.ensureDefaultTemplate(ctx, admin.Str("id"))
	}
	return out, err
}

// MigratePasswords hashes every plain password now (spec 9.3 forward migration).
func (s *Service) MigratePasswords(ctx context.Context) (int, error) {
	if !s.Passwords.HashingEnabled {
		return 0, domain.ErrConflict("PASSWORD_HASHING_ENABLED is false; enable it first")
	}
	rows, err := s.DB.Query(ctx, "SELECT id, password_hash FROM users WHERE password_scheme = 'plain'")
	if err != nil {
		return 0, err
	}
	n := 0
	for _, r := range rows {
		plain := strings.TrimPrefix(r.Str("password_hash"), "plain$")
		h, scheme := s.Passwords.Hash(plain)
		if _, err := s.DB.Exec(ctx, "UPDATE users SET password_hash = ?, password_scheme = ? WHERE id = ? AND password_scheme = 'plain'", h, scheme, r.Str("id")); err != nil {
			return n, err
		}
		n++
	}
	return n, s.DB.Batch(ctx, s.audit(&Actor{Role: "system"}, "settings.passwords_migrated", "users", "", nil, map[string]int{"count": n}))
}
