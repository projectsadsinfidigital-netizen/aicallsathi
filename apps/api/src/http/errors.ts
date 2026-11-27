export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** User-facing messages for machine error codes (from the API and from SQL). */
export const ERROR_MESSAGES: Record<string, string> = {
  NOT_AUTHENTICATED: 'Sign in to continue.',
  INVALID_TOKEN: 'The access token is invalid or has expired.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  MISSING_PERMISSION: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested resource was not found.',
  ORGANIZATION_NOT_FOUND: 'Organization not found.',
  ORGANIZATION_SUSPENDED: 'This organization is suspended. Contact support.',
  ORGANIZATION_NOT_ACTIVE: 'This organization is not active.',
  ORGANIZATION_LIMIT_REACHED: 'You have reached the maximum number of organizations.',
  MEMBER_NOT_FOUND: 'Member not found.',
  PROFILE_NOT_FOUND: 'Profile not found.',
  NOT_A_MEMBER: 'You are not a member of that organization.',
  SLUG_TAKEN: 'That organization URL is already taken.',
  SLUG_CONFIRMATION_MISMATCH: 'The confirmation text does not match the organization slug.',
  INVALID_TIMEZONE: 'Unknown timezone.',
  INVALID_ROLE: 'Unknown role.',
  INVALID_EXPIRY: 'Invitations must expire within 30 days.',
  INVALID_INPUT: 'The request contains invalid values.',
  INVALID_REFERENCE: 'The request references something that does not exist.',
  IMMUTABLE_FIELD: 'That field cannot be changed.',
  LAST_OWNER: 'An organization must keep at least one owner. Promote another owner first.',
  CANNOT_MODIFY_SELF: 'You cannot change your own role or status.',
  ROLE_HIERARCHY_VIOLATION: 'You can only manage members with a lower role than yours.',
  ROLE_NOT_ASSIGNABLE: 'You cannot assign that role.',
  ALREADY_MEMBER: 'That person is already a member of this organization.',
  ALREADY_EXISTS: 'That already exists.',
  INVITATION_PENDING: 'An invitation is already pending for that email.',
  INVITATION_NOT_FOUND: 'Invitation not found.',
  INVITATION_NOT_PENDING: 'This invitation is no longer pending.',
  INVITATION_EXPIRED: 'This invitation has expired. Ask for a new one.',
  INVITATION_REVOKED: 'This invitation was revoked.',
  INVITATION_ACCEPTED: 'This invitation has already been used.',
  INVITATION_EMAIL_MISMATCH: 'This invitation was sent to a different email address.',
  EMAIL_NOT_CONFIRMED: 'Confirm your email address before accepting invitations.',
  VALIDATION_FAILED: 'Some fields are invalid.',
  INVALID_JSON: 'The request body is not valid JSON.',
  PAYLOAD_TOO_LARGE: 'The request body is too large.',
  RATE_LIMITED: 'Too many requests. Please slow down and try again shortly.',
  ROUTE_NOT_FOUND: 'Route not found.',
  INTERNAL_ERROR: 'Something went wrong. Please try again.',
  DATABASE_UNAVAILABLE: 'The service is temporarily unavailable.',
};

export function messageFor(code: string): string {
  return ERROR_MESSAGES[code] ?? 'The request could not be completed.';
}
