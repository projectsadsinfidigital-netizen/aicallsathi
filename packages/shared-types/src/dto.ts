import type { AccountOwnershipMode } from './environment.js';
import type { PermissionKey, RoleKey } from './rbac.js';

export type OrganizationStatus = 'active' | 'suspended' | 'deleted';
export type MemberStatus = 'active' | 'suspended';
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface ProfileDTO {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  locale: string;
  timezone: string;
  defaultOrganizationId: string | null;
  createdAt: string;
}

export interface OrganizationDTO {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  accountOwnershipMode: AccountOwnershipMode;
  countryCode: string | null;
  defaultTimezone: string;
  logoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** An organization as seen by the current user, with their role + permissions. */
export interface MembershipDTO {
  organization: OrganizationDTO;
  memberId: string;
  role: RoleKey;
  permissions: PermissionKey[];
}

export interface MeResponse {
  profile: ProfileDTO;
  memberships: MembershipDTO[];
  isSuperadmin: boolean;
}

export interface MemberDTO {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  role: RoleKey;
  status: MemberStatus;
  joinedAt: string;
}

export interface InvitationDTO {
  id: string;
  email: string;
  role: RoleKey;
  status: InvitationStatus;
  invitedBy: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface CreatedInvitationDTO extends InvitationDTO {
  /** Shown ONCE to the inviter. The raw token is never stored server-side. */
  acceptUrl: string;
}

export interface InvitationPreviewDTO {
  invitationId: string;
  organizationId: string;
  organizationName: string;
  role: RoleKey;
  roleName: string;
  email: string;
  status: InvitationStatus;
  expiresAt: string;
}

export interface AuditLogDTO {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
  actorType: 'user' | 'superadmin' | 'system';
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}
