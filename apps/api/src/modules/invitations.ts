import { createHash, randomBytes } from 'node:crypto';
import type { CreatedInvitationDTO, InvitationPreviewDTO, RoleKey } from '@voxlead/shared-types';
import { acceptInvitationSchema, invitationTokenSchema, inviteMemberSchema } from '@voxlead/validation';
import { z } from 'zod';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';
import { iso, toInvitation, type InvitationRow } from '../lib/mappers.js';
import { fetchMemberships } from '../lib/queries.js';

const INVITATION_COLUMNS = `i.id, i.email, r.key as role, i.status, i.invited_by, i.expires_at, i.created_at`;

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export const invitationRoutes = [
  defineRoute({
    method: 'get',
    path: '/organizations/:orgId/invitations',
    summary: 'List invitations',
    tag: 'Team',
    permission: 'members.invite',
    query: z.object({ status: z.enum(['pending', 'accepted', 'revoked', 'expired', 'all']).default('pending') }),
    responses: { 200: 'InvitationDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const rows = await asUser(async (tx) => {
        const r = await tx.query<InvitationRow>(
          `select ${INVITATION_COLUMNS}
             from public.invitations i join public.roles r on r.id = i.role_id
            where i.organization_id = $1
            order by i.created_at desc
            limit 500`,
          [org.id],
        );
        return r.rows;
      });
      const items = rows.map(toInvitation);
      return { data: query.status === 'all' ? items : items.filter((i) => i.status === query.status) };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/organizations/:orgId/invitations',
    summary: 'Invite someone by email. Returns a one-time accept URL.',
    tag: 'Team',
    permission: 'members.invite',
    requireActiveOrg: true,
    // Needs an active subscription and a free seat (also enforced in the database).
    billing: { access: true, limit: 'team_members' },
    sensitive: true,
    body: inviteMemberSchema,
    responses: {
      201: 'CreatedInvitationDTO (acceptUrl is shown once)',
      403: 'Role not assignable',
      409: 'Already a member / invitation pending',
    },
    handler: async ({ asUser, body, org, deps }) => {
      const token = randomBytes(32).toString('base64url');
      const row = await asUser(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.invitations (organization_id, email, role_id, token_hash, expires_at)
           values ($1, $2, (select id from public.roles where key = $3 and organization_id is null), $4,
                   now() + make_interval(days => $5::int))
           returning id`,
          [org.id, body.email, body.role, hashToken(token), body.expiresInDays],
        );
        const r = await tx.query<InvitationRow>(
          `select ${INVITATION_COLUMNS} from public.invitations i join public.roles r on r.id = i.role_id where i.id = $1`,
          [rows[0]!.id],
        );
        return r.rows[0]!;
      });
      // Email delivery is not part of Phase 1 (email providers arrive in Phase 8).
      // The inviter copies the link from the UI. The token itself is never logged.
      const data: CreatedInvitationDTO = {
        ...toInvitation(row),
        acceptUrl: `${deps.config.publicAppUrl}/invitations/accept?token=${token}`,
      };
      return { status: 201, data };
    },
  }),
  defineRoute({
    method: 'delete',
    path: '/organizations/:orgId/invitations/:invitationId',
    summary: 'Revoke a pending invitation',
    tag: 'Team',
    permission: 'members.invite',
    requireActiveOrg: true,
    responses: { 204: 'Revoked', 404: 'Not found', 409: 'Not pending' },
    handler: async ({ asUser, org, params }) => {
      await asUser(async (tx) => {
        const { rows } = await tx.query(
          `select 1 from public.invitations where id = $1 and organization_id = $2`,
          [params.invitationId, org.id],
        );
        if (!rows[0]) throw new HttpError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
        await tx.query(`select public.revoke_invitation($1)`, [params.invitationId]);
      });
    },
  }),
  defineRoute({
    method: 'get',
    path: '/invitations/preview',
    summary: 'Preview an invitation (organization, role, invited email) before accepting',
    tag: 'Invitations',
    sensitive: true,
    query: z.object({ token: invitationTokenSchema }),
    responses: { 200: 'InvitationPreviewDTO', 404: 'Invitation not found' },
    handler: async ({ asUser, query }) => {
      const row = await asUser(async (tx) => {
        const { rows } = await tx.query<{
          invitation_id: string;
          organization_id: string;
          organization_name: string;
          role_key: RoleKey;
          role_name: string;
          email: string;
          status: InvitationPreviewDTO['status'];
          expires_at: Date | string;
        }>(`select * from public.get_invitation_preview($1)`, [query.token]);
        return rows[0];
      });
      if (!row) throw new HttpError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
      const data: InvitationPreviewDTO = {
        invitationId: row.invitation_id,
        organizationId: row.organization_id,
        organizationName: row.organization_name,
        role: row.role_key,
        roleName: row.role_name,
        email: row.email,
        status: row.status,
        expiresAt: iso(row.expires_at),
      };
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/invitations/accept',
    summary: 'Accept an invitation (email must match your confirmed account email)',
    tag: 'Invitations',
    sensitive: true,
    body: acceptInvitationSchema,
    responses: {
      200: 'MembershipDTO of the joined organization',
      403: 'Email mismatch / unconfirmed',
      404: 'Not found',
      410: 'Expired / revoked / used',
    },
    handler: async ({ asUser, body }) => {
      const membership = await asUser(async (tx) => {
        const { rows } = await tx.query<{ org: string }>(`select public.accept_invitation($1) as org`, [body.token]);
        const [m] = await fetchMemberships(tx, rows[0]!.org);
        return m;
      });
      return { data: membership };
    },
  }),
];
