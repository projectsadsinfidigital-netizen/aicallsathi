import { describe, expect, it } from 'vitest';
import {
  createOrganizationSchema,
  inviteMemberSchema,
  invitationTokenSchema,
  passwordSchema,
  registerSchema,
  slugify,
  slugSchema,
  updateMemberSchema,
  updateOrganizationSchema,
} from '../src/index.js';

describe('passwordSchema', () => {
  it('accepts a strong password', () => {
    expect(passwordSchema.safeParse('Sufficient1Pass').success).toBe(true);
  });
  it.each(['short1A', 'alllowercase123', 'ALLUPPERCASE123', 'NoDigitsHereAtAll'])(
    'rejects %s',
    (pw) => {
      expect(passwordSchema.safeParse(pw).success).toBe(false);
    },
  );
});

describe('registerSchema', () => {
  const base = {
    fullName: 'Asha Rao',
    email: '  Asha@Example.COM ',
    password: 'Sufficient1Pass',
    confirmPassword: 'Sufficient1Pass',
    acceptTerms: true as const,
  };
  it('normalizes email', () => {
    const r = registerSchema.parse(base);
    expect(r.email).toBe('asha@example.com');
  });
  it('rejects mismatched passwords', () => {
    const r = registerSchema.safeParse({ ...base, confirmPassword: 'Different1Pass' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['confirmPassword']);
  });
  it('requires accepting terms', () => {
    expect(registerSchema.safeParse({ ...base, acceptTerms: false }).success).toBe(false);
  });
});

describe('organizations', () => {
  it('defaults timezone to UTC', () => {
    expect(createOrganizationSchema.parse({ name: 'Acme Realty' }).defaultTimezone).toBe('UTC');
  });
  it('rejects unknown timezones', () => {
    expect(
      createOrganizationSchema.safeParse({ name: 'Acme', defaultTimezone: 'Mars/Olympus' }).success,
    ).toBe(false);
  });
  it('validates slugs', () => {
    expect(slugSchema.safeParse('acme-realty').success).toBe(true);
    expect(slugSchema.safeParse('-bad').success).toBe(false);
    expect(slugSchema.safeParse('ab').success).toBe(false);
  });
  it('slugify produces a valid slug', () => {
    expect(slugify('Ãcme Réalty & Co.!', 'x1y2z3')).toBe('acme-realty-co-x1y2z3');
    expect(slugSchema.safeParse(slugify('A', 'abc123')).success).toBe(true);
  });
  it('rejects empty organization updates', () => {
    expect(updateOrganizationSchema.safeParse({}).success).toBe(false);
  });
  it('requires https logo URLs', () => {
    expect(updateOrganizationSchema.safeParse({ logoUrl: 'http://x.com/a.png' }).success).toBe(false);
    expect(updateOrganizationSchema.safeParse({ logoUrl: 'https://x.com/a.png' }).success).toBe(true);
  });
});

describe('members & invitations', () => {
  it('rejects unknown roles', () => {
    expect(inviteMemberSchema.safeParse({ email: 'a@b.co', role: 'superadmin' }).success).toBe(false);
  });
  it('defaults invitation expiry to 7 days', () => {
    expect(inviteMemberSchema.parse({ email: 'a@b.co', role: 'viewer' }).expiresInDays).toBe(7);
  });
  it('requires role or status on member update', () => {
    expect(updateMemberSchema.safeParse({}).success).toBe(false);
    expect(updateMemberSchema.safeParse({ role: 'manager' }).success).toBe(true);
  });
  it('validates invitation token shape', () => {
    expect(invitationTokenSchema.safeParse('a'.repeat(43)).success).toBe(true);
    expect(invitationTokenSchema.safeParse('a'.repeat(42)).success).toBe(false);
    expect(invitationTokenSchema.safeParse(`${'a'.repeat(42)}'`).success).toBe(false);
  });
});
