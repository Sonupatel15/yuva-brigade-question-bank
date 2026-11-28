import { useAuth } from "./auth";
import type { StaffAccess } from "./types";

type Resource = StaffAccess & { createdBy: string };
type ResourceKind = "papers" | "rooms";

export function resourceActions(resource: StaffAccess, kind: ResourceKind, isLegacyManager: boolean) {
  // Schema 5 authorizes staff by ownership or a global permission and sends no flags.
  const legacy = resource.canEdit === undefined && resource.canShare === undefined && resource.canGrade === undefined && isLegacyManager;
  return {
    canEdit: resource.canEdit ?? legacy,
    canDelete: resource.canShare ?? legacy,
    canGrade: kind === "rooms" && (resource.canGrade ?? legacy),
  };
}

export function useResourceActions(kind: ResourceKind) {
  const { user, can, isStaff } = useAuth();
  const manageAll = can(kind === "papers" ? "papers.view_all" : "rooms.manage_all");
  return (resource: Resource) => resourceActions(resource, kind, isStaff && (manageAll || user?.id === resource.createdBy));
}
