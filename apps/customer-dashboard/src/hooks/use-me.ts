import { useQuery } from '@tanstack/react-query';
import type { MeResponse, MembershipDTO, PermissionKey } from '@voxlead/shared-types';
import { useParams } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';

export function useMe() {
  const { session } = useAuth();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => api.get<MeResponse>('/me', signal),
    enabled: !!session,
  });
}

const LAST_ORG_KEY = 'voxlead.lastOrganizationId';

export function rememberOrganization(orgId: string) {
  try {
    localStorage.setItem(LAST_ORG_KEY, orgId);
  } catch {
    // storage unavailable
  }
}

/** Picks the org to open: last used → profile default → first membership. */
export function pickOrganization(me: MeResponse): MembershipDTO | undefined {
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_ORG_KEY);
  } catch {
    // ignore
  }
  const byId = (id: string | null) => (id ? me.memberships.find((m) => m.organization.id === id) : undefined);
  return byId(last) ?? byId(me.profile.defaultOrganizationId) ?? me.memberships[0];
}

/** The membership for the :orgId in the URL (undefined while loading or if not a member). */
export function useCurrentMembership() {
  const { orgId } = useParams();
  const me = useMe();
  const membership = me.data?.memberships.find((m) => m.organization.id === orgId);
  return { ...me, membership, orgId: orgId ?? '' };
}

export function can(membership: MembershipDTO | undefined, permission: PermissionKey): boolean {
  return !!membership && membership.permissions.includes(permission);
}
