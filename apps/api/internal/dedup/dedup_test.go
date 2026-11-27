package dedup

import "testing"

func TestNormalizeAndHash(t *testing.T) {
	a := HashMCQ("Where was Shivaji Maharaj crowned Chhatrapati in 1674?", []string{"Pratapgad", "Raigad", "Sinhagad", "Purandar"})
	b := HashMCQ("  Q1. where  was SHIVAJI Maharaj crowned Chhatrapati in 1674 ", []string{"Raigad", "purandar", "Sinhagad", "Pratapgad."})
	if a != b {
		t.Fatalf("normalised/reordered duplicate not detected")
	}
	if HashMCQ("x y", []string{"a", "b"}) == HashDescriptive("x y") {
		t.Fatal("mcq and descriptive must not collide")
	}
	if Normalize("Ｑｕｅｓｔｉｏｎ　one") != "question one" {
		t.Fatalf("fullwidth fold failed: %q", Normalize("Ｑｕｅｓｔｉｏｎ　one"))
	}
	// Devanagari: precomposed U+0929 vs decomposed U+0928 U+093C; U+0958 vs U+0915 U+093C
	if Normalize("\u0929\u0958") != Normalize("\u0928\u093C\u0915\u093C") {
		t.Fatal("indic composition mismatch")
	}
	if Normalize("(a) The Revolt of 1857") != "the revolt of 1857" {
		t.Fatalf("prefix: %q", Normalize("(a) The Revolt of 1857"))
	}
}

func TestSimilarity(t *testing.T) {
	s := Similarity("Who founded the Maurya Empire in ancient India", "Who founded the Maurya Empire in India")
	if s < 0.4 || s >= 1 {
		t.Fatalf("unexpected similarity %v", s)
	}
}
