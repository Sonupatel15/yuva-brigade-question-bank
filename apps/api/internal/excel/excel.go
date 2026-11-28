// Package excel validates question rows in the two-sheet import format (spec 3.4).
// The same rules are used by the importer and the question editor.
package excel

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"qpp/api/internal/dedup"
	"qpp/api/internal/domain"
)

// Sheet names exactly as in the template.
const (
	SheetMCQ         = "MCQ Questions"
	SheetDescriptive = "Descriptive Questions"
)

// Limits from spec 3.3 and 3.4.
const (
	MaxStemChars   = 4000
	MaxAnswerChars = 10000
	MaxOptions     = 6
	ChunkRows      = 100
	MaxRowsPerFile = 5000
)

// MCQRow is one row of the "MCQ Questions" sheet as sent by the browser (cells as text).
type MCQRow struct {
	Row           int      `json:"row"`
	SlNo          string   `json:"slNo"`
	Question      string   `json:"question"`
	Language      string   `json:"language"`
	Options       []string `json:"options"`
	CorrectAnswer string   `json:"correctAnswer"`
	Difficulty    string   `json:"difficulty"`
	Marks         string   `json:"marks"`
	NegativeMark  string   `json:"negativeMark"`
	Notes         string   `json:"notes"`
	Subject       string   `json:"subject"`
	Topic         string   `json:"topic"`
	Tags          string   `json:"tags"`
	Explanation   string   `json:"explanation"`
	Source        string   `json:"source"`
}

// DescRow is one row of the "Descriptive Questions" sheet.
type DescRow struct {
	Row        int    `json:"row"`
	SlNo       string `json:"slNo"`
	Question   string `json:"question"`
	Language   string `json:"language"`
	Answer     string `json:"answer"`
	Difficulty string `json:"difficulty"`
	Marks      string `json:"marks"`
	Notes      string `json:"notes"`
	Subject    string `json:"subject"`
	Topic      string `json:"topic"`
	Tags       string `json:"tags"`
	Source     string `json:"source"`
}

// RowError is reported per sheet, row and column (IMP-03).
type RowError struct {
	Sheet   string `json:"sheet"`
	Row     int    `json:"row"`
	SlNo    string `json:"slNo,omitempty"`
	Column  string `json:"column"`
	Message string `json:"message"`
}

// Text renders the error as in spec IMP-03, e.g. "MCQ Questions, Sl No 14, Correct Answer: ...".
func (e RowError) Text() string {
	ref := fmt.Sprintf("row %d", e.Row)
	if e.SlNo != "" {
		ref = "Sl No " + e.SlNo
	}
	return fmt.Sprintf("%s, %s, %s: %s", e.Sheet, ref, e.Column, e.Message)
}

// Question is a validated question ready to store.
type Question struct {
	Type         string          `json:"type"`
	Stem         string          `json:"stem"`
	Language     string          `json:"language"`
	Options      []domain.Option `json:"options,omitempty"`
	ModelAnswer  string          `json:"modelAnswer,omitempty"`
	Explanation  string          `json:"explanation,omitempty"`
	Notes        string          `json:"notes,omitempty"`
	Marks        float64         `json:"marks"`
	NegativeMark float64         `json:"negativeMark"`
	Difficulty   int             `json:"difficulty"`
	Subject      string          `json:"subject,omitempty"`
	Topic        string          `json:"topic,omitempty"`
	Tags         []string        `json:"tags,omitempty"`
	Source       string          `json:"source,omitempty"`
	Hash         string          `json:"hash"`
}

// CorrectSet returns the correct option positions as a comparable string ("1,3").
func (q Question) CorrectSet() string { return CorrectKey(q.Options) }

// CorrectKey renders correct option texts in a stable, order-independent way for conflict checks.
func CorrectKey(opts []domain.Option) string {
	var keys []string
	for _, o := range opts {
		if o.Correct {
			keys = append(keys, dedup.Normalize(o.Text))
		}
	}
	sortStrings(keys)
	return strings.Join(keys, "|")
}

func sortStrings(a []string) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j] < a[j-1]; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

type collector struct {
	sheet string
	row   int
	slNo  string
	errs  []RowError
}

func (c *collector) add(col, format string, args ...any) {
	c.errs = append(c.errs, RowError{Sheet: c.sheet, Row: c.row, SlNo: c.slNo, Column: col, Message: fmt.Sprintf(format, args...)})
}

var languageCodes = map[string]string{
	"und": "und", "unspecified": "und", "en": "en", "english": "en",
	"kn": "kn", "kannada": "kn", "hi": "hi", "hindi": "hi",
	"ta": "ta", "tamil": "ta", "te": "te", "telugu": "te",
	"ml": "ml", "malayalam": "ml", "mr": "mr", "marathi": "mr",
	"bn": "bn", "bengali": "bn", "ur": "ur", "urdu": "ur",
}

func parseLanguage(c *collector, input string) string {
	value := strings.ToLower(strings.TrimSpace(input))
	if value == "" {
		return "und"
	}
	if code, ok := languageCodes[value]; ok {
		return code
	}
	c.add("Language", "use English, Kannada, Hindi, Tamil, Telugu, Malayalam, Marathi, Bengali, Urdu, or leave blank")
	return ""
}

// ValidateMCQ validates one MCQ row.
func ValidateMCQ(r MCQRow) (Question, []RowError) {
	c := &collector{sheet: SheetMCQ, row: r.Row, slNo: clean(r.SlNo)}
	q := Question{Stem: clean(r.Question), Language: parseLanguage(c, r.Language)}
	checkStem(c, q.Stem)

	// Options: fill left to right without gaps; at least two; distinct.
	var texts []string
	for i := MaxOptions; i < len(r.Options); i++ {
		if clean(r.Options[i]) != "" {
			c.add("Options", "at most %d options are supported", MaxOptions)
			break
		}
	}
	gap := false
	for i := 0; i < MaxOptions; i++ {
		v := ""
		if i < len(r.Options) {
			v = clean(r.Options[i])
		}
		if v == "" {
			gap = true
			continue
		}
		if gap {
			c.add(fmt.Sprintf("Option %d", i+1), "options must be filled from left to right without gaps")
		}
		texts = append(texts, v)
	}
	if len(texts) < 2 {
		c.add("Option 1-2", "at least two options are required")
	}
	seen := map[string]int{}
	for i, t := range texts {
		n := dedup.Normalize(t)
		if j, ok := seen[n]; ok {
			c.add(fmt.Sprintf("Option %d", i+1), "same as Option %d", j+1)
		}
		seen[n] = i
		if utf8.RuneCountInString(t) > 1000 {
			c.add(fmt.Sprintf("Option %d", i+1), "longer than 1,000 characters")
		}
	}
	correct, msg := ParseCorrectAnswer(r.CorrectAnswer, texts)
	if msg != "" {
		c.add("Correct Answer", "%s", msg)
	}
	for i, t := range texts {
		q.Options = append(q.Options, domain.Option{Text: t, Correct: correct[i]})
	}
	q.Type = domain.MCQTypeFor(q.Options)
	q.Difficulty = parseDifficulty(c, r.Difficulty)
	q.Marks = parseMarks(c, r.Marks, 1)
	if raw := clean(r.NegativeMark); raw != "" {
		f, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(f) || f < 0 || f > 100 || math.Abs(f*100-math.Round(f*100)) > 1e-9 {
			c.add("Negative Marks", "must be between 0 and 100 with at most two decimal places")
		} else {
			q.NegativeMark = f
		}
	}
	q.Notes, q.Explanation, q.Source = clean(r.Notes), clean(r.Explanation), clean(r.Source)
	q.Subject, q.Topic, q.Tags = clean(r.Subject), clean(r.Topic), SplitTags(r.Tags)
	checkClassifications(c, q.Subject, q.Topic)
	if len(c.errs) > 0 {
		return Question{}, c.errs
	}
	q.Hash = dedup.HashMCQ(q.Stem, texts)
	return q, nil
}

// ValidateDescriptive validates one descriptive row.
func ValidateDescriptive(r DescRow) (Question, []RowError) {
	c := &collector{sheet: SheetDescriptive, row: r.Row, slNo: clean(r.SlNo)}
	q := Question{Type: domain.TypeDescriptive, Stem: clean(r.Question), ModelAnswer: strings.TrimSpace(r.Answer), Language: parseLanguage(c, r.Language)}
	checkStem(c, q.Stem)
	if q.ModelAnswer == "" {
		c.add("Answers", "a model answer or marking points are required")
	} else if utf8.RuneCountInString(q.ModelAnswer) > MaxAnswerChars {
		c.add("Answers", "longer than %d characters", MaxAnswerChars)
	}
	q.Difficulty = parseDifficulty(c, r.Difficulty)
	q.Marks = parseMarks(c, r.Marks, 5)
	q.Notes, q.Source = clean(r.Notes), clean(r.Source)
	q.Subject, q.Topic, q.Tags = clean(r.Subject), clean(r.Topic), SplitTags(r.Tags)
	checkClassifications(c, q.Subject, q.Topic)
	if len(c.errs) > 0 {
		return Question{}, c.errs
	}
	q.Hash = dedup.HashDescriptive(q.Stem)
	return q, nil
}

func checkClassifications(c *collector, subjects, topics string) {
	names := SplitClassifications(subjects)
	for _, name := range names {
		if strings.ContainsRune(name, '>') || utf8.RuneCountInString(name) > 80 {
			c.add("Subject", "use names of up to 80 characters without '>'")
			break
		}
	}
	for _, entry := range SplitClassifications(topics) {
		parent, topic, qualified := strings.Cut(entry, ">")
		if !qualified {
			topic = parent
			parent = ""
		}
		topic = strings.TrimSpace(topic)
		if topic == "" || strings.ContainsRune(topic, '>') || utf8.RuneCountInString(topic) > 80 {
			c.add("Topic", "use a topic name of up to 80 characters, optionally as Subject > Topic")
			break
		}
		if utf8.RuneCountInString(strings.TrimSpace(parent)) > 80 {
			c.add("Topic", "the subject prefix cannot exceed 80 characters")
		}
	}
}

func SplitClassifications(raw string) []string {
	var out []string
	seen := map[string]bool{}
	for _, v := range strings.Split(raw, ";") {
		v = strings.TrimSpace(v)
		key := strings.ToLower(v)
		if v != "" && !seen[key] {
			seen[key] = true
			out = append(out, v)
		}
	}
	return out
}

func checkStem(c *collector, stem string) {
	n := utf8.RuneCountInString(stem)
	if n == 0 {
		c.add("Questions", "question text is required")
	} else if n > MaxStemChars {
		c.add("Questions", "longer than %d characters", MaxStemChars)
	}
}

var optionWord = regexp.MustCompile(`(?i)^\s*(?:option|opt\.?)\s*(\d+)\s*$`)

// ParseCorrectAnswer accepts positions, letter labels, or exact option text.
// It returns the set of correct 0-based positions or an error message.
func ParseCorrectAnswer(raw string, options []string) (map[int]bool, string) {
	v := clean(raw)
	if v == "" {
		return nil, "a correct answer is required"
	}
	// Exact option text first (an option may itself contain commas).
	for i, o := range options {
		if strings.EqualFold(o, v) {
			return map[int]bool{i: true}, ""
		}
	}
	parts := strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ';' || r == '/' || r == '&' })
	if strings.Contains(strings.ToLower(v), " and ") {
		parts = strings.Split(strings.ReplaceAll(strings.ToLower(v), " and ", ","), ",")
	}
	out := map[int]bool{}
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if m := optionWord.FindStringSubmatch(p); m != nil {
			p = m[1]
		}
		f, err := strconv.ParseFloat(p, 64)
		if err != nil || f != math.Trunc(f) {
			matched := false
			for i, o := range options {
				if strings.EqualFold(o, p) {
					out[i], matched = true, true
				}
			}
			if matched {
				continue
			}
			label := strings.ToUpper(p)
			if len(label) != 1 || label[0] < 'A' || label[0] > 'F' {
				return nil, fmt.Sprintf("%q does not match an option number, letter or text", p)
			}
			f = float64(label[0]-'A') + 1
		}
		n := int(f)
		if n < 1 || n > len(options) {
			return nil, fmt.Sprintf("%d has no matching option", n)
		}
		out[n-1] = true
	}
	if len(out) == 0 {
		return nil, "a correct answer is required"
	}
	return out, ""
}

func parseDifficulty(c *collector, raw string) int {
	v := clean(raw)
	f, err := strconv.ParseFloat(v, 64)
	if v == "" || err != nil || f != math.Trunc(f) || f < 1 || f > 5 {
		c.add("Difficulty Level (1-5)", "must be a whole number from 1 to 5")
		return 0
	}
	return int(f)
}

func parseMarks(c *collector, raw string, def float64) float64 {
	v := clean(raw)
	if v == "" {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f <= 0 || f > 1000 {
		c.add("Marks", "must be a positive number")
		return 0
	}
	if math.Abs(f*100-math.Round(f*100)) > 1e-9 {
		c.add("Marks", "at most two decimal places")
		return 0
	}
	return f
}

// SplitTags splits "savarkar; 1857" into distinct trimmed tags.
func SplitTags(raw string) []string {
	var out []string
	seen := map[string]bool{}
	for _, t := range strings.FieldsFunc(raw, func(r rune) bool { return r == ';' || r == ',' }) {
		t = clean(t)
		k := strings.ToLower(t)
		if t != "" && !seen[k] && utf8.RuneCountInString(t) <= 60 {
			seen[k] = true
			out = append(out, t)
		}
	}
	return out
}

func clean(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.TrimSpace(s)
}
