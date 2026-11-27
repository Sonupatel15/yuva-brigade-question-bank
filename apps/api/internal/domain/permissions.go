// Package domain holds entities, roles, permissions and pure business rules (no I/O).
package domain

// Role values stored in users.role. "guest" is used only in guest attempt tokens.
type Role string

const (
	RoleAdmin   Role = "admin"
	RoleManager Role = "manager"
	RoleSetter  Role = "setter"
	RoleStudent Role = "student"
	RoleGuest   Role = "guest"
)

// Permission is checked by middleware; handlers never compare role names (spec 10).
type Permission string

const (
	PermUsersManage        Permission = "users.manage"         // create, disable, reset (scope limited for managers)
	PermUsersDelete        Permission = "users.delete"         // soft delete / restore users
	PermUsersAssignStaff   Permission = "users.assign_staff"   // create admins/managers, change roles to them
	PermSettingsManage     Permission = "settings.manage"      // email senders, hashing flag, difficulty table
	PermTemplatesManage    Permission = "templates.manage"
	PermTemplatesView      Permission = "templates.view"
	PermQuestionsView      Permission = "questions.view"
	PermQuestionsEdit      Permission = "questions.edit"       // create, edit, import, soft delete, test tables
	PermQuestionsRestoreAll Permission = "questions.restore_all"
	PermTestDataReset      Permission = "testdata.reset"
	PermPurge              Permission = "data.purge"
	PermPapersCreate       Permission = "papers.create"
	PermPapersViewAll      Permission = "papers.view_all"
	PermRoomsManageAll     Permission = "rooms.manage_all"
	PermAuditView          Permission = "audit.view"
	PermTestsTake          Permission = "tests.take"
)

var rolePermissions = map[Role][]Permission{
	RoleAdmin: {
		PermUsersManage, PermUsersDelete, PermUsersAssignStaff, PermSettingsManage,
		PermTemplatesManage, PermTemplatesView, PermQuestionsView, PermQuestionsEdit,
		PermQuestionsRestoreAll, PermTestDataReset, PermPurge, PermPapersCreate,
		PermPapersViewAll, PermRoomsManageAll, PermAuditView, PermTestsTake,
	},
	RoleManager: {
		PermUsersManage, PermTemplatesManage, PermTemplatesView, PermQuestionsView,
		PermQuestionsEdit, PermQuestionsRestoreAll, PermTestDataReset, PermPapersCreate,
		PermPapersViewAll, PermRoomsManageAll, PermAuditView, PermTestsTake,
	},
	RoleSetter: {
		PermTemplatesView, PermQuestionsView, PermQuestionsEdit, PermPapersCreate, PermTestsTake,
	},
	RoleStudent: {PermTestsTake},
}

var permissionIndex = buildIndex()

func buildIndex() map[Role]map[Permission]bool {
	idx := make(map[Role]map[Permission]bool, len(rolePermissions))
	for role, perms := range rolePermissions {
		set := make(map[Permission]bool, len(perms))
		for _, p := range perms {
			set[p] = true
		}
		idx[role] = set
	}
	return idx
}

// Can reports whether a role holds a permission.
func Can(role Role, p Permission) bool { return permissionIndex[role][p] }

// Permissions lists the permissions of a role (sent to the web app in GET /me).
func Permissions(role Role) []Permission { return rolePermissions[role] }

// IsStaff reports whether the role may see answer keys and create papers.
func IsStaff(role Role) bool { return Can(role, PermPapersCreate) }

// CanManageUserRole reports whether an actor may create or modify users with the target role.
// Managers may only manage setters and students (spec 2.2, 10).
func CanManageUserRole(actor, target Role) bool {
	switch actor {
	case RoleAdmin:
		return target == RoleAdmin || target == RoleManager || target == RoleSetter || target == RoleStudent
	case RoleManager:
		return target == RoleSetter || target == RoleStudent
	default:
		return false
	}
}

// ValidRole reports whether a stored role value is known.
func ValidRole(r string) bool {
	switch Role(r) {
	case RoleAdmin, RoleManager, RoleSetter, RoleStudent:
		return true
	}
	return false
}
