import { render, screen } from '@testing-library/react';
import type { MeResponse } from '@voxlead/shared-types';
import { describe, expect, it } from 'vitest';
import { navItem } from '@/app/navigation';
import { pickOrganization, rememberOrganization } from '@/hooks/use-me';
import { PlannedFeaturePage } from './PlannedFeaturePage';

function membership(id: string, name: string) {
  return {
    memberId: `m-${id}`,
    role: 'owner' as const,
    permissions: [],
    organization: {
      id,
      name,
      slug: name.toLowerCase(),
      status: 'active' as const,
      accountOwnershipMode: 'customer_owned' as const,
      countryCode: null,
      defaultTimezone: 'UTC',
      logoUrl: null,
      createdAt: '',
      updatedAt: '',
    },
  };
}

const me: MeResponse = {
  isSuperadmin: false,
  profile: {
    id: 'u1',
    email: 'u@example.com',
    fullName: null,
    avatarUrl: null,
    locale: 'en',
    timezone: 'UTC',
    defaultOrganizationId: 'b',
    createdAt: '',
  },
  memberships: [membership('a', 'Alpha'), membership('b', 'Beta')],
};

describe('PlannedFeaturePage', () => {
  it('clearly marks the section as a planned, non-functional feature', () => {
    render(<PlannedFeaturePage item={navItem('leads')!} />);
    expect(screen.getByRole('heading', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.getByText(/Planned feature — Phase 3/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing on this page is functional/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('pickOrganization', () => {
  it('prefers the profile default org', () => {
    expect(pickOrganization(me)?.organization.id).toBe('b');
  });
  it('prefers the last used org when still a member', () => {
    rememberOrganization('a');
    expect(pickOrganization(me)?.organization.id).toBe('a');
  });
  it('ignores a remembered org the user no longer belongs to', () => {
    rememberOrganization('gone');
    expect(pickOrganization(me)?.organization.id).toBe('b');
  });
  it('returns undefined with no memberships', () => {
    expect(pickOrganization({ ...me, memberships: [] })).toBeUndefined();
  });
});
