import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createVoiceServer, WS_NOT_IMPLEMENTED } from '../src/server.js';

const server = createVoiceServer({ integrationMode: 'mock' });
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('voice-service skeleton', () => {
  it('reports health and that media streams are not implemented', async () => {
    const res = await fetch(`http://${base}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ status: 'ok', mediaStreams: 'not_implemented' });
  });

  it('refuses media WebSocket connections explicitly', async () => {
    const code = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://${base}/media`);
      ws.on('close', (c) => resolve(c));
      ws.on('error', reject);
    });
    expect(code).toBe(WS_NOT_IMPLEMENTED);
  });
});
