package service

import (
	"context"
	"strings"
	"unicode/utf8"

	"qpp/api/internal/domain"
	"qpp/api/internal/platform"
	"qpp/api/internal/store"
)

type TeacherGroup struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Members []string `json:"members"`
}

type TeacherOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type TeacherDirectory struct {
	Teachers []TeacherOption `json:"teachers"`
	Groups   []TeacherGroup  `json:"groups"`
}

func (s *Service) StaffDirectory(ctx context.Context, a *Actor) (TeacherDirectory, error) {
	out := TeacherDirectory{Teachers: []TeacherOption{}, Groups: []TeacherGroup{}}
	teachers := "SELECT id, full_name FROM users WHERE deleted_at IS NULL AND role = 'setter'"
	if !a.Can(domain.PermUsersManage) {
		teachers += " AND status = 'active'"
	}
	rows, err := s.DB.Query(ctx, teachers+" ORDER BY lower(full_name), id")
	if err != nil {
		return out, err
	}
	for _, row := range rows {
		out.Teachers = append(out.Teachers, TeacherOption{ID: row.Str("id"), Name: row.Str("full_name")})
	}
	selectGroups := "SELECT id, name FROM teacher_groups ORDER BY lower(name)"
	if a.Can(domain.PermUsersManage) {
		selectGroups = `SELECT g.id, g.name, (SELECT json_group_array(m.user_id) FROM teacher_group_members m
			JOIN users u ON u.id = m.user_id WHERE m.group_id = g.id AND u.role = 'setter' AND u.deleted_at IS NULL) AS members
			FROM teacher_groups g ORDER BY lower(g.name)`
	}
	groups, err := s.DB.Query(ctx, selectGroups)
	if err != nil {
		return out, err
	}
	for _, row := range groups {
		group := TeacherGroup{ID: row.Str("id"), Name: row.Str("name"), Members: []string{}}
		if a.Can(domain.PermUsersManage) {
			if err := row.JSON("members", &group.Members); err != nil {
				return out, err
			}
		}
		out.Groups = append(out.Groups, group)
	}
	return out, nil
}

func (s *Service) SaveTeacherGroup(ctx context.Context, a *Actor, id string, in TeacherGroup) error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 80 {
		return domain.ErrInvalid("name", "Enter a group name of up to 80 characters")
	}
	if len(in.Members) > 100 {
		return domain.ErrInvalid("members", "Select at most 100 teachers")
	}
	var changes []store.Stmt
	if id == "" {
		id = platform.NewID()
		changes = append(changes, store.S("INSERT INTO teacher_groups(id, name) VALUES (?, ?)", id, in.Name))
	} else {
		r, err := s.DB.One(ctx, "SELECT id FROM teacher_groups WHERE id = ?", id)
		if err != nil {
			return err
		}
		if r == nil {
			return domain.ErrNotFound("Teacher group")
		}
		changes = append(changes, store.S("UPDATE teacher_groups SET name = ? WHERE id = ?", in.Name, id),
			store.S("DELETE FROM teacher_group_members WHERE group_id = ?", id))
	}
	seen := map[string]bool{}
	for _, userID := range in.Members {
		if seen[userID] {
			continue
		}
		seen[userID] = true
		r, err := s.DB.One(ctx, "SELECT id FROM users WHERE id = ? AND role = 'setter' AND deleted_at IS NULL", userID)
		if err != nil {
			return err
		}
		if r == nil {
			return domain.ErrInvalid("members", "Select existing teachers")
		}
		changes = append(changes, store.S("INSERT INTO teacher_group_members(group_id, user_id) VALUES (?, ?)", id, userID))
	}
	changes = append(changes, s.audit(a, "teacher_groups.save", "teacher_group", id, nil, in))
	if err := s.DB.Batch(ctx, changes...); store.IsUniqueViolation(err) {
		return domain.ErrDuplicate("A group with this name already exists")
	} else {
		return err
	}
}

type ShareGrant struct {
	TargetType string `json:"targetType"`
	TargetID   string `json:"targetId"`
	Permission string `json:"permission"`
}

type StaffAccess struct {
	CanShare bool `json:"canShare"`
	CanEdit  bool `json:"canEdit"`
	CanGrade bool `json:"canGrade"`
}

// shareTargetSQL uses the principal for direct and group grants. The caller must enforce the staff role.
const shareTargetSQL = `((sh.target_type = 'teacher' AND sh.target_id = ?) OR
	(sh.target_type = 'group' AND EXISTS (SELECT 1 FROM teacher_group_members m WHERE m.user_id = ? AND m.group_id = sh.target_id)))`

func sharedWhere(resource, idColumn string, a *Actor) (string, []any) {
	return `EXISTS (SELECT 1 FROM staff_shares sh WHERE sh.resource = ? AND sh.resource_id = ` + idColumn + ` AND ` + shareTargetSQL + `)`,
		[]any{resource, a.UserID, a.UserID}
}

func (s *Service) staffAccess(ctx context.Context, a *Actor, resource, id, owner string) (StaffAccess, bool, error) {
	if a.Role == domain.RoleAdmin || a.UserID == owner {
		return StaffAccess{CanShare: true, CanEdit: true, CanGrade: resource == "rooms"}, true, nil
	}
	if a.Role != domain.RoleSetter {
		return StaffAccess{}, false, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT sh.permission FROM staff_shares sh
		WHERE sh.resource = ? AND sh.resource_id = ? AND `+shareTargetSQL, resource, id, a.UserID, a.UserID)
	if err != nil {
		return StaffAccess{}, false, err
	}
	var access StaffAccess
	for _, row := range rows {
		switch row.Str("permission") {
		case "edit":
			access.CanEdit = true
		case "grade":
			access.CanGrade = true
		}
	}
	return access, len(rows) != 0, nil
}

func (s *Service) shareOwner(ctx context.Context, a *Actor, resource, id string) (string, error) {
	switch resource {
	case "papers", "rooms", "templates":
	default:
		return "", domain.ErrInvalid("resource", "Choose a paper, session, or template")
	}
	column := "0 AS admin_created"
	if resource == "templates" {
		column = "(x.admin_created OR x.is_default) AS admin_created"
	}
	r, err := s.DB.One(ctx, `SELECT x.created_by, `+column+` FROM `+resource+` x WHERE x.id = ? AND x.deleted_at IS NULL`, id)
	if err != nil {
		return "", err
	}
	if r == nil || (a.Role != domain.RoleAdmin && r.Str("created_by") != a.UserID) {
		return "", domain.ErrNotFound("Shared resource")
	}
	if r.Bool("admin_created") {
		return string(domain.RoleAdmin), nil
	}
	return string(domain.RoleSetter), nil
}

func (s *Service) ListShares(ctx context.Context, a *Actor, resource, id string) ([]ShareGrant, error) {
	if _, err := s.shareOwner(ctx, a, resource, id); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, "SELECT target_type, target_id, permission FROM staff_shares WHERE resource = ? AND resource_id = ? ORDER BY target_type, target_id, permission", resource, id)
	if err != nil {
		return nil, err
	}
	out := []ShareGrant{}
	for _, row := range rows {
		out = append(out, ShareGrant{TargetType: row.Str("target_type"), TargetID: row.Str("target_id"), Permission: row.Str("permission")})
	}
	return out, nil
}

func (s *Service) SaveShares(ctx context.Context, a *Actor, resource, id string, grants []ShareGrant) error {
	ownerRole, err := s.shareOwner(ctx, a, resource, id)
	if err != nil {
		return err
	}
	if len(grants) > 100 {
		return domain.ErrInvalid("grants", "Select at most 100 permission grants")
	}
	changes := []store.Stmt{store.S("DELETE FROM staff_shares WHERE resource = ? AND resource_id = ?", resource, id)}
	for _, grant := range grants {
		switch grant.Permission {
		case "view":
		case "edit":
			if resource == "templates" && ownerRole != string(domain.RoleSetter) {
				return domain.ErrInvalid("grants", "Administrator templates are read-only for teachers")
			}
		case "grade":
			if resource != "rooms" {
				return domain.ErrInvalid("grants", "Grading access applies only to sessions")
			}
		default:
			return domain.ErrInvalid("grants", "Choose View, Edit, or Grade")
		}
		var check string
		switch grant.TargetType {
		case "group":
			check = "SELECT id FROM teacher_groups WHERE id = ?"
		case "teacher":
			check = "SELECT id FROM users WHERE id = ? AND role = 'setter' AND deleted_at IS NULL"
		default:
			return domain.ErrInvalid("grants", "Share with a teacher or group")
		}
		r, err := s.DB.One(ctx, check, grant.TargetID)
		if err != nil {
			return err
		}
		if r == nil {
			return domain.ErrInvalid("grants", "A teacher or group no longer exists")
		}
		changes = append(changes, store.S(`INSERT INTO staff_shares(resource, resource_id, target_type, target_id, permission)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, resource, id, grant.TargetType, grant.TargetID, grant.Permission))
	}
	changes = append(changes, s.audit(a, "staff_shares.save", resource, id, nil, grants))
	return s.DB.Batch(ctx, changes...)
}
