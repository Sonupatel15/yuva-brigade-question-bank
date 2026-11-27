package generator

import (
	"fmt"
	"reflect"
	"testing"
)

func TestDistribute(t *testing.T) {
	if got := Distribute(40, DefaultTable[3]); got != [Levels]int{4, 8, 16, 8, 4} {
		t.Fatalf("40 at level 3: %v", got)
	}
	for n := 0; n < 60; n++ {
		for lvl := 1; lvl <= 5; lvl++ {
			d := Distribute(n, DefaultTable[lvl])
			s := 0
			for _, x := range d {
				s += x
			}
			if s != n {
				t.Fatalf("n=%d level=%d sums to %d", n, lvl, s)
			}
		}
	}
}

func TestBorrowOrder(t *testing.T) {
	if got := BorrowOrder(3); !reflect.DeepEqual(got, []int{4, 2, 5, 1}) {
		t.Fatalf("level 3: %v", got)
	}
	if got := BorrowOrder(5); !reflect.DeepEqual(got, []int{4, 3, 2, 1}) {
		t.Fatalf("level 5: %v", got)
	}
}

func cands(prefix string, n int) []Candidate {
	out := make([]Candidate, n)
	for i := range out {
		out[i] = Candidate{ID: fmt.Sprintf("%s-%02d", prefix, i)}
	}
	return out
}

func TestSelectBorrowAndReproducible(t *testing.T) {
	req := Request{TypeLabel: "MCQs", Count: 10, Targets: [Levels]int{0, 0, 5, 5, 0}}
	req.Candidates = [Levels][]Candidate{cands("d1", 5), cands("d2", 5), cands("d3", 10), cands("d4", 3), cands("d5", 1)}
	r1, sf := Select(req, NewRand(42))
	if sf != nil || len(r1.Picked) != 10 {
		t.Fatalf("unexpected %v %v", r1, sf)
	}
	if len(r1.Notes) != 1 || r1.Notes[0] != "Only 3 level-4 MCQs available; 1 taken from level 5 and 1 taken from level 3" {
		t.Fatalf("notes: %v", r1.Notes)
	}
	r2, _ := Select(req, NewRand(42))
	if !reflect.DeepEqual(r1, r2) {
		t.Fatal("same seed must give same paper")
	}
	seen := map[string]bool{}
	for _, p := range r1.Picked {
		if seen[p.ID] {
			t.Fatal("repeated question")
		}
		seen[p.ID] = true
	}
}

func TestSelectShortfallAndPinned(t *testing.T) {
	req := Request{TypeLabel: "MCQs", Count: 10, Targets: [Levels]int{2, 2, 2, 2, 2}}
	req.Candidates = [Levels][]Candidate{cands("a", 1), cands("b", 1)}
	if _, sf := Select(req, NewRand(1)); sf == nil || sf.Missing != 8 {
		t.Fatalf("expected shortfall of 8, got %+v", sf)
	}
	req = Request{TypeLabel: "MCQs", Count: 5, Targets: [Levels]int{1, 1, 1, 1, 1}, Pinned: [Levels]int{0, 0, 3, 0, 0}}
	req.Candidates = [Levels][]Candidate{cands("a", 3), cands("b", 3), cands("c", 3), cands("d", 3), cands("e", 3)}
	r, sf := Select(req, NewRand(1))
	if sf != nil || len(r.Picked) != 2 {
		t.Fatalf("mixed mode should fill 2, got %d %+v", len(r.Picked), sf)
	}
}

func TestLessUsedPreferred(t *testing.T) {
	c := []Candidate{{ID: "x", Usage: 5}, {ID: "y", Usage: 0}, {ID: "z", Usage: 1}}
	req := Request{TypeLabel: "MCQs", Count: 1, Targets: [Levels]int{1}}
	req.Candidates[0] = c
	r, _ := Select(req, NewRand(9))
	if r.Picked[0].ID != "y" {
		t.Fatalf("expected least used, got %s", r.Picked[0].ID)
	}
}
