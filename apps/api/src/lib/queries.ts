import type { Queryable } from '@voxlead/database';
import { ORG_COLUMNS, toMember, toMembership, type MemberRow, type MembershipRow } from './mappers.js';

/** Memberships of the current user (auth.uid()), optionally for one org. */
export async function fetchMemberships(tx: Queryable, orgId?: string) {
  const { rows } = await tx.query<MembershipRow>(
    `select ${ORG_COLUMNS('o')}, m.id as member_id, r.key as role,
            coalesce(array_agg(p.key order by p.key) filter (where p.key is not null), '{}') as permissions
       from public.organization_members m
       join public.organizations o on o.id = m.organization_id
       join public.roles r on r.id = m.role_id
       left join public.role_permissions rp on rp.role_id = r.id
       left join public.permissions p on p.id = rp.permission_id
      where m.user_id = auth.uid() and m.status = 'active' and o.status <> 'deleted'
        and ($1::uuid is null or o.id = $1::uuid)
      group by o.id, m.id, r.key
      order by lower(o.name), o.id`,
    [orgId ?? null],
  );
  return rows.map(toMembership);
}

export async function fetchMembers(tx: Queryable, orgId: string, memberId?: string) {
  const { rows } = await tx.query<MemberRow>(
    `select m.id, m.user_id, p.email, p.full_name, p.avatar_url, r.key as role, m.status, m.joined_at
       from public.organization_members m
       join public.profiles p on p.id = m.user_id
       join public.roles r on r.id = m.role_id
      where m.organization_id = $1 and ($2::uuid is null or m.id = $2::uuid)
      order by r.rank desc, lower(coalesce(p.full_name, p.email))`,
    [orgId, memberId ?? null],
  );
  return rows.map(toMember);
}
