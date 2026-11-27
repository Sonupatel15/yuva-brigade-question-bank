package dedup

import "strings"

// foldCompat implements the parts of Unicode NFKC that matter for question text without
// pulling golang.org/x/text into the Wasm build (ADR-0009):
//   - full-width ASCII (U+FF01-U+FF5E) and the ideographic space
//   - compatibility spaces, ligatures and common typographic quotes/dashes
//   - canonical composition and composition exclusions for Indian scripts
//     (nukta forms and two-part vowel signs), so differently encoded text hashes the same.
func foldCompat(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r >= 0xFF01 && r <= 0xFF5E:
			b.WriteRune(r - 0xFF01 + 0x21)
		case r == 0x3000 || r == 0x00A0 || (r >= 0x2000 && r <= 0x200A) || r == 0x202F || r == 0x205F:
			b.WriteByte(' ')
		case r == 0x200B || r == 0xFEFF:
			// zero-width space and BOM: drop
		default:
			if rep, ok := compat[r]; ok {
				b.WriteString(rep)
			} else if dec, ok := exclusions[r]; ok {
				b.WriteString(dec)
			} else {
				b.WriteRune(r)
			}
		}
	}
	return compose(b.String())
}

var compat = map[rune]string{
	0xFB00: "ff", 0xFB01: "fi", 0xFB02: "fl", 0xFB03: "ffi", 0xFB04: "ffl",
	0x2018: "'", 0x2019: "'", 0x201C: "\"", 0x201D: "\"", 0x2013: "-", 0x2014: "-",
	0x2026: "...", 0x00B4: "'", 0x2032: "'",
}

// Composition exclusions decompose under NFC/NFKC (Unicode CompositionExclusions.txt, Indic subset).
var exclusions = map[rune]string{
	0x0958: "\u0915\u093C", 0x0959: "\u0916\u093C", 0x095A: "\u0917\u093C", 0x095B: "\u091C\u093C",
	0x095C: "\u0921\u093C", 0x095D: "\u0922\u093C", 0x095E: "\u092B\u093C", 0x095F: "\u092F\u093C",
	0x09DC: "\u09A1\u09BC", 0x09DD: "\u09A2\u09BC", 0x09DF: "\u09AF\u09BC",
	0x0A33: "\u0A32\u0A3C", 0x0A36: "\u0A38\u0A3C", 0x0A59: "\u0A16\u0A3C", 0x0A5A: "\u0A17\u0A3C",
	0x0A5B: "\u0A1C\u0A3C", 0x0A5E: "\u0A2B\u0A3C", 0x0B5C: "\u0B21\u0B3C", 0x0B5D: "\u0B22\u0B3C",
}

// Canonical pairs that compose under NFC (Indic subset of UnicodeData decompositions).
var pairs = map[[2]rune]rune{
	{0x0928, 0x093C}: 0x0929, {0x0930, 0x093C}: 0x0931, {0x0933, 0x093C}: 0x0934,
	{0x09C7, 0x09BE}: 0x09CB, {0x09C7, 0x09D7}: 0x09CC,
	{0x0B47, 0x0B56}: 0x0B48, {0x0B47, 0x0B3E}: 0x0B4B, {0x0B47, 0x0B57}: 0x0B4C,
	{0x0B92, 0x0BD7}: 0x0B94, {0x0BC6, 0x0BBE}: 0x0BCA, {0x0BC7, 0x0BBE}: 0x0BCB, {0x0BC6, 0x0BD7}: 0x0BCC,
	{0x0C46, 0x0C56}: 0x0C48,
	{0x0CBF, 0x0CD5}: 0x0CC0, {0x0CC6, 0x0CD5}: 0x0CC7, {0x0CC6, 0x0CD6}: 0x0CC8, {0x0CC6, 0x0CC2}: 0x0CCA,
	{0x0CCA, 0x0CD5}: 0x0CCB,
	{0x0D46, 0x0D3E}: 0x0D4A, {0x0D47, 0x0D3E}: 0x0D4B, {0x0D46, 0x0D57}: 0x0D4C,
}

func compose(s string) string {
	rs := []rune(s)
	out := make([]rune, 0, len(rs))
	for _, r := range rs {
		if n := len(out); n > 0 {
			if c, ok := pairs[[2]rune{out[n-1], r}]; ok {
				out[n-1] = c
				continue
			}
		}
		out = append(out, r)
	}
	return string(out)
}
