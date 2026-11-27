// Package httpapi maps HTTP requests to services: routing, authentication, permission checks,
// CSRF/Origin checks, cookies, security headers and the error format of spec 17.1.
package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"qpp/api/internal/domain"
	"qpp/api/internal/mail"
	"qpp/api/internal/platform"
	"qpp/api/internal/service"
)

// API is the HTTP adapter.
type API struct {
	S       *service.Service
	Mailbox *mail.LogTransport // dev mailbox (MAIL_MODE=log, local/test only)
	Static  http.Handler       // optional: serve the built web app (native server)
	mux     *http.ServeMux
}

type ctxKey int

const actorKey ctxKey = 1

// access describes who may call a route.
type access struct {
	public          bool
	perm            domain.Permission
	guestOK         bool
	allowMustChange bool
}

var (
	public     = access{public: true}
	anyUser    = access{}
	userOrGuest = access{guestOK: true}
)

func perm(p domain.Permission) access { return access{perm: p} }

type handlerFunc func(w http.ResponseWriter, r *http.Request, a *service.Actor) (any, error)

const maxBody = 3 << 20

// Handler builds the router with middleware.
func (api *API) Handler() http.Handler {
	api.mux = http.NewServeMux()
	api.routes()
	return api.middleware(api.mux)
}

func (api *API) handle(pattern string, acc access, fn handlerFunc) {
	api.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		a := actorFrom(r)
		if !acc.public {
			if a == nil {
				writeErr(w, r, domain.ErrUnauthenticated("Please log in"))
				return
			}
			if a.Role == domain.RoleGuest && !acc.guestOK {
				writeErr(w, r, domain.ErrUnauthenticated("Please log in"))
				return
			}
			if a.MustChange && !acc.allowMustChange {
				writeErr(w, r, &domain.Error{Code: "password_change_required", Status: http.StatusForbidden, Message: "Please change your password first"})
				return
			}
			if acc.perm != "" && !a.Can(acc.perm) {
				writeErr(w, r, domain.ErrForbidden("You do not have permission to do this"))
				return
			}
		}
		if a == nil {
			a = &service.Actor{}
		}
		a.IP, a.RequestID, a.UserAgent = clientIP(r), requestID(r), r.UserAgent()
		out, err := fn(w, r, a)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, r, out)
	})
}

func (api *API) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rid := platform.NewID()
		r.Header.Set("X-Request-Id", rid)
		h := w.Header()
		h.Set("X-Request-Id", rid)
		h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("X-Frame-Options", "DENY")
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("panic", "err", rec, "path", r.URL.Path, "requestId", rid)
				writeErr(w, r, errors.New("internal error"))
			}
		}()
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			if api.Static != nil {
				h.Set("Content-Security-Policy", csp)
				api.Static.ServeHTTP(w, r)
				return
			}
			http.NotFound(w, r)
			return
		}
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Cache-Control", "no-store")
		if isMutating(r.Method) {
			if err := api.checkCSRF(r); err != nil {
				writeErr(w, r, err)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		}
		r = api.authenticate(r)
		if isMutating(r.Method) && api.readOnlyBlocked(r) {
			writeErr(w, r, &domain.Error{Code: "read_only", Status: http.StatusServiceUnavailable, Message: "The application is in read-only mode for maintenance"})
			return
		}
		sw := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(sw, r)
		a := actorFrom(r)
		uid := ""
		if a != nil {
			uid = a.UserID
		}
		slog.Info("request", "requestId", rid, "method", r.Method, "route", r.Pattern, "status", sw.status,
			"latencyMs", time.Since(start).Milliseconds(), "userId", uid)
	})
}

// csp is the strict policy for the web app (no inline scripts, spec 21).
const csp = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; connect-src 'self'; frame-src https://challenges.cloudflare.com; font-src 'self' data:; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func isMutating(m string) bool {
	return m == http.MethodPost || m == http.MethodPut || m == http.MethodPatch || m == http.MethodDelete
}

// checkCSRF requires a same-origin Origin header and X-Requested-With: qp-web (spec 9.5).
func (api *API) checkCSRF(r *http.Request) error {
	if r.Header.Get("X-Requested-With") != "qp-web" {
		return domain.ErrForbidden("Missing X-Requested-With header")
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return nil // non-browser clients; SameSite=Strict cookies still apply
	}
	if origin == api.S.Cfg.PublicOrigin {
		return nil
	}
	u, err := url.Parse(origin)
	if err == nil && (u.Host == r.Host) {
		return nil
	}
	return domain.ErrForbidden("Cross-origin request rejected")
}

func (api *API) readOnlyBlocked(r *http.Request) bool {
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/v1/auth/") || p == "/api/v1/settings" {
		return false
	}
	st, err := api.S.LoadSettings(r.Context())
	return err == nil && st.ReadOnly
}

func (api *API) authenticate(r *http.Request) *http.Request {
	var token string
	if c, err := r.Cookie("qp_at"); err == nil {
		token = c.Value
	}
	if token == "" {
		if c, err := r.Cookie("qp_guest"); err == nil {
			token = c.Value
		}
	}
	if token == "" {
		return r
	}
	a, err := api.S.Authenticate(r.Context(), token)
	if err != nil {
		if de, ok := domain.AsError(err); ok && de.Code == "token_expired" {
			return r.WithContext(context.WithValue(r.Context(), actorKey, &service.Actor{Role: "expired"}))
		}
		// A user cookie may be invalid while a guest cookie for /attempts is valid.
		if c, err2 := r.Cookie("qp_guest"); err2 == nil && c.Value != token {
			if g, err3 := api.S.Authenticate(r.Context(), c.Value); err3 == nil {
				return r.WithContext(context.WithValue(r.Context(), actorKey, g))
			}
		}
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), actorKey, a))
}

func actorFrom(r *http.Request) *service.Actor {
	a, _ := r.Context().Value(actorKey).(*service.Actor)
	if a != nil && a.Role == "expired" {
		return nil
	}
	return a
}

func tokenExpired(r *http.Request) bool {
	a, _ := r.Context().Value(actorKey).(*service.Actor)
	return a != nil && a.Role == "expired"
}

func requestID(r *http.Request) string { return r.Header.Get("X-Request-Id") }

func clientIP(r *http.Request) string {
	if ip := r.Header.Get("CF-Connecting-IP"); ip != "" {
		return ip
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func decode(r *http.Request, v any) error {
	if r.Body == nil {
		return nil
	}
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return domain.ErrInvalid("body", "Request body too large or unreadable")
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		return nil
	}
	if err := json.Unmarshal(b, v); err != nil {
		return domain.ErrInvalid("body", "Invalid JSON: "+err.Error())
	}
	return nil
}

func writeJSON(w http.ResponseWriter, r *http.Request, v any) {
	if v == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	b, err := json.Marshal(v)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if r.Method == http.MethodGet && cacheable(r.URL.Path) {
		sum := sha256.Sum256(b)
		etag := `"` + hex.EncodeToString(sum[:8]) + `"`
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", "private, no-cache")
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(b)
}

func cacheable(p string) bool {
	return p == "/api/v1/taxonomy" || p == "/api/v1/templates"
}

func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	de, ok := domain.AsError(err)
	if !ok {
		if tokenExpired(r) {
			de = domain.ErrTokenExpired()
		} else {
			slog.Error("internal error", "err", err.Error(), "path", r.URL.Path, "requestId", requestID(r))
			de = &domain.Error{Code: "internal", Status: http.StatusInternalServerError, Message: "Something went wrong. Please try again."}
		}
	}
	if de.Code == "unauthenticated" && tokenExpired(r) {
		de = domain.ErrTokenExpired()
	}
	body := map[string]any{"error": map[string]any{"code": de.Code, "message": de.Message, "details": de.Details, "requestId": requestID(r)}}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(de.Status)
	_ = json.NewEncoder(w).Encode(body)
}

// ---------- cookies ----------

func (api *API) setCookie(w http.ResponseWriter, name, value, path string, exp time.Time) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: path, Expires: exp, MaxAge: int(time.Until(exp).Seconds()),
		HttpOnly: true, Secure: api.S.Cfg.CookieSecure, SameSite: http.SameSiteStrictMode})
}

func (api *API) clearCookie(w http.ResponseWriter, name, path string) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: "", Path: path, MaxAge: -1, HttpOnly: true, Secure: api.S.Cfg.CookieSecure, SameSite: http.SameSiteStrictMode})
}

func (api *API) setSession(w http.ResponseWriter, s *service.Session) {
	api.setCookie(w, "qp_at", s.AccessToken, "/api", s.AccessExp)
	api.setCookie(w, "qp_rt", s.RefreshToken, "/api/v1/auth", s.RefreshExp)
}

func cookieValue(r *http.Request, name string) string {
	if c, err := r.Cookie(name); err == nil {
		return c.Value
	}
	return ""
}

// ---------- query helpers ----------

func q(r *http.Request, k string) string { return strings.TrimSpace(r.URL.Query().Get(k)) }

func qInt(r *http.Request, k string) int {
	n, _ := strconv.Atoi(q(r, k))
	return n
}

func qBool(r *http.Request, k string) bool {
	b, _ := strconv.ParseBool(q(r, k))
	return b
}
