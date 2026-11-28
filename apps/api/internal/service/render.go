package service

import (
	"context"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// RenderModel is the single source for DOCX, print/PDF and ZIP built in the browser (spec 19.1).
// For kind=question_paper the answer, explanation and notes are omitted on the server.
type RenderModel struct {
	Kind     string          `json:"kind"`
	SetCode  string          `json:"setCode"`
	PublicID string          `json:"publicId"`
	Template RenderTemplate  `json:"template"`
	Paper    RenderPaper     `json:"paper"`
	Sections []RenderSection `json:"sections"`
}

// RenderTemplate carries branding.
type RenderTemplate struct {
	Logos           []RenderLogo `json:"logos"`
	LogoScale       int          `json:"logoScale,omitempty"`
	Institution     string       `json:"institution"`
	Address         string       `json:"address"`
	HeaderLines     []string     `json:"headerLines"`
	Instructions    string       `json:"instructions"`
	Footer          string       `json:"footer"`
	PageNumbers     bool         `json:"pageNumbers"`
	PageSize        string       `json:"pageSize"`
	FontSize        int          `json:"fontSize"`
	OptionLayout    string       `json:"optionLayout"`
	ShowMarks       bool         `json:"showMarks"`
	CandidateFields []string     `json:"candidateFields"`
}

// RenderLogo points to an authorised logo URL.
type RenderLogo struct {
	URL      string `json:"url"`
	Position string `json:"position"`
}

// RenderPaper is the paper header data.
type RenderPaper struct {
	Title           string  `json:"title"`
	Exam            string  `json:"exam"`
	Class           string  `json:"class"`
	Subject         string  `json:"subject"`
	Date            string  `json:"date"`
	DurationMinutes int     `json:"durationMinutes"`
	TotalMarks      float64 `json:"totalMarks"`
	Instructions    string  `json:"instructions"`
}

// RenderSection is Section A (MCQ) or Section B (descriptive).
type RenderSection struct {
	Key          string       `json:"key"`
	Title        string       `json:"title"`
	Instructions string       `json:"instructions"`
	TotalMarks   float64      `json:"totalMarks"`
	Items        []RenderItem `json:"items"`
}

// RenderItem is one numbered question.
type RenderItem struct {
	Number       int            `json:"number"`
	Text         string         `json:"text"`
	Marks        float64        `json:"marks"`
	NegativeMark float64        `json:"negativeMark,omitempty"`
	Multi        bool           `json:"multi,omitempty"`
	Options      []RenderOption `json:"options,omitempty"`
	AnswerLines  int            `json:"answerLines,omitempty"`
	Answer       *RenderAnswer  `json:"answer,omitempty"`
}

// RenderOption is a labelled option.
type RenderOption struct {
	Label string `json:"label"`
	Text  string `json:"text"`
}

// RenderAnswer appears only in answer keys.
type RenderAnswer struct {
	Labels      []string `json:"labels,omitempty"`
	Text        string   `json:"text"`
	Explanation string   `json:"explanation,omitempty"`
	Notes       string   `json:"notes,omitempty"`
}

var labels = []string{"A", "B", "C", "D", "E", "F"}

// BuildRenderModel returns the model for one set and kind. Only staff with access reach here.
func (s *Service) BuildRenderModel(ctx context.Context, a *Actor, paperID, setCode, kind string) (*RenderModel, error) {
	if kind != "question_paper" && kind != "answer_key" {
		return nil, domain.ErrInvalid("kind", "kind must be question_paper or answer_key")
	}
	p, err := s.loadPaper(ctx, a, paperID)
	if err != nil {
		return nil, err
	}
	if setCode == "" {
		setCode = "A"
	}
	sr, err := s.DB.One(ctx, "SELECT order_json FROM paper_sets WHERE paper_id = ? AND set_code = ?", paperID, setCode)
	if err != nil {
		return nil, err
	}
	if sr == nil {
		return nil, domain.ErrNotFound("Set")
	}
	var order setOrder
	_ = sr.JSON("order_json", &order)
	items, err := s.paperItems(ctx, paperID)
	if err != nil {
		return nil, err
	}
	byID := map[string]PaperItem{}
	for _, it := range items {
		byID[it.ID] = it
	}
	tplRow, err := s.loadTemplate(ctx, p.TemplateID)
	if err != nil {
		return nil, err
	}
	tpl := templateFromRow(tplRow)
	st := tpl.Settings
	m := &RenderModel{Kind: kind, SetCode: setCode, PublicID: p.PublicID,
		Template: RenderTemplate{Institution: st.Institution, Address: st.Address, HeaderLines: st.HeaderLines, Instructions: st.Instructions,
			Footer: st.Footer, PageNumbers: st.PageNumbers, PageSize: st.PageSize, FontSize: st.FontSize, OptionLayout: st.OptionLayout,
			ShowMarks: st.ShowMarks, CandidateFields: st.CandidateFields, Logos: []RenderLogo{}, LogoScale: st.LogoScale},
		Paper: RenderPaper{Title: p.Details.Title, Exam: p.Details.ExamName, Class: p.Details.ClassName, Subject: p.Details.Subject,
			Date: p.Details.Date, DurationMinutes: p.Details.DurationMinutes, TotalMarks: p.TotalMarks, Instructions: p.Details.Instructions},
		Sections: []RenderSection{}}
	if tpl.HasLogo["left"] {
		m.Template.Logos = append(m.Template.Logos, RenderLogo{URL: "/api/v1/templates/" + tpl.ID + "/logo/left", Position: st.LogoLeftPosition})
	}
	if tpl.HasLogo["right"] {
		m.Template.Logos = append(m.Template.Logos, RenderLogo{URL: "/api/v1/templates/" + tpl.ID + "/logo/right", Position: st.LogoRightPosition})
	}
	key := kind == "answer_key"
	number := 0
	build := func(sectionKey, title, instr string, ids []string) {
		sec := RenderSection{Key: sectionKey, Title: title, Instructions: instr, Items: []RenderItem{}}
		for _, id := range ids {
			it, ok := byID[id]
			if !ok {
				continue
			}
			number++
			ri := RenderItem{Number: number, Text: it.Stem, Marks: it.Marks, NegativeMark: it.NegativeMark, Multi: it.Type == domain.TypeMCQMulti}
			sec.TotalMarks += it.Marks
			if it.Section == "mcq" {
				perm := order.Options[id]
				if len(perm) != len(it.Options) {
					perm = identity(len(it.Options))
				}
				var ans RenderAnswer
				var texts []string
				for pos, orig := range perm {
					ri.Options = append(ri.Options, RenderOption{Label: labels[pos], Text: it.Options[orig].Text})
					if it.Options[orig].Correct {
						ans.Labels = append(ans.Labels, labels[pos])
						texts = append(texts, labels[pos]+". "+it.Options[orig].Text)
					}
				}
				if key {
					ans.Text = strings.Join(texts, "; ")
					if st.ShowExplanationsInKey {
						ans.Explanation = it.Explanation
					}
					if st.ShowNotesInKey {
						ans.Notes = it.Notes
					}
					ri.Answer = &ans
				}
			} else {
				ri.AnswerLines = it.AnswerLines
				if key {
					ri.Answer = &RenderAnswer{Text: it.ModelAnswer}
					if st.ShowExplanationsInKey {
						ri.Answer.Explanation = it.Explanation
					}
					if st.ShowNotesInKey {
						ri.Answer.Notes = it.Notes
					}
				}
			}
			sec.Items = append(sec.Items, ri)
		}
		sec.TotalMarks = domain.Round2(sec.TotalMarks)
		if len(sec.Items) > 0 {
			for _, item := range sec.Items {
				if item.NegativeMark > 0 {
					sec.Instructions = strings.TrimSpace(sec.Instructions + "\nWrong answers lose the amount shown. Unanswered questions lose no marks.")
					break
				}
			}
			m.Sections = append(m.Sections, sec)
		}
	}
	hasA := len(order.MCQ) > 0
	bTitle := "Section B - Descriptive Questions"
	if !hasA {
		bTitle = "Section A - Descriptive Questions"
	}
	build("mcq", "Section A - Multiple Choice", st.SectionAInstructions, order.MCQ)
	build("descriptive", bTitle, st.SectionBInstructions, order.Descriptive)
	return m, nil
}

func identity(n int) []int {
	p := make([]int, n)
	for i := range p {
		p[i] = i
	}
	return p
}

// ExportInput records a browser download (EXP-08).
type ExportInput struct {
	SetCode string `json:"setCode"`
	Kind    string `json:"kind"`   // question_paper | answer_key | bundle
	Format  string `json:"format"` // docx | pdf | zip
}

// RecordExport writes the exports row and the audit entry in one batch.
func (s *Service) RecordExport(ctx context.Context, a *Actor, paperID string, in ExportInput) error {
	if _, err := s.loadPaper(ctx, a, paperID); err != nil {
		return err
	}
	switch in.Kind {
	case "question_paper", "answer_key", "bundle":
	default:
		return domain.ErrInvalid("kind", "Unknown export kind")
	}
	switch in.Format {
	case "docx", "pdf", "zip":
	default:
		return domain.ErrInvalid("format", "Unknown export format")
	}
	if in.SetCode == "" {
		in.SetCode = "A"
	}
	id := platform.NewID()
	return s.DB.Batch(ctx, store.S("INSERT INTO exports(id, paper_id, set_code, kind, format, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
		id, paperID, in.SetCode, in.Kind, in.Format, s.nowS(), a.UserID), s.audit(a, "papers.export", "paper", paperID, nil, in))
}
