package domain

import "math"

// Question types stored in questions.type.
const (
	TypeMCQSingle   = "mcq_single"
	TypeMCQMulti    = "mcq_multi"
	TypeDescriptive = "descriptive"
)

// Option is one MCQ option as stored in options_json.
type Option struct {
	Text    string `json:"text"`
	Correct bool   `json:"correct"`
}

// IsMCQ reports whether a type is a multiple-choice type.
func IsMCQ(t string) bool { return t == TypeMCQSingle || t == TypeMCQMulti }

// SectionOf maps a question type to its paper section.
func SectionOf(t string) string {
	if IsMCQ(t) {
		return "mcq"
	}
	return "descriptive"
}

// CorrectIndexes returns the 0-based positions of correct options.
func CorrectIndexes(opts []Option) []int {
	var out []int
	for i, o := range opts {
		if o.Correct {
			out = append(out, i)
		}
	}
	return out
}

// MCQTypeFor returns mcq_single or mcq_multi from the number of correct options.
func MCQTypeFor(opts []Option) string {
	if len(CorrectIndexes(opts)) > 1 {
		return TypeMCQMulti
	}
	return TypeMCQSingle
}

// GradeMCQ scores one MCQ answer. selected holds original 0-based option positions.
// Unanswered never loses marks; a wrong answer loses negativeMark (spec 5.1, 20.3).
// The caller clamps the overall MCQ total at 0.
func GradeMCQ(opts []Option, selected []int, marks float64, scoringMode string, negativeMark float64) float64 {
	if len(selected) == 0 {
		return 0
	}
	correct := map[int]bool{}
	for _, i := range CorrectIndexes(opts) {
		correct[i] = true
	}
	seen := map[int]bool{}
	right, wrong := 0, 0
	for _, s := range selected {
		if seen[s] {
			continue
		}
		seen[s] = true
		if correct[s] {
			right++
		} else {
			wrong++
		}
	}
	if right == len(correct) && wrong == 0 {
		return marks
	}
	if scoringMode == "partial" && len(correct) > 0 && right > wrong {
		return round2(marks * float64(right-wrong) / float64(len(correct)))
	}
	return -negativeMark
}

func round2(f float64) float64 { return math.Round(f*100) / 100 }

// Round2 rounds to two decimals (marks are stored with at most two decimals).
func Round2(f float64) float64 { return round2(f) }
