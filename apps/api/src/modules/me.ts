import type { MeResponse } from '@voxlead/shared-types';
import { updateProfileSchema } from '@voxlead/validation';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';
import { toProfile, type ProfileRow } from '../lib/mappers.js';
import { fetchMemberships } from '../lib/queries.js';

const PROFILE_COLUMNS = 'id, email, full_name, avatar_url, locale, timezone, default_organization_id, created_at';

const PROFILE_FIELD_MAP = {
  fullName: 'full_name',
  avatarUrl: 'avatar_url',
  locale: 'locale',
  timezone: 'timezone',
  defaultOrganizationId: 'default_organization_id',
} as const;

export const meRoutes = [
  defineRoute({
    method: 'get',
    path: '/me',
    summary: 'Current user profile, organization memberships and permissions',
    tag: 'Account',
    responses: { 200: 'MeResponse', 401: 'Not authenticated' },
    handler: async ({ asUser }) => {
      const data = await asUser(async (tx): Promise<MeResponse> => {
        const { rows } = await tx.query<ProfileRow>(
          `select ${PROFILE_COLUMNS} from public.profiles where id = auth.uid()`,
        );
        if (!rows[0]) throw new HttpError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
        const memberships = await fetchMemberships(tx);
        const admin = await tx.query<{ is: boolean }>(`select app.is_superadmin() as is`);
        return { profile: toProfile(rows[0]), memberships, isSuperadmin: admin.rows[0]?.is === true };
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'patch',
    path: '/me',
    summary: 'Update the current user profile',
    tag: 'Account',
    body: updateProfileSchema,
    responses: { 200: 'ProfileDTO', 403: 'Default organization is not one of yours', 422: 'Validation failed' },
    handler: async ({ asUser, body }) => {
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(PROFILE_FIELD_MAP)) {
        const value = body[key as keyof typeof body];
        if (value !== undefined) {
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      const row = await asUser(async (tx) => {
        const { rows } = await tx.query<ProfileRow>(
          `update public.profiles set ${sets.join(', ')} where id = auth.uid() returning ${PROFILE_COLUMNS}`,
          values,
        );
        return rows[0];
      });
      if (!row) throw new HttpError(404, 'PROFILE_NOT_FOUND', 'Profile not found.');
      return { data: toProfile(row) };
    },
  }),
];
