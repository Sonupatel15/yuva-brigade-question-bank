// Package dedup normalises question text and computes duplicate hashes (spec 13).
package dedup

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

var numberingPrefix = regexp.MustCompile(`^\s*(?:q(?:uestion)?\s*\d+\s*[.):-]|\(?[0-9]{1,3}[.)]|\([a-z]\)|[a-z]\))\s*`)

// Normalize applies the spec 13.1 steps: compatibility folding (an NFKC subset, see foldCompat),
// lower-case, whitespace collapsing, numbering-prefix removal, and removal of punctuation and
// symbols while keeping letters, digits and combining marks (Indian scripts stay intact).
func Normalize(s string) string {
	s = foldCompat(s)
	s = strings.ToLower(s)
	s = numberingPrefix.ReplaceAllString(s, "")
	var b strings.Builder
	space := false
	for _, r := range s {
		switch {
		case unicode.IsSpace(r):
			space = true
		case unicode.IsPunct(r) || unicode.IsSymbol(r):
			// Treat punctuation as a soft separator only when it sits between words.
			continue
		default:
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			space = false
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

// HashMCQ hashes the stem and the sorted, normalised options (order-independent).
func HashMCQ(stem string, options []string) string {
	norm := make([]string, 0, len(options))
	for _, o := range options {
		norm = append(norm, Normalize(o))
	}
	sort.Strings(norm)
	return sum("mcq|" + Normalize(stem) + "|" + strings.Join(norm, "|"))
}

// HashDescriptive hashes the normalised stem.
func HashDescriptive(stem string) string { return sum("desc|" + Normalize(stem)) }

func sum(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// Similarity returns the word-trigram Jaccard similarity of two texts (spec 13.4).
func Similarity(a, b string) float64 {
	ta, tb := trigrams(Normalize(a)), trigrams(Normalize(b))
	if len(ta) == 0 || len(tb) == 0 {
		return 0
	}
	inter := 0
	for k := range ta {
		if tb[k] {
			inter++
		}
	}
	return float64(inter) / float64(len(ta)+len(tb)-inter)
}

func trigrams(s string) map[string]bool {
	w := strings.Fields(s)
	out := map[string]bool{}
	if len(w) < 3 {
		if len(w) > 0 {
			out[strings.Join(w, " ")] = true
		}
		return out
	}
	for i := 0; i+2 < len(w); i++ {
		out[w[i]+" "+w[i+1]+" "+w[i+2]] = true
	}
	return out
}
