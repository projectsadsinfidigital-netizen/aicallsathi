import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { RequireAuth, safeNextPath } from './guards';

describe('safeNextPath', () => {
  it.each([
    ['/o/123/team', '/o/123/team'],
    ['/invitations/accept?token=abc', '/invitations/accept?token=abc'],
    [null, '/'],
    ['', '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['javascript:alert(1)', '/'],
  ])('%s -> %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});

describe('RequireAuth', () => {
  it('redirects signed-out users to login, preserving the destination', async () => {
    const { router } = renderRoutes(
      [
        { path: '/login', element: <p>login page</p> },
        { element: <RequireAuth />, children: [{ path: '/o/:orgId/team', element: <p>secret</p> }] },
      ],
      '/o/abc/team?x=1',
    );
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/o/abc/team?x=1')}`);
  });
});
