/**
 * Organization role keys. Must match the system roles seeded by
 * supabase/migrations/20261127000100_identity_core.sql (verified by a DB test).
 * "Superadmin" is a platform role (public.platform_admins), not an org role.
 */
export const ROLE_KEYS = ['owner', 'admin', 'manager', 'sales_agent', 'viewer'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLE_RANKS: Record<RoleKey, number> = {
  owner: 100,
  admin: 80,
  manager: 60,
  sales_agent: 40,
  viewer: 20,
};

export const ROLE_LABELS: Record<RoleKey, string> = {
  owner: 'Owner',
  admin: 'Admin',
  manager: 'Manager',
  sales_agent: 'Sales agent',
  viewer: 'Viewer',
};

/** Permission keys (must match DB seed; verified by a DB test). */
export const PERMISSION_KEYS = [
  'org.read',
  'org.update',
  'org.delete',
  'members.read',
  'members.invite',
  'members.update_role',
  'members.remove',
  'audit.read',
  'billing.read',
  'billing.manage',
  'leads.read',
  'leads.view_all',
  'leads.write',
  'leads.assign',
  'leads.delete',
  'leads.import_export',
  'crm.configure',
  'agents.read',
  'agents.manage',
  'agents.publish',
  'integrations.read',
  'integrations.manage',
  'calls.read',
  'calls.make',
  'campaigns.manage',
  'workflows.manage',
  'appointments.manage',
  'calendars.manage',
  'compliance.manage',
  'messages.read',
  'messages.send',
  'api_keys.manage',
  'websites.read',
  'websites.manage',
  'reports.read',
  'support.manage',
] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** Mirrors app.can_assign_role in SQL — used for UI affordances only. */
export function canAssignRole(actorRole: RoleKey, targetRole: RoleKey): boolean {
  const actor = ROLE_RANKS[actorRole];
  const target = ROLE_RANKS[targetRole];
  return actor === 100 || (target < 100 && target <= actor);
}

/** Mirrors app.can_manage_member in SQL — used for UI affordances only. */
export function canManageMember(actorRole: RoleKey, memberRole: RoleKey): boolean {
  const actor = ROLE_RANKS[actorRole];
  return actor === 100 || ROLE_RANKS[memberRole] < actor;
}
