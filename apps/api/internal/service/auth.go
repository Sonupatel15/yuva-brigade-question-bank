package service

import (
	"context"
	"net/http"
	"strings"
	"time"

	"qpp/api/internal/auth"
	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// UserView is the profile returned to the web app.
type UserView struct {
	ID                 string              `json:"id"`
	Email              string              `json:"email"`
	FullName           string              `json:"fullName"`
	Role               string              `json:"role"`
	Status             string              `json:"status"`
	RollNumber         *string             `json:"rollNumber,omitempty"`
	MustChangePassword bool                `json:"mustChangePassword"`
	EmailVerified      bool                `json:"emailVerified"`
	LastLoginAt        *string             `json:"lastLoginAt,omitempty"`
	CreatedAt          string              `json:"createdAt"`
	DeletedAt          *string             `json:"deletedAt,omitempty"`
	Permissions        []domain.Permission `json:"permissions,omitempty"`
}

func userView(r store.Row, withPerms bool) UserView {
	v := UserView{ID: r.Str("id"), Email: r.Str("email"), FullName: r.Str("full_name"), Role: r.Str("role"),
		Status: r.Str("status"), RollNumber: r.NStr("roll_number"), MustChangePassword: r.Bool("must_change_password"),
		EmailVerified: r.Str("email_verified_at") != "", LastLoginAt: r.NStr("last_login_at"), CreatedAt: r.Str("created_at"),
		DeletedAt: r.NStr("deleted_at")}
	if withPerms {
		v.Permissions = domain.Permissions(domain.Role(v.Role))
	}
	return v
}

// Session is what the HTTP layer turns into cookies.
type Session struct {
	User         UserView
	AccessToken  string
	AccessExp    time.Time
	RefreshToken string
	RefreshExp   time.Time
}

func normEmail(e string) string { return strings.ToLower(strings.TrimSpace(e)) }

func (s *Service) userByEmail(ctx context.Context, email string) (store.Row, error) {
	return s.DB.One(ctx, "SELECT * FROM users WHERE email = ? AND deleted_at IS NULL", normEmail(email))
}

func (s *Service) userByID(ctx context.Context, id string) (store.Row, error) {
	return s.DB.One(ctx, "SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", id)
}

var errBadLogin = &domain.Error{Code: "unauthenticated", Status: http.StatusUnauthorized, Message: "Email or password is incorrect"}

// LoginInput is the login form.
type LoginInput struct {
	Email          string      `json:"email"`
	Password       string      `json:"password"`
	Role           domain.Role `json:"role"`
	RememberMe     bool        `json:"rememberMe"`
	TurnstileToken string      `json:"turnstileToken"`
}

// Login implements spec 9.2.
func (s *Service) Login(ctx context.Context, a *Actor, in LoginInput) (*Session, error) {
	u, err := s.userByEmail(ctx, in.Email)
	if err != nil {
		return nil, err
	}
	if u == nil {
		s.Passwords.DummyVerify(in.Password)
		_ = s.DB.Batch(ctx, s.audit(a, "auth.login_failed", "user", "", nil, map[string]string{"email": normEmail(in.Email), "reason": "unknown"}))
		return nil, errBadLogin
	}
	now := s.now()
	if u.Int("failed_login_count") >= 6 && s.VerifyTurnstile != nil && !s.VerifyTurnstile(ctx, in.TurnstileToken, a.IP) {
		return nil, &domain.Error{Code: "turnstile_required", Status: http.StatusForbidden, Message: "Please complete the verification check"}
	}
	status := u.Str("status")
	if status == "locked" {
		if until := parseTP(u.NStr("locked_until")); until != nil && now.Before(*until) {
			return nil, &domain.Error{Code: "account_locked", Status: http.StatusForbidden,
				Message: "Too many failed attempts. Try again after " + until.Format("15:04") + " UTC or reset your password."}
		}
		status = "active"
	}
	switch status {
	case "disabled":
		return nil, &domain.Error{Code: "account_disabled", Status: http.StatusForbidden, Message: "This account is disabled. Contact an administrator."}
	case "unverified":
		ok, _ := s.Passwords.Verify(u.Str("password_hash"), in.Password)
		if ok {
			return nil, &domain.Error{Code: "email_unverified", Status: http.StatusForbidden, Message: "Please verify your email address first. You can resend the verification email."}
		}
		return nil, errBadLogin
	}
	ok, rehash := s.Passwords.Verify(u.Str("password_hash"), in.Password)
	if !ok {
		failed := u.Int("failed_login_count") + 1
		stmts := []store.Stmt{store.S("UPDATE users SET failed_login_count = ?, updated_at = ? WHERE id = ?", failed, ts(now), u.Str("id"))}
		if failed >= 10 {
			stmts = append(stmts, store.S("UPDATE users SET status = 'locked', locked_until = ? WHERE id = ?", ts(now.Add(15*time.Minute)), u.Str("id")),
				s.audit(a, "auth.lockout", "user", u.Str("id"), nil, nil))
		}
		stmts = append(stmts, s.audit(a, "auth.login_failed", "user", u.Str("id"), nil, nil))
		if err := s.DB.Batch(ctx, stmts...); err != nil {
			return nil, err
		}
		return nil, errBadLogin
	}
	if in.Role != "" && string(in.Role) != u.Str("role") {
		return nil, &domain.Error{Code: "login_role_mismatch", Status: http.StatusForbidden, Message: "Select the account type assigned to your account and try again."}
	}
	stmts := []store.Stmt{store.S(`UPDATE users SET failed_login_count = 0, locked_until = NULL, status = ?, last_login_at = ?, updated_at = ? WHERE id = ?`,
		status, ts(now), ts(now), u.Str("id"))}
	if rehash {
		h, scheme := s.Passwords.Hash(in.Password)
		stmts = append(stmts, store.S("UPDATE users SET password_hash = ?, password_scheme = ? WHERE id = ?", h, scheme, u.Str("id")))
	}
	actor := &Actor{UserID: u.Str("id"), Role: domain.Role(u.Str("role")), IP: a.IP, RequestID: a.RequestID}
	stmts = append(stmts, s.audit(actor, "auth.login", "user", u.Str("id"), nil, nil))
	sess, rt := s.newSession(u, in.RememberMe, a.UserAgent, platform.NewID())
	stmts = append(stmts, rt)
	if err := s.DB.Batch(ctx, stmts...); err != nil {
		return nil, err
	}
	u["status"] = status
	sess.User = userView(u, true)
	return sess, nil
}

func (s *Service) newSession(u store.Row, remember bool, ua, family string) (*Session, store.Stmt) {
	now := s.now()
	ttl := RefreshTTL
	if remember {
		ttl = RefreshTTLLong
	}
	return s.sessionWithTTL(u, ttl, ua, family, now)
}

func (s *Service) sessionWithTTL(u store.Row, ttl time.Duration, ua, family string, now time.Time) (*Session, store.Stmt) {
	accessExp := now.Add(AccessTTL)
	tok, _ := s.Keys.Sign(auth.Claims{Sub: u.Str("id"), Role: u.Str("role"), TV: u.Int("token_version"),
		Iat: now.Unix(), Exp: accessExp.Unix(), Iss: issuer, Aud: audience, Jti: platform.NewID()})
	refresh := platform.RandomToken(32)
	refreshExp := now.Add(ttl)
	stmt := store.S(`INSERT INTO refresh_tokens(id, user_id, family_id, token_hash, issued_at, expires_at, user_agent)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, platform.NewID(), u.Str("id"), family, platform.SHA256Hex(refresh), ts(now), ts(refreshExp), truncate(ua, 200))
	return &Session{User: userView(u, true), AccessToken: tok, AccessExp: accessExp, RefreshToken: refresh, RefreshExp: refreshExp}, stmt
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// Refresh rotates a refresh token with reuse detection (spec 9.2).
func (s *Service) Refresh(ctx context.Context, a *Actor, refreshToken string) (*Session, error) {
	if refreshToken == "" {
		return nil, domain.ErrUnauthenticated("Please log in")
	}
	rt, err := s.DB.One(ctx, "SELECT * FROM refresh_tokens WHERE token_hash = ?", platform.SHA256Hex(refreshToken))
	if err != nil {
		return nil, err
	}
	if rt == nil {
		return nil, domain.ErrUnauthenticated("Please log in")
	}
	now := s.now()
	if rt.Str("revoked_at") != "" {
		if rt.Str("replaced_by") != "" {
			// A rotated token was presented again: probably stolen. Revoke the whole family.
			if err := s.DB.Batch(ctx,
				store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'reuse_detected' WHERE family_id = ? AND revoked_at IS NULL", ts(now), rt.Str("family_id")),
				s.audit(&Actor{UserID: rt.Str("user_id"), IP: a.IP, RequestID: a.RequestID}, "auth.refresh_reuse", "user", rt.Str("user_id"), nil, map[string]string{"family": rt.Str("family_id")})); err != nil {
				return nil, err
			}
		}
		return nil, domain.ErrUnauthenticated("Session ended, please log in again")
	}
	if exp := parseTP(rt.NStr("expires_at")); exp == nil || !now.Before(*exp) {
		return nil, domain.ErrUnauthenticated("Session expired, please log in again")
	}
	u, err := s.userByID(ctx, rt.Str("user_id"))
	if err != nil {
		return nil, err
	}
	if u == nil || u.Str("status") == "disabled" || u.Str("status") == "unverified" {
		return nil, domain.ErrUnauthenticated("Please log in")
	}
	issued, exp := parseTP(rt.NStr("issued_at")), parseTP(rt.NStr("expires_at"))
	ttl := exp.Sub(*issued)
	sess, ins := s.sessionWithTTL(u, ttl, a.UserAgent, rt.Str("family_id"), now)
	newID := ins.Args[0].(string)
	ok, err := s.DB.Guarded(ctx,
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'rotated', replaced_by = ? WHERE id = ? AND revoked_at IS NULL", ts(now), newID, rt.Str("id")),
		ins)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, domain.ErrUnauthenticated("Session ended, please log in again")
	}
	return sess, nil
}

// Logout revokes the current refresh family.
func (s *Service) Logout(ctx context.Context, a *Actor, refreshToken string) error {
	if refreshToken == "" {
		return nil
	}
	rt, err := s.DB.One(ctx, "SELECT family_id, user_id FROM refresh_tokens WHERE token_hash = ?", platform.SHA256Hex(refreshToken))
	if err != nil || rt == nil {
		return err
	}
	return s.DB.Batch(ctx,
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'logout' WHERE family_id = ? AND revoked_at IS NULL", s.nowS(), rt.Str("family_id")),
		s.audit(a, "auth.logout", "user", rt.Str("user_id"), nil, nil))
}

// LogoutAll revokes every session and access token of the actor.
func (s *Service) LogoutAll(ctx context.Context, a *Actor) error {
	return s.DB.Batch(ctx,
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'logout_all' WHERE user_id = ? AND revoked_at IS NULL", s.nowS(), a.UserID),
		store.S("UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?", s.nowS(), a.UserID),
		s.audit(a, "auth.logout_all", "user", a.UserID, nil, nil))
}

// Authenticate validates an access token and returns the actor (token_version checked, spec 9.1).
func (s *Service) Authenticate(ctx context.Context, token string) (*Actor, error) {
	c, err := s.Keys.Parse(token, issuer, audience, s.now())
	if err == auth.ErrTokenExpired {
		return nil, domain.ErrTokenExpired()
	}
	if err != nil {
		return nil, domain.ErrUnauthenticated("Please log in")
	}
	if c.Role == string(domain.RoleGuest) {
		return &Actor{Role: domain.RoleGuest, GuestAttemptID: c.Attempt, GuestRoomID: c.Room}, nil
	}
	u, err := s.DB.One(ctx, "SELECT id, email, full_name, role, status, token_version, must_change_password FROM users WHERE id = ? AND deleted_at IS NULL", c.Sub)
	if err != nil {
		return nil, err
	}
	if u == nil || c.TV < u.Int("token_version") || u.Str("status") == "disabled" || u.Str("status") == "unverified" {
		return nil, domain.ErrUnauthenticated("Session ended, please log in again")
	}
	return &Actor{UserID: u.Str("id"), Role: domain.Role(u.Str("role")), Email: u.Str("email"), Name: u.Str("full_name"),
		MustChange: u.Bool("must_change_password")}, nil
}

// Me returns the actor's profile.
func (s *Service) Me(ctx context.Context, a *Actor) (UserView, error) {
	u, err := s.userByID(ctx, a.UserID)
	if err != nil {
		return UserView{}, err
	}
	if u == nil {
		return UserView{}, domain.ErrUnauthenticated("Please log in")
	}
	return userView(u, true), nil
}

// ChangePasswordInput is the change-password form.
type ChangePasswordInput struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// ChangePassword verifies the current password, stores the new one and revokes other sessions.
func (s *Service) ChangePassword(ctx context.Context, a *Actor, in ChangePasswordInput) (*Session, error) {
	u, err := s.userByID(ctx, a.UserID)
	if err != nil || u == nil {
		return nil, domain.ErrUnauthenticated("Please log in")
	}
	if ok, _ := s.Passwords.Verify(u.Str("password_hash"), in.CurrentPassword); !ok {
		return nil, domain.ErrInvalid("currentPassword", "Current password is incorrect")
	}
	if msg := auth.CheckPolicy(in.NewPassword); msg != "" {
		return nil, domain.ErrInvalid("newPassword", msg)
	}
	if in.NewPassword == in.CurrentPassword {
		return nil, domain.ErrInvalid("newPassword", "Choose a password different from the current one")
	}
	h, scheme := s.Passwords.Hash(in.NewPassword)
	now := s.nowS()
	u["token_version"] = int64(u.Int("token_version") + 1)
	u["must_change_password"] = int64(0)
	u["status"] = "active"
	sess, ins := s.newSession(u, false, a.UserAgent, platform.NewID())
	err = s.DB.Batch(ctx,
		store.S(`UPDATE users SET password_hash = ?, password_scheme = ?, password_changed_at = ?, must_change_password = 0,
			status = 'active', token_version = token_version + 1, updated_at = ?, updated_by = ? WHERE id = ?`, h, scheme, now, now, a.UserID, a.UserID),
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'password_change' WHERE user_id = ? AND revoked_at IS NULL", now, a.UserID),
		ins,
		s.audit(a, "auth.password_change", "user", a.UserID, nil, nil))
	if err != nil {
		return nil, err
	}
	return sess, nil
}

// ---------- Registration, verification, invitations, forgot password (spec 9.7) ----------

// RegisterInput is the self-registration form.
type RegisterInput struct {
	FullName       string `json:"fullName"`
	Email          string `json:"email"`
	Password       string `json:"password"`
	RollNumber     string `json:"rollNumber"`
	TurnstileToken string `json:"turnstileToken"`
}

// Message is a generic response body.
type Message struct {
	Message string `json:"message"`
}

var genericRegister = Message{"If the address can be registered, a verification email has been sent. Please check your inbox."}

// Register creates an unverified student and emails a verification link.
func (s *Service) Register(ctx context.Context, a *Actor, in RegisterInput) (Message, error) {
	st, err := s.LoadSettings(ctx)
	if err != nil {
		return Message{}, err
	}
	if !st.SelfRegistrationEnabled {
		return Message{}, domain.ErrForbidden("Self-registration is switched off. Ask an administrator for an account.")
	}
	if s.VerifyTurnstile != nil && !s.VerifyTurnstile(ctx, in.TurnstileToken, a.IP) {
		return Message{}, domain.ErrInvalid("turnstileToken", "Verification check failed, please try again")
	}
	var fe []domain.FieldError
	email := normEmail(in.Email)
	if !validEmail(email) {
		fe = append(fe, domain.FieldError{Field: "email", Message: "Enter a valid email address"})
	}
	if strings.TrimSpace(in.FullName) == "" || len(in.FullName) > 120 {
		fe = append(fe, domain.FieldError{Field: "fullName", Message: "Name is required (up to 120 characters)"})
	}
	if msg := auth.CheckPolicy(in.Password); msg != "" {
		fe = append(fe, domain.FieldError{Field: "password", Message: msg})
	}
	if len(fe) > 0 {
		return Message{}, domain.ErrValidation(fe)
	}
	if ok, err := s.hit(ctx, "register:ip", a.IP, 20); err != nil || !ok {
		return Message{}, domain.ErrRateLimited()
	}
	existing, err := s.userByEmail(ctx, email)
	if err != nil {
		return Message{}, err
	}
	if existing != nil {
		return genericRegister, nil // no account discovery
	}
	now := s.nowS()
	id := platform.NewID()
	h, scheme := s.Passwords.Hash(in.Password)
	token := platform.RandomToken(32)
	err = s.DB.Batch(ctx,
		store.S(`INSERT INTO users(id, email, full_name, password_hash, password_scheme, role, status, roll_number, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, 'student', 'unverified', ?, ?, ?)`, id, email, strings.TrimSpace(in.FullName), h, scheme, strPtr(in.RollNumber), now, now),
		s.tokenStmt(id, "email_verify", token, 24*time.Hour),
		s.Mail.Enqueue(email, "verify_email", map[string]string{"name": strings.TrimSpace(in.FullName), "token": token}),
		s.audit(&Actor{UserID: id, Role: domain.RoleStudent, IP: a.IP, RequestID: a.RequestID}, "users.register", "user", id, nil, map[string]string{"email": email}))
	if err != nil {
		if store.IsUniqueViolation(err) {
			return genericRegister, nil
		}
		return Message{}, err
	}
	s.kickMail()
	return genericRegister, nil
}

func (s *Service) tokenStmt(userID, purpose, token string, ttl time.Duration) store.Stmt {
	now := s.now()
	return store.S(`INSERT INTO auth_tokens(id, user_id, purpose, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		platform.NewID(), userID, purpose, platform.SHA256Hex(token), ts(now.Add(ttl)), ts(now))
}

func (s *Service) consumeToken(ctx context.Context, token, purpose string) (store.Row, error) {
	t, err := s.DB.One(ctx, `SELECT * FROM auth_tokens WHERE token_hash = ? AND purpose = ?`, platform.SHA256Hex(strings.TrimSpace(token)), purpose)
	if err != nil {
		return nil, err
	}
	invalid := domain.ErrInvalid("token", "This link is invalid or has expired. Request a new one.")
	if t == nil || t.Str("used_at") != "" {
		return nil, invalid
	}
	if exp := parseTP(t.NStr("expires_at")); exp == nil || !s.now().Before(*exp) {
		return nil, invalid
	}
	return t, nil
}

// TokenInput carries an emailed token.
type TokenInput struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// VerifyEmail activates a self-registered account.
func (s *Service) VerifyEmail(ctx context.Context, a *Actor, in TokenInput) (Message, error) {
	t, err := s.consumeToken(ctx, in.Token, "email_verify")
	if err != nil {
		return Message{}, err
	}
	now := s.nowS()
	err = s.DB.Batch(ctx,
		store.S("UPDATE auth_tokens SET used_at = ? WHERE id = ?", now, t.Str("id")),
		store.S("UPDATE users SET email_verified_at = ?, status = CASE WHEN status = 'unverified' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?", now, now, t.Str("user_id")),
		s.audit(a, "users.email_verified", "user", t.Str("user_id"), nil, nil))
	return Message{"Your email address is verified. You can log in now."}, err
}

// EmailInput carries an email address (resend, forgot password).
type EmailInput struct {
	Email          string `json:"email"`
	TurnstileToken string `json:"turnstileToken"`
}

// ResendVerification re-sends the verification email (3 per hour per address).
func (s *Service) ResendVerification(ctx context.Context, a *Actor, in EmailInput) (Message, error) {
	msg := Message{"If the account exists and is not verified yet, a new verification email has been sent."}
	if ok, err := s.hit(ctx, "resend:email", normEmail(in.Email), 3); err != nil || !ok {
		return Message{}, domain.ErrRateLimited()
	}
	u, err := s.userByEmail(ctx, in.Email)
	if err != nil || u == nil || u.Str("status") != "unverified" {
		return msg, err
	}
	token := platform.RandomToken(32)
	err = s.DB.Batch(ctx, s.tokenStmt(u.Str("id"), "email_verify", token, 24*time.Hour),
		s.Mail.Enqueue(u.Str("email"), "verify_email", map[string]string{"name": u.Str("full_name"), "token": token}))
	s.kickMail()
	return msg, err
}

// ForgotPassword emails a single-use reset link (spec 9.7). The response never reveals accounts.
func (s *Service) ForgotPassword(ctx context.Context, a *Actor, in EmailInput) (Message, error) {
	msg := Message{"If the account exists, an email has been sent with a link to reset the password."}
	if s.VerifyTurnstile != nil && !s.VerifyTurnstile(ctx, in.TurnstileToken, a.IP) {
		return Message{}, domain.ErrInvalid("turnstileToken", "Verification check failed, please try again")
	}
	okEmail, err := s.hit(ctx, "forgot:email", normEmail(in.Email), 3)
	if err != nil {
		return Message{}, err
	}
	okIP, err := s.hit(ctx, "forgot:ip", a.IP, 10)
	if err != nil {
		return Message{}, err
	}
	if !okEmail || !okIP {
		return Message{}, domain.ErrRateLimited()
	}
	u, err := s.userByEmail(ctx, in.Email)
	if err != nil || u == nil || u.Str("status") == "disabled" {
		return msg, err
	}
	token := platform.RandomToken(32)
	err = s.DB.Batch(ctx, s.tokenStmt(u.Str("id"), "password_reset", token, 30*time.Minute),
		s.Mail.Enqueue(u.Str("email"), "password_reset", map[string]string{"name": u.Str("full_name"), "token": token}),
		s.audit(a, "auth.password_reset_requested", "user", u.Str("id"), nil, nil))
	s.kickMail()
	return msg, err
}

// ResetPassword sets a new password from a reset link and ends every session.
func (s *Service) ResetPassword(ctx context.Context, a *Actor, in TokenInput) (Message, error) {
	return s.setPasswordFromToken(ctx, a, in, "password_reset", "auth.password_reset")
}

// AcceptInvite sets the first password of an invited account.
func (s *Service) AcceptInvite(ctx context.Context, a *Actor, in TokenInput) (Message, error) {
	return s.setPasswordFromToken(ctx, a, in, "invite", "users.invite_accepted")
}

func (s *Service) setPasswordFromToken(ctx context.Context, a *Actor, in TokenInput, purpose, action string) (Message, error) {
	if msg := auth.CheckPolicy(in.Password); msg != "" {
		return Message{}, domain.ErrInvalid("password", msg)
	}
	t, err := s.consumeToken(ctx, in.Token, purpose)
	if err != nil {
		return Message{}, err
	}
	u, err := s.userByID(ctx, t.Str("user_id"))
	if err != nil {
		return Message{}, err
	}
	if u == nil || u.Str("status") == "disabled" {
		return Message{}, domain.ErrInvalid("token", "This link is invalid or has expired. Request a new one.")
	}
	h, scheme := s.Passwords.Hash(in.Password)
	now := s.nowS()
	err = s.DB.Batch(ctx,
		store.S("UPDATE auth_tokens SET used_at = ? WHERE id = ?", now, t.Str("id")),
		store.S(`UPDATE users SET password_hash = ?, password_scheme = ?, password_changed_at = ?, must_change_password = 0,
			status = 'active', email_verified_at = COALESCE(email_verified_at, ?), failed_login_count = 0, locked_until = NULL,
			token_version = token_version + 1, updated_at = ? WHERE id = ?`, h, scheme, now, now, now, u.Str("id")),
		store.S("UPDATE refresh_tokens SET revoked_at = ?, revoke_reason = 'password_reset' WHERE user_id = ? AND revoked_at IS NULL", now, u.Str("id")),
		s.audit(a, action, "user", u.Str("id"), nil, nil))
	return Message{"Your password has been set. You can log in now."}, err
}

func validEmail(e string) bool {
	at := strings.LastIndex(e, "@")
	return at > 0 && at < len(e)-3 && strings.Contains(e[at:], ".") && !strings.ContainsAny(e, " ,;<>") && len(e) <= 254
}
