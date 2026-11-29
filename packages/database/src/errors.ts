/**
 * Maps Postgres errors raised by VoxLead SQL (custom SQLSTATE `VXnnn`, message =
 * machine code) and common built-in errors to HTTP-friendly descriptors.
 */
export interface MappedDbError {
  status: number;
  code: string;
}

interface PgLikeError {
  code?: unknown;
  message?: unknown;
  constraint?: unknown;
}

const VX_STATUS: Record<string, number> = {
  VX401: 401,
  VX402: 402,
  VX403: 403,
  VX404: 404,
  VX409: 409,
  VX410: 410,
  VX422: 422,
  VX429: 429,
};

export function mapDatabaseError(error: unknown): MappedDbError | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as PgLikeError;
  const sqlstate = typeof e.code === 'string' ? e.code : undefined;
  const message = typeof e.message === 'string' ? e.message : '';
  if (!sqlstate) return null;

  const vxStatus = VX_STATUS[sqlstate];
  if (vxStatus) {
    const code = /^[A-Z][A-Z0-9_]{1,63}$/.test(message) ? message : 'DATABASE_RULE_VIOLATION';
    return { status: vxStatus, code };
  }

  switch (sqlstate) {
    case '42501': // insufficient_privilege, includes RLS WITH CHECK violations
      return { status: 403, code: 'FORBIDDEN' };
    case '23505': // unique_violation
      return {
        status: 409,
        code:
          e.constraint === 'organizations_slug_key'
            ? 'SLUG_TAKEN'
            : e.constraint === 'invitations_one_pending_per_email_uidx'
              ? 'INVITATION_PENDING'
              : e.constraint === 'contacts_org_email_uidx' || e.constraint === 'contacts_org_phone_uidx'
                ? 'DUPLICATE_CONTACT'
                : e.constraint === 'websites_org_domain_uidx'
                  ? 'WEBSITE_DOMAIN_TAKEN'
                  : 'ALREADY_EXISTS',
      };
    case '23503': // foreign_key_violation
      return { status: 422, code: 'INVALID_REFERENCE' };
    case '23514': // check_violation
    case '22P02': // invalid_text_representation
    case '22023': // invalid_parameter_value
      return { status: 422, code: 'INVALID_INPUT' };
    default:
      return null;
  }
}
