import { randomBytes } from 'node:crypto';
import { mapDatabaseError } from '@voxlead/database';
import {
  createOrganizationSchema,
  deleteOrganizationSchema,
  slugify,
  updateOrganizationSchema,
} from '@voxlead/validation';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';
import { fetchMemberships } from '../lib/queries.js';

const ORG_FIELD_MAP = {
  name: 'name',
  countryCode: 'country_code',
  defaultTimezone: 'default_timezone',
  logoUrl: 'logo_url',
} as const;

function randomSuffix() {
  // 6 chars of [a-z0-9]
  return Array.from(randomBytes(6), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}

export const organizationRoutes = [
  defineRoute({
    method: 'get',
    path: '/organizations',
    summary: 'List organizations the current user belongs to',
    tag: 'Organizations',
    responses: { 200: 'MembershipDTO[]' },
    handler: async ({ asUser }) => ({ data: await asUser((tx) => fetchMemberships(tx)) }),
  }),
  defineRoute({
    method: 'post',
    path: '/organizations',
    summary: 'Create an organization (the caller becomes its owner)',
    tag: 'Organizations',
    body: createOrganizationSchema,
    responses: { 201: 'MembershipDTO', 409: 'Slug taken', 422: 'Validation failed', 429: 'Organization limit reached' },
    handler: async ({ asUser, body }) => {
      // With an auto-generated slug, retry on the (unlikely) collision.
      const attempts = body.slug ? 1 : 3;
      for (let attempt = 1; ; attempt++) {
        const slug = body.slug ?? slugify(body.name, randomSuffix());
        try {
          const membership = await asUser(async (tx) => {
            const { rows } = await tx.query<{ id: string }>(
              `select public.create_organization($1, $2, $3, $4) as id`,
              [body.name, slug, body.countryCode ?? null, body.defaultTimezone],
            );
            const [m] = await fetchMemberships(tx, rows[0]!.id);
            return m;
          });
          return { status: 201, data: membership };
        } catch (error) {
          if (mapDatabaseError(error)?.code === 'SLUG_TAKEN' && attempt < attempts) continue;
          throw error;
        }
      }
    },
  }),
  defineRoute({
    method: 'get',
    path: '/organizations/:orgId',
    summary: 'Get an organization with your role and permissions',
    tag: 'Organizations',
    permission: 'org.read',
    responses: { 200: 'MembershipDTO', 404: 'Not found or not a member' },
    handler: async ({ asUser, org }) => {
      const [m] = await asUser((tx) => fetchMemberships(tx, org.id));
      if (!m) throw new HttpError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
      return { data: m };
    },
  }),
  defineRoute({
    method: 'patch',
    path: '/organizations/:orgId',
    summary: 'Update organization settings',
    tag: 'Organizations',
    permission: 'org.update',
    requireActiveOrg: true,
    body: updateOrganizationSchema,
    responses: { 200: 'MembershipDTO', 403: 'Missing permission or suspended', 404: 'Not found' },
    handler: async ({ asUser, body, org }) => {
      const sets: string[] = [];
      const values: unknown[] = [org.id];
      for (const [key, column] of Object.entries(ORG_FIELD_MAP)) {
        const value = body[key as keyof typeof body];
        if (value !== undefined) {
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      const m = await asUser(async (tx) => {
        const { rows } = await tx.query(
          `update public.organizations set ${sets.join(', ')} where id = $1 returning id`,
          values,
        );
        if (!rows[0]) throw new HttpError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
        const [membership] = await fetchMemberships(tx, org.id);
        return membership;
      });
      return { data: m };
    },
  }),
  defineRoute({
    method: 'delete',
    path: '/organizations/:orgId',
    summary: 'Delete an organization (owner only, soft delete, requires slug confirmation)',
    tag: 'Organizations',
    permission: 'org.delete',
    sensitive: true,
    body: deleteOrganizationSchema,
    responses: { 204: 'Deleted', 403: 'Missing permission', 422: 'Slug confirmation mismatch' },
    handler: async ({ asUser, body, org }) => {
      await asUser((tx) => tx.query(`select public.delete_organization($1, $2)`, [org.id, body.confirmSlug]));
    },
  }),
  defineRoute({
    method: 'post',
    path: '/organizations/:orgId/leave',
    summary: 'Leave an organization',
    tag: 'Organizations',
    responses: { 204: 'Left', 409: 'You are the last owner' },
    handler: async ({ asUser, org }) => {
      await asUser((tx) =>
        tx.query(`delete from public.organization_members where id = $1 and user_id = auth.uid()`, [org.memberId]),
      );
    },
  }),
];
