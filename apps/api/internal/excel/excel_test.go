package excel

import "testing"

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
		Options: opts("Lala Lajpat Rai", "Gopal Krishna Gokhale", "Bipin Chandra Pal", "Dadabhai Naoroji"),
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
