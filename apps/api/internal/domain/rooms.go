package domain

import (
	"crypto/rand"
	"math/big"
	"time"
)

// Room statuses (spec 20.1).
const (
	RoomDraft     = "draft"
	RoomScheduled = "scheduled"
	RoomOpen      = "open"
	RoomClosed    = "closed"
	RoomArchived  = "archived"
)

// Attempt statuses.
const (
	AttemptInProgress    = "in_progress"
	AttemptSubmitted     = "submitted"
	AttemptAutoSubmitted = "auto_submitted"
	AttemptGraded        = "graded"
)

// RoomCodeAlphabet has 31 characters and avoids 0, O, 1, I and L (spec 6, 21).
const RoomCodeAlphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

// NewRoomCode returns a random 6-character session code.
func NewRoomCode() string {
	b := make([]byte, 6)
	max := big.NewInt(int64(len(RoomCodeAlphabet)))
	for i := range b {
		n, _ := rand.Int(rand.Reader, max)
		b[i] = RoomCodeAlphabet[n.Int64()]
	}
	return string(b)
}

// RoomTimes is the minimal view of a room needed for lazy state changes.
type RoomTimes struct {
	Status   string
	OpensAt  *time.Time
	ClosesAt *time.Time
}

// DueTransition returns the status the room should have at now, and the time the change took effect.
// It never moves a room backwards and never opens a draft (drafts are opened manually).
func DueTransition(r RoomTimes, now time.Time) (string, time.Time, bool) {
	switch r.Status {
	case RoomScheduled:
		if r.ClosesAt != nil && !now.Before(*r.ClosesAt) {
			return RoomClosed, *r.ClosesAt, true
		}
		if r.OpensAt != nil && !now.Before(*r.OpensAt) {
			return RoomOpen, *r.OpensAt, true
		}
	case RoomOpen:
		if r.ClosesAt != nil && !now.Before(*r.ClosesAt) {
			return RoomClosed, *r.ClosesAt, true
		}
	}
	return r.Status, time.Time{}, false
}

// AttemptDeadline is the earliest of start+limit and the closing time; nil means no deadline (spec 5.1).
func AttemptDeadline(start time.Time, durationMinutes *int, closesAt *time.Time) *time.Time {
	var d *time.Time
	if durationMinutes != nil && *durationMinutes > 0 {
		t := start.Add(time.Duration(*durationMinutes) * time.Minute)
		d = &t
	}
	if closesAt != nil && (d == nil || closesAt.Before(*d)) {
		t := *closesAt
		d = &t
	}
	return d
}
