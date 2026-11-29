import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from './navigation';
import type { RouteObject } from 'react-router';
import { routes } from './router';

const EXPECTED_ORDER = [
  'Overview', 'Leads', 'Contacts', 'Pipeline', 'AI Agent Studio', 'Campaigns', 'Calls', 'Conversations',
  'Messages', 'Workflows', 'Appointments', 'Website Integration', 'Integrations', 'Reports', 'Team',
  'Subscription', 'Invoices', 'Settings', 'Support',
];

describe('navigation', () => {
  it('has the 19 required sections in order', () => {
    expect(NAV_ITEMS.map((n) => n.label)).toEqual(EXPECTED_ORDER);
  });

  it('has unique slugs', () => {
    expect(new Set(NAV_ITEMS.map((n) => n.slug)).size).toBe(NAV_ITEMS.length);
  });

  it('marks every delivered feature as available', () => {
    const available = NAV_ITEMS.filter((n) => n.status === 'available').map((n) => n.slug);
    expect(available).toEqual(['overview', 'leads', 'contacts', 'pipeline', 'agents', 'campaigns', 'calls', 'conversations', 'messages', 'workflows', 'appointments', 'website', 'integrations', 'reports', 'team', 'subscription', 'invoices', 'settings', 'support']);
    for (const item of NAV_ITEMS.filter((n) => n.status === 'planned')) {
      expect(item.phase).toBeGreaterThanOrEqual(10);
      expect(item.description.length).toBeGreaterThan(10);
    }
  });

  it('registers a route for every navigation item', () => {
    const find = (list: RouteObject[]): RouteObject | undefined =>
      list.map((r) => (r.path === '/o/:orgId' ? r : r.children ? find(r.children) : undefined)).find(Boolean);
    const org = find(routes)!;
    const paths = org.children!.map((c) => c.path).filter(Boolean);
    for (const item of NAV_ITEMS) expect(paths).toContain(item.slug);
  });
});
