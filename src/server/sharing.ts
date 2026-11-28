import { z } from "zod";
import { bool, duplicate, id, invalid, isUniqueViolation, json, notFound, parse, stmt, str } from "./core.ts";
import type { Actor, Context, Router, SqlValue } from "./core.ts";

export interface StaffAccess {
  canShare: boolean;
  canEdit: boolean;
  canGrade: boolean;
}

const target = `((sh.target_type = 'teacher' AND sh.target_id = ?) OR
  (sh.target_type = 'group' AND EXISTS (SELECT 1 FROM teacher_group_members m WHERE m.user_id = ? AND m.group_id = sh.target_id)))`;

export function sharedWhere(resource: string, idColumn: string, actor: Actor): { sql: string; args: SqlValue[] } {
  return {
    sql: `EXISTS (SELECT 1 FROM staff_shares sh WHERE sh.resource = ? AND sh.resource_id = ${idColumn} AND ${target})`,
    args: [resource, actor.userId, actor.userId],
  };
}

export async function staffAccess(c: Context, resource: string, resourceId: string, owner: string): Promise<StaffAccess | undefined> {
  if (c.actor.role === "admin" || (c.actor.userId && c.actor.userId === owner)) {
    return { canShare: true, canEdit: true, canGrade: resource === "rooms" };
  }
  if (c.actor.role !== "setter") return undefined;
  const rows = await c.db.query(`SELECT DISTINCT sh.permission FROM staff_shares sh
    WHERE sh.resource = ? AND sh.resource_id = ? AND ${target}`, resource, resourceId, c.actor.userId, c.actor.userId);
  if (rows.length === 0) return undefined;
  const permissions = rows.map((row) => str(row, "permission"));
  return { canShare: false, canEdit: permissions.includes("edit"), canGrade: permissions.includes("grade") };
}

async function directory(c: Context) {
  const admin = c.actor.role === "admin";
  const teachers = await c.db.query(`SELECT id, full_name FROM users WHERE deleted_at IS NULL AND role = 'setter'
    ${admin ? "" : "AND status = 'active'"} ORDER BY lower(full_name), id`);
  const groups = await c.db.query(admin
    ? `SELECT g.id, g.name, (SELECT json_group_array(m.user_id) FROM teacher_group_members m
      JOIN users u ON u.id = m.user_id WHERE m.group_id = g.id AND u.role = 'setter' AND u.deleted_at IS NULL) AS members
      FROM teacher_groups g ORDER BY lower(g.name)`
    : "SELECT id, name FROM teacher_groups ORDER BY lower(name)");
  return {
    teachers: teachers.map((row) => ({ id: str(row, "id"), name: str(row, "full_name") })),
    groups: groups.map((row) => ({ id: str(row, "id"), name: str(row, "name"), members: json<string[]>(row, "members", []) })),
  };
}

const groupSchema = z.object({
  name: z.string().trim().refine((value) => [...value].length > 0 && [...value].length <= 80, "Enter a group name of up to 80 characters"),
  members: z.array(z.string()).max(100, "Select at most 100 teachers").default([]),
});

async function saveGroup(c: Context) {
  const group = parse(groupSchema, await c.body());
  const existingId = c.param("id");
  const groupId = existingId || id();
  if (existingId && !await c.db.one("SELECT id FROM teacher_groups WHERE id = ?", groupId)) {
    throw notFound("Teacher group");
  }
  const changes = existingId
    ? [stmt("UPDATE teacher_groups SET name = ? WHERE id = ?", group.name, groupId), stmt("DELETE FROM teacher_group_members WHERE group_id = ?", groupId)]
    : [stmt("INSERT INTO teacher_groups(id, name) VALUES (?, ?)", groupId, group.name)];
  for (const userId of new Set(group.members)) {
    if (!await c.db.one("SELECT id FROM users WHERE id = ? AND role = 'setter' AND deleted_at IS NULL", userId)) {
      throw invalid("members", "Select existing teachers");
    }
    changes.push(stmt("INSERT INTO teacher_group_members(group_id, user_id) VALUES (?, ?)", groupId, userId));
  }
  changes.push(c.audit("teacher_groups.save", "teacher_group", groupId, null, group));
  try {
    await c.db.batch(...changes);
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate("A group with this name already exists");
    throw error;
  }
}

async function shareOwner(c: Context) {
  const resource = c.param("resource");
  const resourceId = c.param("id");
  if (resource !== "papers" && resource !== "rooms" && resource !== "templates") {
    throw invalid("resource", "Choose a paper, session, or template");
  }
  const column = resource === "templates" ? "(admin_created OR is_default)" : "0";
  const row = await c.db.one(`SELECT created_by, ${column} AS admin_created FROM ${resource} WHERE id = ? AND deleted_at IS NULL`, resourceId);
  if (!row || (c.actor.role !== "admin" && str(row, "created_by") !== c.actor.userId)) throw notFound("Shared resource");
  return { resource, resourceId, adminCreated: bool(row, "admin_created") };
}

const grants = z.object({ grants: z.array(z.object({
  targetType: z.enum(["teacher", "group"]),
  targetId: z.string().min(1),
  permission: z.enum(["view", "edit", "grade"]),
})).max(100, "Select at most 100 permission grants").default([]) });

async function saveShares(c: Context) {
  const { resource, resourceId, adminCreated } = await shareOwner(c);
  const input = parse(grants, await c.body()).grants;
  const changes = [stmt("DELETE FROM staff_shares WHERE resource = ? AND resource_id = ?", resource, resourceId)];
  for (const grant of input) {
    if (grant.permission === "edit" && resource === "templates" && adminCreated) {
      throw invalid("grants", "Administrator templates are read-only for teachers");
    }
    if (grant.permission === "grade" && resource !== "rooms") throw invalid("grants", "Grading access applies only to sessions");
    const sql = grant.targetType === "group" ? "SELECT id FROM teacher_groups WHERE id = ?"
      : "SELECT id FROM users WHERE id = ? AND role = 'setter' AND deleted_at IS NULL";
    if (!await c.db.one(sql, grant.targetId)) throw invalid("grants", "A teacher or group no longer exists");
    changes.push(stmt(`INSERT INTO staff_shares(resource, resource_id, target_type, target_id, permission)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, resource, resourceId, grant.targetType, grant.targetId, grant.permission));
  }
  changes.push(c.audit("staff_shares.save", resource, resourceId, null, input));
  await c.db.batch(...changes);
}

export function registerSharing(router: Router) {
  router.route("GET", "/api/v1/staff-directory", "staff", directory);
  router.route("POST", "/api/v1/teacher-groups", "admin", saveGroup);
  router.route("PUT", "/api/v1/teacher-groups/:id", "admin", saveGroup);
  router.route("GET", "/api/v1/staff-shares/:resource/:id", "staff", async (c) => {
    const { resource, resourceId } = await shareOwner(c);
    const rows = await c.db.query(`SELECT target_type, target_id, permission FROM staff_shares
      WHERE resource = ? AND resource_id = ? ORDER BY target_type, target_id, permission`, resource, resourceId);
    return rows.map((row) => ({ targetType: str(row, "target_type"), targetId: str(row, "target_id"), permission: str(row, "permission") }));
  });
  router.route("PUT", "/api/v1/staff-shares/:resource/:id", "staff", saveShares);
}
