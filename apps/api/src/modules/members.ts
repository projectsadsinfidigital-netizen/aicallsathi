import { updateMemberSchema } from '@voxlead/validation';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';
import { fetchMembers } from '../lib/queries.js';

export const memberRoutes = [
  defineRoute({
    method: 'get',
    path: '/organizations/:orgId/members',
    summary: 'List organization members',
    tag: 'Team',
    permission: 'members.read',
    responses: { 200: 'MemberDTO[]' },
    handler: async ({ asUser, org }) => ({ data: await asUser((tx) => fetchMembers(tx, org.id)) }),
  }),
  defineRoute({
    method: 'patch',
    path: '/organizations/:orgId/members/:memberId',
    summary: "Change a member's role and/or status",
    tag: 'Team',
    permission: 'members.update_role',
    requireActiveOrg: true,
    body: updateMemberSchema,
    responses: {
      200: 'MemberDTO',
      403: 'Role hierarchy violation / cannot modify self',
      404: 'Member not found',
      409: 'Last owner',
    },
    handler: async ({ asUser, body, org, params }) => {
      const member = await asUser(async (tx) => {
        const sets: string[] = [];
        const values: unknown[] = [params.memberId, org.id];
        if (body.role !== undefined) {
          values.push(body.role);
          sets.push(`role_id = (select id from public.roles where key = $${values.length} and organization_id is null)`);
        }
        if (body.status !== undefined) {
          values.push(body.status);
          sets.push(`status = $${values.length}`);
        }
        const { rows } = await tx.query(
          `update public.organization_members set ${sets.join(', ')}
            where id = $1 and organization_id = $2 returning id`,
          values,
        );
        if (!rows[0]) throw new HttpError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
        const [m] = await fetchMembers(tx, org.id, params.memberId);
        return m;
      });
      return { data: member };
    },
  }),
  defineRoute({
    method: 'delete',
    path: '/organizations/:orgId/members/:memberId',
    summary: 'Remove a member from the organization',
    tag: 'Team',
    permission: 'members.remove',
    requireActiveOrg: true,
    responses: { 204: 'Removed', 403: 'Role hierarchy violation', 404: 'Member not found', 409: 'Last owner' },
    handler: async ({ asUser, org, params }) => {
      await asUser(async (tx) => {
        const { rows } = await tx.query(
          `delete from public.organization_members where id = $1 and organization_id = $2 returning id`,
          [params.memberId, org.id],
        );
        if (!rows[0]) throw new HttpError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
      });
    },
  }),
];
