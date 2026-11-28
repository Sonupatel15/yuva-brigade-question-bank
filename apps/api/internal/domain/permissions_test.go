package domain

import "testing"

func TestRetiredManager(t *testing.T) {
	const retired Role = "manager"
	if ValidRole(string(retired)) || len(Permissions(retired)) != 0 || CanManageUserRole(RoleAdmin, retired) {
		t.Fatal("retired role must not have permissions or be assignable")
	}
	if Can(RoleStudent, PermQuestionsView) || Can(RoleSetter, PermTemplatesManage) {
		t.Error("unexpected permission")
	}
}
