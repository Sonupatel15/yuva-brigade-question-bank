package httpapi_test

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"qpp/api/internal/service"
)

type fixture struct {
	MCQ         []map[string]any `json:"mcq"`
	Descriptive []map[string]any `json:"descriptive"`
}

func loadFixture(t *testing.T, name string) fixture {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	var f fixture
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// importAll sends a workbook in chunks of at most 100 rows, then commits (IMP-02).
func importAll(t *testing.T, c *client, name, sha string, f fixture) ([]service.ImportRowResult, service.ImportBatchView) {
	var created service.CreateImportResult
	c.must("POST", "/api/v1/imports", map[string]any{"fileName": name, "fileSha256": sha, "totalRows": len(f.MCQ) + len(f.Descriptive)}, &created)
	var chunks []map[string]any
	for i := 0; i < len(f.MCQ); i += 100 {
		chunks = append(chunks, map[string]any{"mcq": f.MCQ[i:min(i+100, len(f.MCQ))]})
	}
	for i := 0; i < len(f.Descriptive); i += 100 {
		chunks = append(chunks, map[string]any{"descriptive": f.Descriptive[i:min(i+100, len(f.Descriptive))]})
	}
	var all []service.ImportRowResult
	for _, ch := range chunks {
		var res []service.ImportRowResult
		c.must("POST", "/api/v1/imports/"+created.Batch.ID+"/rows", ch, &res)
		all = append(all, res...)
	}
	var batch service.ImportBatchView
	for i, ch := range chunks {
		if i == len(chunks)-1 {
			ch["final"] = true
		}
		c.must("POST", "/api/v1/imports/"+created.Batch.ID+"/commit", ch, &batch)
	}
	return all, batch
}

func TestSampleWorkbooks(t *testing.T) {
	e := setup(t)
	admin := e.adminClient()
	bank := loadFixture(t, "sample_bank.json")
	res, batch := importAll(t, admin, "sample_question_bank_indian_history.xlsx", strings.Repeat("b", 64), bank)
	for _, r := range res {
		if r.Status != "new" {
			t.Fatalf("sample bank row %s/%d: %s %v", r.Sheet, r.Row, r.Status, r.Errors)
		}
	}
	if batch.InsertedRows != 120 {
		t.Fatalf("expected 120 inserted, got %d", batch.InsertedRows)
	}
	var tax service.Taxonomy
	admin.must("GET", "/api/v1/taxonomy", nil, &tax)
	if tax.Untagged != 7 {
		t.Fatalf("expected 7 untagged questions, got %d", tax.Untagged)
	}
	var filtered service.Page[service.QuestionView]
	topics := tax.Topics[:2]
	admin.must("GET", "/api/v1/questions?subject=missing,"+tax.Subjects[0].ID+"&topic="+topics[0].ID+","+topics[1].ID+"&limit=100", nil, &filtered)
	if len(filtered.Items) != topics[0].Count+topics[1].Count {
		t.Fatalf("multi-topic selection returned %d questions; want %d", len(filtered.Items), topics[0].Count+topics[1].Count)
	}

	// Every row of the duplicates workbook must produce its Expected Result (Appendix B step 7).
	dup := loadFixture(t, "duplicates_test.json")
	var created service.CreateImportResult
	admin.must("POST", "/api/v1/imports", map[string]any{"fileName": "dups.xlsx", "fileSha256": strings.Repeat("c", 64), "totalRows": 13}, &created)
	var got []service.ImportRowResult
	admin.must("POST", "/api/v1/imports/"+created.Batch.ID+"/rows", map[string]any{"mcq": dup.MCQ, "descriptive": dup.Descriptive}, &got)
	expected := map[string]string{}
	for _, r := range dup.MCQ {
		expected["mcq:"+r["slNo"].(string)] = r["expected"].(string)
	}
	for _, r := range dup.Descriptive {
		expected["descriptive:"+r["slNo"].(string)] = r["expected"].(string)
	}
	if len(got) != 13 {
		t.Fatalf("expected 13 results, got %d", len(got))
	}
	for _, r := range got {
		if want := expected[r.Sheet+":"+r.SlNo]; r.Status != want {
			t.Errorf("%s Sl No %s: got %s, want %s (%v)", r.Sheet, r.SlNo, r.Status, want, r.Errors)
		}
	}

	// Appendix B step 12: mixed paper, 40 MCQs + 5 descriptive at level 3, two sets.
	var page service.Page[service.QuestionView]
	admin.must("GET", "/api/v1/questions?type=mcq&difficulty=3&limit=2", nil, &page)
	gen := map[string]any{"selectionMode": "mixed", "pinnedQuestionIds": []string{page.Items[0].ID, page.Items[1].ID}, "mcqCount": 40,
		"descriptiveCount": 5, "level": 3, "sets": 2, "shuffleOptions": true, "details": map[string]any{"title": "Indian History Mid-term"}}
	var paper service.PaperView
	admin.must("POST", "/api/v1/papers", gen, &paper)
	if paper.MCQCount != 40 || paper.DescriptiveCount != 5 {
		t.Fatalf("counts %d %d", paper.MCQCount, paper.DescriptiveCount)
	}
	perDiff := map[int]int{}
	for _, it := range paper.Items {
		if it.Section == "mcq" {
			perDiff[it.Difficulty]++
		}
	}
	// Level 3 targets 4, 8, 16, 8, 4; only 2 level-5 MCQs exist, so 2 are borrowed from level 4 (right-then-left rule).
	if perDiff[5] != 2 || perDiff[4] != 10 || perDiff[3] != 16 || perDiff[2] != 8 || perDiff[1] != 4 {
		t.Fatalf("difficulty mix %v, notes %v", perDiff, paper.GenerationNotes)
	}
	if len(paper.GenerationNotes) == 0 || !strings.Contains(paper.GenerationNotes[0], "level-5") {
		t.Fatalf("expected a substitution note, got %v", paper.GenerationNotes)
	}
	// Same seed and config reproduce the same paper (GEN-08).
	gen["seed"] = paper.Seed
	var again service.PaperView
	admin.must("POST", "/api/v1/papers", gen, &again)
	for i := range paper.Items {
		if paper.Items[i].QuestionID != again.Items[i].QuestionID {
			t.Fatal("same seed must reproduce the same selection")
		}
	}
	if code := admin.do("GET", "/api/v1/test-data/mcq", nil, nil); code != 404 {
		t.Fatalf("retired Test Data endpoint returned %d", code)
	}
}
