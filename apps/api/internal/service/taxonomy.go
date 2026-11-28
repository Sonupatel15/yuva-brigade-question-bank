package service

import (
	"context"
	"strings"

	"qpp/api/internal/domain"
	"qpp/api/internal/excel"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

// TaxonomyItem is a subject, topic or tag.
type TaxonomyItem struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	SubjectID *string `json:"subjectId,omitempty"`
	Count     int     `json:"questionCount"`
}

// Taxonomy is the full list used by filters (cached by the browser with ETags).
type Taxonomy struct {
	Subjects []TaxonomyItem `json:"subjects"`
	Topics   []TaxonomyItem `json:"topics"`
	Tags     []TaxonomyItem `json:"tags"`
	Untagged int            `json:"untaggedCount"`
}

// ListTaxonomy returns subjects, topics and tags with active question counts.
func (s *Service) ListTaxonomy(ctx context.Context) (Taxonomy, error) {
	t := Taxonomy{Subjects: []TaxonomyItem{}, Topics: []TaxonomyItem{}, Tags: []TaxonomyItem{}}
	rows, err := s.DB.Query(ctx, `SELECT s.id, s.name, (SELECT COUNT(*) FROM question_subjects x JOIN questions q ON q.id = x.question_id WHERE x.subject_id = s.id AND q.deleted_at IS NULL) AS n
		FROM subjects s WHERE s.deleted_at IS NULL ORDER BY lower(s.name)`)
	if err != nil {
		return t, err
	}
	for _, r := range rows {
		t.Subjects = append(t.Subjects, TaxonomyItem{ID: r.Str("id"), Name: r.Str("name"), Count: r.Int("n")})
	}
	rows, err = s.DB.Query(ctx, `SELECT tp.id, tp.name, tp.subject_id, (SELECT COUNT(*) FROM question_topics x JOIN questions q ON q.id = x.question_id WHERE x.topic_id = tp.id AND q.deleted_at IS NULL) AS n
		FROM topics tp WHERE tp.deleted_at IS NULL ORDER BY lower(tp.name)`)
	if err != nil {
		return t, err
	}
	for _, r := range rows {
		t.Topics = append(t.Topics, TaxonomyItem{ID: r.Str("id"), Name: r.Str("name"), SubjectID: r.NStr("subject_id"), Count: r.Int("n")})
	}
	rows, err = s.DB.Query(ctx, `SELECT tg.id, tg.name, (SELECT COUNT(*) FROM question_tags qt JOIN questions q ON q.id = qt.question_id
		WHERE qt.tag_id = tg.id AND q.deleted_at IS NULL) AS n FROM tags tg WHERE tg.deleted_at IS NULL ORDER BY lower(tg.name)`)
	if err != nil {
		return t, err
	}
	for _, r := range rows {
		t.Tags = append(t.Tags, TaxonomyItem{ID: r.Str("id"), Name: r.Str("name"), Count: r.Int("n")})
	}
	r, err := s.DB.One(ctx, `SELECT COUNT(*) AS n FROM questions WHERE deleted_at IS NULL AND subject_id IS NULL AND topic_id IS NULL AND has_tags = 0`)
	if err == nil && r != nil {
		t.Untagged = r.Int("n")
	}
	return t, err
}

// CreateTaxonomyInput creates a subject, topic or tag.
type CreateTaxonomyInput struct {
	Name      string `json:"name"`
	SubjectID string `json:"subjectId"`
}

// CreateTaxonomy creates a subject, topic or tag by kind.
func (s *Service) CreateTaxonomy(ctx context.Context, a *Actor, kind string, in CreateTaxonomyInput) (TaxonomyItem, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 80 {
		return TaxonomyItem{}, domain.ErrInvalid("name", "Name is required (up to 80 characters)")
	}
	tx := newTaxResolver(s, a)
	var id string
	var err error
	switch kind {
	case "subjects":
		var p *string
		p, err = tx.subject(ctx, name)
		if p != nil {
			id = *p
		}
	case "topics":
		var subj *string
		if in.SubjectID != "" {
			subj = &in.SubjectID
		}
		var p *string
		p, err = tx.topic(ctx, subj, name)
		if p != nil {
			id = *p
		}
	case "tags":
		var ids []string
		ids, err = tx.tags(ctx, []string{name})
		if len(ids) > 0 {
			id = ids[0]
		}
	default:
		return TaxonomyItem{}, domain.ErrNotFound("Taxonomy kind")
	}
	if err != nil {
		return TaxonomyItem{}, err
	}
	return TaxonomyItem{ID: id, Name: name}, nil
}

// taxResolver finds or creates subjects, topics and tags by name (QB-13), caching per request.
type taxResolver struct {
	s        *Service
	a        *Actor
	subjects map[string]string
	topics   map[string]string
	tagIDs   map[string]string
}

func newTaxResolver(s *Service, a *Actor) *taxResolver {
	return &taxResolver{s: s, a: a, subjects: map[string]string{}, topics: map[string]string{}, tagIDs: map[string]string{}}
}

func (t *taxResolver) classifications(ctx context.Context, subjects, topics string) ([]string, []string, error) {
	var ss, ts []string
	for _, name := range excel.SplitClassifications(subjects) {
		id, err := t.subject(ctx, name)
		if err != nil {
			return nil, nil, err
		}
		if id == nil {
			return nil, nil, domain.ErrInvalid("subject", "Subject could not be resolved")
		}
		ss = append(ss, *id)
	}
	for _, entry := range excel.SplitClassifications(topics) {
		var parent *string
		name := entry
		if prefix, topic, ok := strings.Cut(entry, ">"); ok {
			var err error
			parent, err = t.subject(ctx, prefix)
			if err != nil {
				return nil, nil, err
			}
			name = topic
		} else if len(ss) == 1 {
			parent = &ss[0]
		}
		id, err := t.topic(ctx, parent, name)
		if err != nil {
			return nil, nil, err
		}
		if id == nil {
			return nil, nil, domain.ErrInvalid("topic", "Topic could not be resolved")
		}
		ts = append(ts, *id)
	}
	return ss, ts, nil
}

func (t *taxResolver) subject(ctx context.Context, name string) (*string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, nil
	}
	key := strings.ToLower(name)
	if id, ok := t.subjects[key]; ok {
		return &id, nil
	}
	find := func() (store.Row, error) {
		return t.s.DB.One(ctx, "SELECT id FROM subjects WHERE lower(name) = lower(?) AND deleted_at IS NULL", name)
	}
	r, err := find()
	if err != nil {
		return nil, err
	}
	if r == nil {
		now := t.s.nowS()
		if _, err := t.s.DB.Exec(ctx, `INSERT INTO subjects(id, name, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
			platform.NewID(), name, now, nullIfEmpty(t.a.UserID), now); err != nil {
			return nil, err
		}
		if r, err = find(); err != nil || r == nil {
			return nil, err
		}
	}
	id := r.Str("id")
	t.subjects[key] = id
	return &id, nil
}

func (t *taxResolver) topic(ctx context.Context, subjectID *string, name string) (*string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, nil
	}
	sid := ""
	if subjectID != nil {
		sid = *subjectID
	}
	key := sid + "|" + strings.ToLower(name)
	if id, ok := t.topics[key]; ok {
		return &id, nil
	}
	find := func() (store.Row, error) {
		return t.s.DB.One(ctx, "SELECT id FROM topics WHERE COALESCE(subject_id,'') = ? AND lower(name) = lower(?) AND deleted_at IS NULL", sid, name)
	}
	r, err := find()
	if err != nil {
		return nil, err
	}
	if r == nil {
		now := t.s.nowS()
		if _, err := t.s.DB.Exec(ctx, `INSERT INTO topics(id, subject_id, name, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
			platform.NewID(), subjectID, name, now, nullIfEmpty(t.a.UserID), now); err != nil {
			return nil, err
		}
		if r, err = find(); err != nil || r == nil {
			return nil, err
		}
	}
	id := r.Str("id")
	t.topics[key] = id
	return &id, nil
}

func (t *taxResolver) tags(ctx context.Context, names []string) ([]string, error) {
	var out []string
	for _, n := range names {
		n = strings.TrimSpace(n)
		if n == "" {
			continue
		}
		key := strings.ToLower(n)
		if id, ok := t.tagIDs[key]; ok {
			out = append(out, id)
			continue
		}
		find := func() (store.Row, error) {
			return t.s.DB.One(ctx, "SELECT id FROM tags WHERE lower(name) = lower(?) AND deleted_at IS NULL", n)
		}
		r, err := find()
		if err != nil {
			return nil, err
		}
		if r == nil {
			if _, err := t.s.DB.Exec(ctx, `INSERT INTO tags(id, name, created_at, created_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
				platform.NewID(), n, t.s.nowS(), nullIfEmpty(t.a.UserID)); err != nil {
				return nil, err
			}
			if r, err = find(); err != nil || r == nil {
				return nil, err
			}
		}
		t.tagIDs[key] = r.Str("id")
		out = append(out, r.Str("id"))
	}
	return out, nil
}
