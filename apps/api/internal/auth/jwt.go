package auth

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"qpp/api/internal/platform"
)

// Claims carried by access tokens (spec 9.1) and guest attempt tokens.
type Claims struct {
	Sub     string `json:"sub"`
	Role    string `json:"role"`
	TV      int    `json:"tv"`
	Iat     int64  `json:"iat"`
	Exp     int64  `json:"exp"`
	Iss     string `json:"iss"`
	Aud     string `json:"aud"`
	Jti     string `json:"jti"`
	Room    string `json:"room,omitempty"`
	Attempt string `json:"att,omitempty"`
}

// Errors returned by Verify.
var (
	ErrTokenInvalid = errors.New("token invalid")
	ErrTokenExpired = errors.New("token expired")
)

// SigningKey is an Ed25519 key with its key id.
type SigningKey struct {
	Kid     string
	Private ed25519.PrivateKey
}

// Keys holds the current key (signs) and all keys accepted for verification (rotation, spec 9.4).
type Keys struct {
	Current SigningKey
	Verify  map[string]ed25519.PublicKey
}

// ParseKey parses "<kid>:<base64url 32-byte seed>".
func ParseKey(s string) (SigningKey, error) {
	kid, seedB64, ok := strings.Cut(strings.TrimSpace(s), ":")
	if !ok || kid == "" {
		return SigningKey{}, errors.New("JWT key must look like <kid>:<base64url seed>")
	}
	seed, err := base64.RawURLEncoding.DecodeString(seedB64)
	if err != nil || len(seed) != ed25519.SeedSize {
		return SigningKey{}, errors.New("JWT key seed must be 32 bytes, base64url without padding")
	}
	return SigningKey{Kid: kid, Private: ed25519.NewKeyFromSeed(seed)}, nil
}

// GenerateKey creates a new key string for qpctl keys generate. The kid is the creation date.
func GenerateKey(now time.Time) string {
	seed := platform.RandomBytes(ed25519.SeedSize)
	return fmt.Sprintf("k%s-%s:%s", now.UTC().Format("20060102"), platform.RandomToken(3), base64.RawURLEncoding.EncodeToString(seed))
}

// LoadKeys builds the key set from the current and optional previous key strings.
func LoadKeys(current, previous string) (Keys, error) {
	cur, err := ParseKey(current)
	if err != nil {
		return Keys{}, fmt.Errorf("JWT_PRIVATE_KEY_CURRENT: %w", err)
	}
	k := Keys{Current: cur, Verify: map[string]ed25519.PublicKey{cur.Kid: cur.Private.Public().(ed25519.PublicKey)}}
	if strings.TrimSpace(previous) != "" {
		prev, err := ParseKey(previous)
		if err != nil {
			return Keys{}, fmt.Errorf("JWT_PRIVATE_KEY_PREVIOUS: %w", err)
		}
		k.Verify[prev.Kid] = prev.Private.Public().(ed25519.PublicKey)
	}
	return k, nil
}

var enc = base64.RawURLEncoding

// Sign creates a compact JWS with alg EdDSA and the current kid.
func (k Keys) Sign(c Claims) (string, error) {
	h, _ := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": k.Current.Kid})
	p, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	signing := enc.EncodeToString(h) + "." + enc.EncodeToString(p)
	sig := ed25519.Sign(k.Current.Private, []byte(signing))
	return signing + "." + enc.EncodeToString(sig), nil
}

// Parse verifies signature, issuer, audience and expiry.
func (k Keys) Parse(token, iss, aud string, now time.Time) (Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return Claims{}, ErrTokenInvalid
	}
	hb, err := enc.DecodeString(parts[0])
	if err != nil {
		return Claims{}, ErrTokenInvalid
	}
	var h struct{ Alg, Kid string }
	if json.Unmarshal(hb, &h) != nil || h.Alg != "EdDSA" {
		return Claims{}, ErrTokenInvalid
	}
	pub, ok := k.Verify[h.Kid]
	if !ok {
		return Claims{}, ErrTokenInvalid
	}
	sig, err := enc.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(pub, []byte(parts[0]+"."+parts[1]), sig) {
		return Claims{}, ErrTokenInvalid
	}
	pb, err := enc.DecodeString(parts[1])
	if err != nil {
		return Claims{}, ErrTokenInvalid
	}
	var c Claims
	if json.Unmarshal(pb, &c) != nil || c.Iss != iss || c.Aud != aud {
		return Claims{}, ErrTokenInvalid
	}
	if now.Unix() >= c.Exp {
		return c, ErrTokenExpired
	}
	return c, nil
}
