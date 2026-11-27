package domain

import (
	"testing"
	"time"
)

func TestGradeMCQ(t *testing.T) {
	single := []Option{{Text: "a"}, {Text: "b", Correct: true}, {Text: "c"}}
	multi := []Option{{Text: "a", Correct: true}, {Text: "b"}, {Text: "c", Correct: true}, {Text: "d"}}
	cases := []struct {
		name string
		opts []Option
		sel  []int
		mode string
		neg  float64
		want float64
	}{
		{"correct", single, []int{1}, "all_or_nothing", 0.25, 2},
		{"wrong with negative", single, []int{0}, "all_or_nothing", 0.25, -0.25},
		{"unanswered never negative", single, nil, "all_or_nothing", 0.25, 0},
		{"multi all", multi, []int{2, 0}, "all_or_nothing", 0, 2},
		{"multi half aon", multi, []int{0}, "all_or_nothing", 0, 0},
		{"multi half partial", multi, []int{0}, "partial", 0, 1},
		{"multi partial with wrong", multi, []int{0, 1}, "partial", 0.5, -0.5},
	}
	for _, c := range cases {
		if got := GradeMCQ(c.opts, c.sel, 2, c.mode, c.neg); got != c.want {
			t.Errorf("%s: got %v want %v", c.name, got, c.want)
		}
	}
}

func TestAttemptDeadline(t *testing.T) {
	start := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	closes := start.Add(20 * time.Minute)
	limit := 60
	if d := AttemptDeadline(start, &limit, &closes); !d.Equal(closes) {
		t.Errorf("late joiner should get remaining 20 minutes, got %v", d)
	}
	if d := AttemptDeadline(start, &limit, nil); !d.Equal(start.Add(time.Hour)) {
		t.Errorf("limit only: %v", d)
	}
	if d := AttemptDeadline(start, nil, nil); d != nil {
		t.Errorf("no deadline expected")
	}
}

func TestDueTransition(t *testing.T) {
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	past, future := now.Add(-time.Minute), now.Add(time.Minute)
	if s, _, ok := DueTransition(RoomTimes{Status: RoomScheduled, OpensAt: &past, ClosesAt: &future}, now); !ok || s != RoomOpen {
		t.Errorf("expected open, got %s", s)
	}
	if s, _, ok := DueTransition(RoomTimes{Status: RoomOpen, ClosesAt: &past}, now); !ok || s != RoomClosed {
		t.Errorf("expected closed, got %s", s)
	}
	if _, _, ok := DueTransition(RoomTimes{Status: RoomDraft, OpensAt: &past}, now); ok {
		t.Error("draft must not open automatically")
	}
	if len(NewRoomCode()) != 6 || len(RoomCodeAlphabet) != 31 {
		t.Error("room code shape")
	}
}
