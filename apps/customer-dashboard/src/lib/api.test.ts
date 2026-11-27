import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockFetch(status: number, body?: unknown) {
  const fn = vi.fn(async () =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('apiRequest', () => {
  it('unwraps { data } and sends the bearer token', async () => {
    const fetchFn = mockFetch(200, { data: { hello: 'world' } });
    await expect(apiRequest('/me', { accessToken: 'tok' })).resolves.toEqual({ hello: 'world' });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:4000/api/v1/me');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('omits Authorization when signed out', async () => {
    const fetchFn = mockFetch(200, { data: 1 });
    await apiRequest('/health', { accessToken: null });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('converts error envelopes into ApiError', async () => {
    mockFetch(409, { error: { code: 'LAST_OWNER', message: 'Keep one owner.', requestId: 'r1' } });
    const err = await apiRequest('/x', { method: 'POST', body: {}, accessToken: 't' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'LAST_OWNER', message: 'Keep one owner.', requestId: 'r1' });
  });

  it('handles 204 No Content', async () => {
    mockFetch(204);
    await expect(apiRequest('/x', { method: 'DELETE', accessToken: 't' })).resolves.toBeUndefined();
  });

  it('reports network failures clearly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(apiRequest('/x', { accessToken: 't' })).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
  });
});
