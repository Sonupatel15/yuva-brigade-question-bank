// Package generator implements the seeded, reproducible paper selection algorithm (spec 14).
// It is pure: it receives candidate ids and returns picks, so it is trivially testable.
package generator

import (
	"fmt"
	"math/rand/v2"
	"sort"
)

// Levels are difficulties 1..5; index 0 is difficulty 1.
const Levels = 5

// Table maps a paper level (1..5) to percentages for difficulties 1..5.
type Table map[int][Levels]int

// DefaultTable is spec 14.2; admins can override it in settings.
var DefaultTable = Table{
	1: {50, 30, 15, 5, 0},
	2: {30, 35, 20, 10, 5},
	3: {10, 20, 40, 20, 10},
	4: {5, 10, 20, 35, 30},
	5: {0, 5, 15, 30, 50},
}

// Distribute splits n into per-difficulty counts with the largest-remainder method.
func Distribute(n int, pct [Levels]int) [Levels]int {
	var out [Levels]int
	total := 0
	for _, p := range pct {
		total += p
	}
	if n <= 0 || total == 0 {
		return out
	}
	type rem struct {
		idx  int
		frac float64
	}
	rems := make([]rem, 0, Levels)
	assigned := 0
	for i, p := range pct {
		exact := float64(n) * float64(p) / float64(total)
		out[i] = int(exact)
		assigned += out[i]
		rems = append(rems, rem{i, exact - float64(out[i])})
	}
	sort.SliceStable(rems, func(a, b int) bool { return rems[a].frac > rems[b].frac })
	for i := 0; assigned < n; i++ {
		out[rems[i%Levels].idx]++
		assigned++
	}
	return out
}

// BorrowOrder returns the levels to borrow from for a short level: one step harder, one step
// easier, two harder, two easier, ... skipping levels outside 1..5 (spec 14.3, GEN-03).
func BorrowOrder(level int) []int {
	var out []int
	for step := 1; step < Levels; step++ {
		if l := level + step; l <= Levels {
			out = append(out, l)
		}
		if l := level - step; l >= 1 {
			out = append(out, l)
		}
	}
	return out
}

// Candidate is a selectable question id with its usage count.
type Candidate struct {
	ID    string
	Usage int
}

// Request describes the selection for one question type.
type Request struct {
	TypeLabel  string                   // "MCQs" or "descriptive questions" (for messages)
	Count      int                      // total requested, including pinned
	Targets    [Levels]int              // per-difficulty targets before pinned subtraction
	Pinned     [Levels]int              // pinned questions per difficulty
	Candidates [Levels][]Candidate      // per difficulty, excluding pinned
}

// Shortfall is returned when the bank cannot satisfy the request (GEN-04).
type Shortfall struct {
	Type      string      `json:"type"`
	Requested int         `json:"requested"`
	Available int         `json:"available"`
	Missing   int         `json:"missing"`
	PerLevel  [Levels]int `json:"availablePerDifficulty"`
}

// Result is the selection for one type.
type Result struct {
	Picked []Pick
	Notes  []string
}

// Pick is one selected question and the difficulty it was taken from.
type Pick struct {
	ID         string
	Difficulty int
}

// Select runs steps 1-5 of spec 14.3 for one type with a seeded generator.
func Select(req Request, rng *rand.Rand) (Result, *Shortfall) {
	pinnedTotal := 0
	for _, p := range req.Pinned {
		pinnedTotal += p
	}
	remaining := req.Count - pinnedTotal
	if remaining < 0 {
		remaining = 0
	}
	// Subtract pinned questions from their own difficulty; trim any excess from the largest targets.
	var targets [Levels]int
	sum := 0
	for i := range targets {
		targets[i] = max(0, req.Targets[i]-req.Pinned[i])
		sum += targets[i]
	}
	for sum > remaining {
		big := 0
		for i := range targets {
			if targets[i] > targets[big] {
				big = i
			}
		}
		targets[big]--
		sum--
	}
	for sum < remaining { // can happen when pinned questions exceed a small target elsewhere
		targets[2]++
		sum++
	}

	available := 0
	var perLevel [Levels]int
	for i, c := range req.Candidates {
		perLevel[i] = len(c)
		available += len(c)
	}
	if available < remaining {
		return Result{}, &Shortfall{Type: req.TypeLabel, Requested: remaining, Available: available,
			Missing: remaining - available, PerLevel: perLevel}
	}

	// Plan: own level first, then borrow leftover capacity in BorrowOrder.
	var take [Levels][Levels]int // take[target][source]
	var used [Levels]int
	for i := range targets {
		n := min(targets[i], perLevel[i])
		take[i][i] = n
		used[i] += n
	}
	var notes []string
	for i := range targets {
		short := targets[i] - take[i][i]
		if short == 0 {
			continue
		}
		var parts []string
		for _, src := range BorrowOrder(i + 1) {
			s := src - 1
			free := perLevel[s] - used[s]
			if free <= 0 || short == 0 {
				continue
			}
			n := min(free, short)
			take[i][s] += n
			used[s] += n
			short -= n
			parts = append(parts, fmt.Sprintf("%d taken from level %d", n, src))
		}
		notes = append(notes, fmt.Sprintf("Only %d level-%d %s available; %s",
			take[i][i], i+1, req.TypeLabel, joinParts(parts)))
	}

	// Order each level's candidates: least used first, seeded shuffle within equal usage.
	var ordered [Levels][]Candidate
	for i := range req.Candidates {
		ordered[i] = orderCandidates(req.Candidates[i], rng)
	}
	var cursor [Levels]int
	var picks []Pick
	for i := range targets {
		for s := 0; s < Levels; s++ {
			for k := 0; k < take[i][s]; k++ {
				picks = append(picks, Pick{ID: ordered[s][cursor[s]].ID, Difficulty: s + 1})
				cursor[s]++
			}
		}
	}
	return Result{Picked: picks, Notes: notes}, nil
}

func orderCandidates(c []Candidate, rng *rand.Rand) []Candidate {
	out := append([]Candidate(nil), c...)
	sort.Slice(out, func(a, b int) bool {
		if out[a].Usage != out[b].Usage {
			return out[a].Usage < out[b].Usage
		}
		return out[a].ID < out[b].ID
	})
	for start := 0; start < len(out); {
		end := start
		for end < len(out) && out[end].Usage == out[start].Usage {
			end++
		}
		group := out[start:end]
		rng.Shuffle(len(group), func(i, j int) { group[i], group[j] = group[j], group[i] })
		start = end
	}
	return out
}

func joinParts(p []string) string {
	switch len(p) {
	case 0:
		return "no other level had spare questions"
	case 1:
		return p[0]
	}
	s := p[0]
	for _, x := range p[1 : len(p)-1] {
		s += ", " + x
	}
	return s + " and " + p[len(p)-1]
}

// NewRand returns the seeded PCG generator used everywhere (GEN-08).
func NewRand(seed int64) *rand.Rand {
	return rand.New(rand.NewPCG(uint64(seed), uint64(seed)^0x9E3779B97F4A7C15))
}

// Permutation returns a seeded permutation of 0..n-1 (used for sets and option shuffles).
func Permutation(n int, rng *rand.Rand) []int {
	p := make([]int, n)
	for i := range p {
		p[i] = i
	}
	rng.Shuffle(n, func(i, j int) { p[i], p[j] = p[j], p[i] })
	return p
}
