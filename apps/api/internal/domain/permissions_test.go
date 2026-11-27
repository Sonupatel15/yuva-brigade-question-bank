package domain

import "testing"

func TestManagerLimits(t *testing.T) {
	cases := []struct {
		perm Permission
		want bool
	}{
		{PermUsersDelete, false}, {PermUsersAssignStaff, false}, {PermSettingsManage, false},
		{PermPurge, false}, {PermUsersManage, true}, {PermAuditView, true}, {PermTemplatesManage, true},
	}
	for _, c := range cases {
		if got := Can(RoleManager, c.perm); got != c.want {
			t.Errorf("manager %s = %v, want %v", c.perm, got, c.want)
		}
	}
	if CanManageUserRole(RoleManager, RoleAdmin) || CanManageUserRole(RoleManager, RoleManager) {
		t.Error("manager must not manage admins or managers")
	}
	if !CanManageUserRole(RoleManager, RoleStudent) {
		t.Error("manager should manage students")
	}
	if Can(RoleStudent, PermQuestionsView) || Can(RoleSetter, PermTemplatesManage) {
		t.Error("unexpected permission")
	}
}
