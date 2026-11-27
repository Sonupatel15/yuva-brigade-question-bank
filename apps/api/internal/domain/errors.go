package domain

import (
	"errors"
	"fmt"
	"net/http"
)

// FieldError describes one invalid field.
type FieldError struct {
	Field   string `json:"field"`
	Rule    string `json:"rule,omitempty"`
	Message string `json:"message"`
}

// Error is the single error type returned by services; the HTTP layer maps it to the spec 17.1 format.
type Error struct {
	Code    string       `json:"code"`
	Status  int          `json:"-"`
	Message string       `json:"message"`
	Details any          `json:"details,omitempty"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func newErr(status int, code, format string, args ...any) *Error {
	return &Error{Code: code, Status: status, Message: fmt.Sprintf(format, args...)}
}

func ErrUnauthenticated(msg string) *Error { return newErr(http.StatusUnauthorized, "unauthenticated", "%s", msg) }
func ErrTokenExpired() *Error              { return newErr(http.StatusUnauthorized, "token_expired", "Access token expired") }
func ErrForbidden(msg string) *Error       { return newErr(http.StatusForbidden, "forbidden", "%s", msg) }
func ErrNotFound(what string) *Error       { return newErr(http.StatusNotFound, "not_found", "%s not found", what) }
func ErrConflict(msg string) *Error        { return newErr(http.StatusConflict, "conflict", "%s", msg) }
func ErrDuplicate(msg string) *Error       { return newErr(http.StatusConflict, "duplicate", "%s", msg) }
func ErrRateLimited() *Error               { return newErr(http.StatusTooManyRequests, "rate_limited", "Too many requests, try again later") }

// ErrVersionConflict carries the current server copy so the UI can show both versions (QB-09).
func ErrVersionConflict(current any) *Error {
	return &Error{Code: "version_conflict", Status: http.StatusConflict,
		Message: "Someone else saved a newer version. Review both versions and save again.", Details: current}
}

// ErrValidation returns a 422 with per-field details.
func ErrValidation(details []FieldError) *Error {
	return &Error{Code: "validation_failed", Status: http.StatusUnprocessableEntity,
		Message: "Some fields are invalid", Details: details}
}

// ErrInvalid is a shortcut for a single invalid field.
func ErrInvalid(field, msg string) *Error {
	return ErrValidation([]FieldError{{Field: field, Message: msg}})
}

// ErrInsufficient reports question shortfalls during paper generation (GEN-04).
func ErrInsufficient(details any) *Error {
	return &Error{Code: "insufficient_questions", Status: http.StatusUnprocessableEntity,
		Message: "Not enough questions match the selected filters", Details: details}
}

// AsError extracts a *Error from any error.
func AsError(err error) (*Error, bool) {
	var e *Error
	if errors.As(err, &e) {
		return e, true
	}
	return nil, false
}
