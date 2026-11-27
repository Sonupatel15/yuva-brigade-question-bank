package auth

import (
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

func TestBlake2bVectors(t *testing.T) {
	if got := hex.EncodeToString(blake2bSum([]byte("abc"), 64))[:32]; got != "ba80a53f981c4d0d6a2797b69f12f6e9" {
		t.Fatalf("blake2b abc: %s", got)
	}
	if got := hex.EncodeToString(blake2bSum([]byte(strings.Repeat("x", 300)), 32))[:32]; got != "5aa7fbbf37986bb2a5d547c0d3c4d432" {
		t.Fatalf("blake2b 300: %s", got)
	}
}

// Reference values from argon2-cffi (libargon2) low_level.hash_secret_raw, Type.ID.
func TestArgon2idVectors(t *testing.T) {
	cases := []struct {
		pw, salt       string
		t, m           uint32
		p              uint8
		n              uint32
		want           string
	}{
		{"password", "somesalt12345678", 2, 64, 1, 32, "d1dd9f4bfa15a408c1ae553f4c84aa83d73afcdb94a3b5b597e8eb201489b96b"},
		{"password", "somesalt12345678", 3, 256, 2, 48, "f56bcd962e2e35faecf9aa8211b6ca65854eb1858840a7edbe0a5ca183b2df78b5d23c8ba16a9d2b93b5b210434098d9"},
		{"Admin@123", "0123456789abcdef", 2, 19456, 1, 32, "a5b46bb59afe3f8ad195558cf8aa5080196c3b7cf6ba7c59fa55972e3012bff3"},
	}
	for _, c := range cases {
		got := hex.EncodeToString(Argon2idKey([]byte(c.pw), []byte(c.salt), c.t, c.m, c.p, c.n))
		if got != c.want {
			t.Errorf("argon2id(%s,m=%d,p=%d) = %s want %s", c.pw, c.m, c.p, got, c.want)
		}
	}
}

func TestPasswordFlagCompatibility(t *testing.T) {
	off := Passwords{HashingEnabled: false, Scheme: SchemeArgon2}
	on := Passwords{HashingEnabled: true, Scheme: SchemeArgon2}
	pb := Passwords{HashingEnabled: true, Scheme: SchemePBKDF2, PBKDF2Iterations: 2000}

	plain, scheme := off.Hash("Secret#1")
	if scheme != SchemePlain || plain != "plain$Secret#1" {
		t.Fatal("flag off must store plain")
	}
	if ok, re := on.Verify(plain, "Secret#1"); !ok || !re {
		t.Fatal("plain must verify and need rehash once hashing is on")
	}
	hashed, scheme := on.Hash("Secret#1")
	if scheme != SchemeArgon2 || !strings.HasPrefix(hashed, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("argon2 format: %s", hashed)
	}
	if ok, re := off.Verify(hashed, "Secret#1"); !ok || re {
		t.Fatal("hash must still verify after switching the flag off, without rehash")
	}
	if ok, _ := on.Verify(hashed, "wrong"); ok {
		t.Fatal("wrong password accepted")
	}
	p2, _ := pb.Hash("Secret#1")
	if ok, re := pb.Verify(p2, "Secret#1"); !ok || re {
		t.Fatal("pbkdf2 verify")
	}
	if ok, re := on.Verify(p2, "Secret#1"); !ok || !re {
		t.Fatal("pbkdf2 should verify and be upgraded to argon2id")
	}
}

func TestPolicy(t *testing.T) {
	if CheckPolicy("abc") == "" || CheckPolicy("123456") == "" || CheckPolicy("waytoolongpassword1") == "" {
		t.Fatal("policy should reject")
	}
	if CheckPolicy("Ganga#2026") != "" {
		t.Fatal("policy should accept")
	}
}

func TestJWT(t *testing.T) {
	now := time.Date(2026, 11, 26, 10, 0, 0, 0, time.UTC)
	oldKey := GenerateKey(now.Add(-100 * 24 * time.Hour))
	newKey := GenerateKey(now)
	oldSet, _ := LoadKeys(oldKey, "")
	tokOld, _ := oldSet.Sign(Claims{Sub: "u1", Role: "admin", Iss: "qp", Aud: "qp-web", Exp: now.Add(time.Hour).Unix()})
	rotated, err := LoadKeys(newKey, oldKey)
	if err != nil {
		t.Fatal(err)
	}
	if c, err := rotated.Parse(tokOld, "qp", "qp-web", now); err != nil || c.Sub != "u1" {
		t.Fatalf("previous key must verify during rotation: %v", err)
	}
	if _, err := rotated.Parse(tokOld, "qp", "qp-web", now.Add(2*time.Hour)); err != ErrTokenExpired {
		t.Fatalf("expected expiry, got %v", err)
	}
	if _, err := rotated.Parse(tokOld+"x", "qp", "qp-web", now); err != ErrTokenInvalid {
		t.Fatal("tampered token accepted")
	}
	only, _ := LoadKeys(newKey, "")
	if _, err := only.Parse(tokOld, "qp", "qp-web", now); err != ErrTokenInvalid {
		t.Fatal("retired key must be rejected")
	}
}
