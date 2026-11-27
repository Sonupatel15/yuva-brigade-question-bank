// Package auth implements password schemes, EdDSA JWTs and one-time tokens (spec 9).
package auth

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"qpp/api/internal/platform"
)

// Password schemes as stored in users.password_scheme.
const (
	SchemePlain  = "plain"
	SchemePBKDF2 = "pbkdf2_sha256"
	SchemeArgon2 = "argon2id"
)

// Argon2id parameters from spec 9.3 (m=19456 KiB, t=2, p=1).
const (
	argonMemory  = 19456
	argonTime    = 2
	argonThreads = 1
)

// Passwords hashes and verifies passwords. The flag only decides how NEW passwords are stored;
// verification always follows the prefix of the stored value (spec 9.3).
type Passwords struct {
	HashingEnabled   bool
	Scheme           string
	PBKDF2Iterations int
}

// Hash stores a new password according to the flag. It returns the stored value and scheme.
func (p Passwords) Hash(password string) (string, string) {
	if !p.HashingEnabled {
		return "plain$" + password, SchemePlain
	}
	if p.Scheme == SchemePBKDF2 {
		return hashPBKDF2(password, p.iterations()), SchemePBKDF2
	}
	return hashArgon2(password), SchemeArgon2
}

func (p Passwords) iterations() int {
	if p.PBKDF2Iterations < 1000 {
		return 100000
	}
	return p.PBKDF2Iterations
}

// Verify checks a password against a stored value. needsRehash is true when hashing is
// enabled and the stored value is plain, uses another scheme, or weaker parameters.
func (p Passwords) Verify(stored, password string) (ok bool, needsRehash bool) {
	switch {
	case strings.HasPrefix(stored, "plain$"):
		ok = subtle.ConstantTimeCompare([]byte(stored[len("plain$"):]), []byte(password)) == 1
		return ok, ok && p.HashingEnabled
	case strings.HasPrefix(stored, "$pbkdf2-sha256$"):
		ok, iter := verifyPBKDF2(stored, password)
		return ok, ok && p.HashingEnabled && (p.Scheme != SchemePBKDF2 || iter < p.iterations())
	case strings.HasPrefix(stored, "$argon2id$"):
		ok, weaker := verifyArgon2(stored, password)
		return ok, ok && p.HashingEnabled && (p.Scheme != SchemeArgon2 || weaker)
	}
	return false, false
}

// DummyVerify burns comparable time when the account does not exist (spec 9.2).
func (p Passwords) DummyVerify(password string) {
	if p.HashingEnabled && p.Scheme == SchemePBKDF2 {
		_, _ = pbkdf2.Key(sha256.New, password, []byte("dummy-salt-value"), p.iterations(), 32)
	} else if p.HashingEnabled {
		_ = Argon2idKey([]byte(password), []byte("dummy-salt-value"), argonTime, argonMemory, argonThreads, 32)
	}
}

var b64 = base64.RawStdEncoding

func hashPBKDF2(password string, iter int) string {
	salt := platform.RandomBytes(16)
	key, _ := pbkdf2.Key(sha256.New, password, salt, iter, 32)
	return fmt.Sprintf("$pbkdf2-sha256$i=%d$%s$%s", iter, b64.EncodeToString(salt), b64.EncodeToString(key))
}

func verifyPBKDF2(stored, password string) (bool, int) {
	parts := strings.Split(stored, "$") // "", "pbkdf2-sha256", "i=N", salt, hash
	if len(parts) != 5 || !strings.HasPrefix(parts[2], "i=") {
		return false, 0
	}
	iter, err := strconv.Atoi(parts[2][2:])
	if err != nil || iter < 1 {
		return false, 0
	}
	salt, err1 := b64.DecodeString(parts[3])
	want, err2 := b64.DecodeString(parts[4])
	if err1 != nil || err2 != nil {
		return false, 0
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, iter, len(want))
	if err != nil {
		return false, 0
	}
	return subtle.ConstantTimeCompare(got, want) == 1, iter
}

func hashArgon2(password string) string {
	salt := platform.RandomBytes(16)
	key := Argon2idKey([]byte(password), salt, argonTime, argonMemory, argonThreads, 32)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", argonMemory, argonTime, argonThreads,
		b64.EncodeToString(salt), b64.EncodeToString(key))
}

func verifyArgon2(stored, password string) (ok bool, weaker bool) {
	parts := strings.Split(stored, "$") // "", "argon2id", "v=19", "m=..,t=..,p=..", salt, hash
	if len(parts) != 6 || parts[2] != "v=19" {
		return false, false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil || p == 0 {
		return false, false
	}
	salt, err1 := b64.DecodeString(parts[4])
	want, err2 := b64.DecodeString(parts[5])
	if err1 != nil || err2 != nil {
		return false, false
	}
	got := Argon2idKey([]byte(password), salt, t, m, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1, m < argonMemory || t < argonTime
}

// commonPasswords is a short deny-list; extend as needed.
var commonPasswords = map[string]bool{
	"123456": true, "1234567": true, "12345678": true, "123456789": true, "1234567890": true,
	"password": true, "password1": true, "qwerty": true, "qwerty123": true, "abc123": true,
	"111111": true, "000000": true, "iloveyou": true, "admin123": true, "welcome": true,
	"welcome1": true, "letmein": true, "monkey": true, "dragon": true, "123123": true,
	"654321": true, "superman": true, "india123": true, "admin@123": true, "test123": true,
}

// Password policy from review: 6 to 14 characters, not a common password (spec 9.3).
const (
	PasswordMin = 6
	PasswordMax = 14
)

// CheckPolicy returns an empty string when the password is acceptable.
func CheckPolicy(password string) string {
	n := utf8.RuneCountInString(password)
	if n < PasswordMin || n > PasswordMax {
		return fmt.Sprintf("Password must be %d to %d characters", PasswordMin, PasswordMax)
	}
	if commonPasswords[strings.ToLower(password)] {
		return "This password is too common; choose another one"
	}
	return ""
}
