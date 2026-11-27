import type {
  AuditLogDTO,
  InvitationDTO,
  MemberDTO,
  MembershipDTO,
  OrganizationDTO,
  PermissionKey,
  ProfileDTO,
  RoleKey,
} from '@voxlead/shared-types';

export function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  status: OrganizationDTO['status'];
  account_ownership_mode: OrganizationDTO['accountOwnershipMode'];
  country_code: string | null;
  default_timezone: string;
  logo_url: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

/** Column list matching OrganizationRow, for `select ${ORG_COLUMNS('o')}`. */
export const ORG_COLUMNS = (a: string) =>
  ['id', 'name', 'slug', 'status', 'account_ownership_mode', 'country_code', 'default_timezone', 'logo_url', 'created_at', 'updated_at']
    .map((c) => `${a}.${c}`)
    .join(', ');

export function toOrganization(r: OrganizationRow): OrganizationDTO {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    status: r.status,
    accountOwnershipMode: r.account_ownership_mode,
    countryCode: r.country_code,
    defaultTimezone: r.default_timezone,
    logoUrl: r.logo_url,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export interface MembershipRow extends OrganizationRow {
  member_id: string;
  role: RoleKey;
  permissions: PermissionKey[];
}

export function toMembership(r: MembershipRow): MembershipDTO {
  return { organization: toOrganization(r), memberId: r.member_id, role: r.role, permissions: r.permissions };
}

export interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  locale: string;
  timezone: string;
  default_organization_id: string | null;
  created_at: Date | string;
}

export function toProfile(r: ProfileRow): ProfileDTO {
  return {
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    avatarUrl: r.avatar_url,
    locale: r.locale,
    timezone: r.timezone,
    defaultOrganizationId: r.default_organization_id,
    createdAt: iso(r.created_at),
  };
}

export interface MemberRow {
  id: string;
  user_id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  role: RoleKey;
  status: MemberDTO['status'];
  joined_at: Date | string;
}

export function toMember(r: MemberRow): MemberDTO {
  return {
    id: r.id,
    userId: r.user_id,
    email: r.email,
    fullName: r.full_name,
    avatarUrl: r.avatar_url,
    role: r.role,
    status: r.status,
    joinedAt: iso(r.joined_at),
  };
}

export interface InvitationRow {
  id: string;
  email: string;
  role: RoleKey;
  status: InvitationDTO['status'];
  invited_by: string | null;
  expires_at: Date | string;
  created_at: Date | string;
}

export function toInvitation(r: InvitationRow): InvitationDTO {
  const expired = r.status === 'pending' && new Date(iso(r.expires_at)).getTime() <= Date.now();
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    status: expired ? 'expired' : r.status,
    invitedBy: r.invited_by,
    expiresAt: iso(r.expires_at),
    createdAt: iso(r.created_at),
  };
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_type: AuditLogDTO['actorType'];
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  request_id: string | null;
  created_at: Date | string;
}

export function toAuditLog(r: AuditLogRow): AuditLogDTO {
  return {
    id: r.id,
    actorUserId: r.actor_user_id,
    actorEmail: r.actor_email,
    actorType: r.actor_type,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    metadata: r.metadata ?? {},
    requestId: r.request_id,
    createdAt: iso(r.created_at),
  };
}
