package excel

import (
	"testing"

	"qpp/api/internal/domain"
)

func TestDetectLanguage(t *testing.T) {
	tests := []struct {
		name string
		q    Question
		want string
	}{
		{"English with a non-question opening", Question{Stem: "In the diagram, find the length of AC."}, "en"},
		{"Hindi", Question{Stem: "भारत की राजधानी क्या है?"}, "hi"},
		{"Marathi", Question{Stem: "भारताची राजधानी कोणती आहे?"}, "mr"},
		{"Urdu", Question{Stem: "پاکستان کا دارالحکومت کیا ہے؟"}, "ur"},
		{"Bengali", Question{Stem: "বাংলাদেশের রাজধানী কোথায়?"}, "bn"},
		{"Assamese", Question{Stem: "অসমৰ ৰাজধানী ক’ত?"}, "und"},
		{"Arabic", Question{Stem: "ما هي عاصمة مصر؟"}, "und"},
		{"Shared script without cues", Question{Stem: "भारत"}, "und"},
		{"Proper name", Question{Stem: "Paris?"}, "und"},
		{"Kannada with an acronym", Question{Stem: "DNA ಎಂದರೇನು?"}, "kn"},
		{"Mixed script even with an answer", Question{Stem: "WHAT IS ಇಲ್ಲಿ?", ModelAnswer: "The result is correct."}, "und"},
		{"Neutral stem with an answer", Question{Stem: "2 + 2 = ?", ModelAnswer: "उत्तर चार है।"}, "hi"},
		{"Neutral stem with matching options", Question{Stem: "2 + 2 = ?", Options: []domain.Option{{Text: "ನಾಲ್ಕು"}, {Text: "ಐದು"}}}, "kn"},
		{"Neutral stem with conflicting options", Question{Stem: "2 + 2 = ?", Options: []domain.Option{{Text: "ನಾಲ್ಕು"}, {Text: "ஐந்து"}}}, "und"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, review := DetectLanguage(tt.q)
			if got != tt.want || (review != "") != (tt.want == "und") {
				t.Fatalf("DetectLanguage = (%q, %q); want %q and review only for und", got, review, tt.want)
			}
		})
	}
}

func opts(a ...string) []string { return a }

func TestParseCorrectAnswer(t *testing.T) {
	o := opts("Pratapgad", "Raigad", "Sinhagad", "Purandar")
	cases := []struct {
		in   string
		want []int
		bad  bool
	}{
		{"2", []int{1}, false}, {"1,3", []int{0, 2}, false}, {"Option 2", []int{1}, false},
		{"Option 1; Option 3", []int{0, 2}, false}, {"raigad", []int{1}, false}, {"2.0", []int{1}, false},
		{"5", nil, true}, {"", nil, true}, {"Delhi", nil, true},
	}
	for _, c := range cases {
		got, msg := ParseCorrectAnswer(c.in, o)
		if c.bad {
			if msg == "" {
				t.Errorf("%q: expected error", c.in)
			}
			continue
		}
		if msg != "" || len(got) != len(c.want) {
			t.Errorf("%q: got %v %q", c.in, got, msg)
		}
		for _, w := range c.want {
			if !got[w] {
				t.Errorf("%q: missing %d", c.in, w)
			}
		}
	}
}

func TestValidateMCQ(t *testing.T) {
	q, errs := ValidateMCQ(MCQRow{Row: 2, SlNo: "8", Question: "Which two leaders were members of the Lal-Bal-Pal trio?",
		Options:       opts("Lala Lajpat Rai", "Gopal Krishna Gokhale", "Bipin Chandra Pal", "Dadabhai Naoroji"),
		CorrectAnswer: "1,3", Difficulty: "2", Marks: ""})
	if len(errs) > 0 || q.Type != "mcq_multi" || q.Marks != 1 || q.Difficulty != 2 {
		t.Fatalf("unexpected %+v %v", q, errs)
	}
	_, errs = ValidateMCQ(MCQRow{Row: 3, SlNo: "14", Question: "Q", Options: opts("a", "", "c"), CorrectAnswer: "5", Difficulty: "7", Marks: "-1"})
	if len(errs) < 4 {
		t.Fatalf("expected several errors, got %v", errs)
	}
	if errs[0].Text() == "" || errs[0].SlNo != "14" {
		t.Fatal("error text")
	}
}

func TestValidateDescriptive(t *testing.T) {
	q, errs := ValidateDescriptive(DescRow{Row: 2, Question: "Write a note on the Cellular Jail", Answer: "Built in Port Blair", Difficulty: "1"})
	if len(errs) > 0 || q.Marks != 5 {
		t.Fatalf("%+v %v", q, errs)
	}
	if got := SplitTags("savarkar; 1857;Savarkar ;"); len(got) != 2 {
		t.Fatalf("tags %v", got)
	}
}
