/**
 * Real-time AI voice over Exotel Voicebot streams: audio helpers, the stream URL,
 * WebSocket auth, and a full conversation (caller audio → Sarvam STT → agent →
 * Sarvam TTS → audio back), with Sarvam and Exotel stubbed like their documented APIs.
 */
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, createTestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { parseKey } from '../src/integrations/crypto.js';
import type { VoiceService } from '../src/voice/service.js';
import { pcmToWav, resample, Vad, wavToPcm } from '../src/voice/stream/audio.js';
import { attachMediaStreams } from '../src/voice/stream/server.js';
import { api, setupTestApp, testConfig, tokenFor } from './helpers.js';

const PUBLIC = 'https://voice.test';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** `ms` of a 440 Hz tone (speech-like energy) or silence, 16-bit 8 kHz mono. */
function audio(ms: number, amplitude = 8000): Buffer {
  const n = Math.round((ms / 1000) * 8000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 8000)), i * 2);
  return b;
}

describe('audio helpers', () => {
  it('round-trips PCM through WAV and resamples to 8 kHz', () => {
    const pcm = audio(100);
    expect(wavToPcm(pcmToWav(pcm))).toEqual(pcm);
    expect(wavToPcm(pcmToWav(audio(100), 16000))!.length).toBe(pcm.length / 2);
    expect(resample(audio(100), 8000, 16000).length).toBe(pcm.length * 2);
    expect(wavToPcm(Buffer.from('not a wav'))).toBeUndefined();
  });

  it('detects an utterance after a pause and ignores short noise', () => {
    const vad = new Vad();
    expect(vad.push(audio(100, 0))).toEqual([]);
    expect(vad.push(audio(60))).toEqual([{ type: 'start' }]);
    const events = vad.push(Buffer.concat([audio(500), audio(800, 0)]));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'end' });
    // A 100 ms click is too short to count as speech.
    const click = new Vad().push(Buffer.concat([audio(100), audio(800, 0)]));
    expect(click.filter((e) => e.type === 'end')).toEqual([]);
  });
});

describe('Exotel Voicebot streams', () => {
  let app: Express;
  let db: Database;
  let server: Server;
  let ownerT: string;
  let orgId: string;
  let agentId: string;
  let exotel: { id: string; numberId: string };
  let streamUrl: string;
  let callId: string;
  const spoken: string[] = [];
  const heard: string[] = [];
  let transcript = 'Do not call me again';

  const C = () => `/organizations/${orgId}/calls`;
  const local = (url: string) => url.replace(PUBLIC.replace('https', 'wss'), `ws://127.0.0.1:${(server.address() as AddressInfo).port}`);

  beforeAll(async () => {
    const providerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.sarvam.ai') {
        if (url.pathname === '/text-to-speech') {
          spoken.push(JSON.parse(String(init?.body)).text);
          return json(200, { audios: [pcmToWav(audio(200)).toString('base64')] });
        }
        if (url.pathname === '/speech-to-text') {
          const form = init?.body as FormData;
          heard.push(String(form.get('language_code')));
          return json(200, { transcript });
        }
        return json(400, { error: { message: 'empty request' } }); // connection test
      }
      if (url.hostname === 'api.in.exotel.com') return init?.method === 'POST' ? json(200, { Call: { Sid: 'exo-stream-1', Status: 'queued' } }) : json(200, { Calls: [] });
      return json(404, {});
    }) as typeof fetch;
    const overrides = { integrationMode: 'sandbox' as const, credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) }, voice: { publicApiUrl: PUBLIC, maxActiveCallsPerOrg: 3 } };
    ({ app, db } = await setupTestApp(overrides, { providerFetch }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    attachMediaStreams(
      server,
      { config: testConfig(overrides), db, logger: pino({ level: 'silent' }), voice: app.locals.voice as VoiceService, providerFetch, verifyToken: undefined as never },
      { silenceMs: 60_000, markGraceMs: 20_000 },
    );

    const owner = await createTestUser(db, { email: 'owner@stream.test' });
    ownerT = await tokenFor(owner);
    orgId = (await api(app, ownerT).post('/organizations', { name: 'Stream Co', countryCode: 'IN' })).body.data.organization.id;
    await activateTestSubscription(db, orgId, 'business');
    agentId = (await api(app, ownerT).post(`/organizations/${orgId}/agents`, { name: 'Caller', templateKey: 'real_estate' })).body.data.id;
    await api(app, ownerT).post(`/organizations/${orgId}/agents/${agentId}/publish`, {});
    const e = (await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'exotel', environment: 'sandbox', config: { accountSid: 'acme1', region: 'api.in.exotel.com', appId: '777' }, credentials: { apiKey: 'exo-key', apiToken: 'exo-token' } })).body.data.account;
    const n = await api(app, ownerT).post(`/organizations/${orgId}/integrations/${e.id}/numbers`, { e164: '+918045678900' });
    exotel = { id: e.id, numberId: n.body.data.phoneNumbers[0].id };
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await db.close();
  });

  const lead = async (phone: string) => (await api(app, ownerT).post(`/organizations/${orgId}/crm/leads`, { contact: { firstName: 'Asha', phone } })).body.data.id as string;
  const start = async (phone: string) => api(app, ownerT).post(C(), { leadId: await lead(phone), agentId, providerAccountId: exotel.id, fromNumberId: exotel.numberId, consentConfirmed: true });

  it('needs the customer’s own Sarvam account before an Exotel AI call', async () => {
    expect((await start('+919800000001')).body.error.code).toBe('SARVAM_REQUIRED_FOR_AI_VOICE');
    const s = await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'sarvam', environment: 'sandbox', credentials: { apiKey: 'sarvam-customer-key' } });
    expect(s.body.data.ok).toBe(true);
    const res = await start('+919800000002');
    expect(res.status).toBe(201);
    callId = res.body.data.id;
  });

  it('shows the Voicebot stream URL to managers', async () => {
    const res = await api(app, ownerT).get(`/organizations/${orgId}/integrations/${exotel.id}/voice-stream`);
    streamUrl = res.body.data.url;
    expect(streamUrl).toMatch(new RegExp(`^wss://voice\\.test/api/v1/media/exotel/${exotel.id}/[0-9a-f]{40}$`));
  });

  it('refuses streams with a wrong token before the handshake', async () => {
    const bad = new WebSocket(local(streamUrl.replace(/[0-9a-f]{40}$/, '0'.repeat(40))));
    const status = await new Promise<number>((resolve) => {
      bad.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      bad.on('open', () => resolve(101));
    });
    expect(status).toBe(401);
  });

  it('runs the conversation in real time: greeting, barge-in, speech → reply, end', async () => {
    const ws = new WebSocket(local(streamUrl));
    const inbox: Array<Record<string, any>> = [];
    const waiters: Array<() => void> = [];
    ws.on('message', (d) => {
      inbox.push(JSON.parse(d.toString()));
      waiters.splice(0).forEach((w) => w());
    });
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    const next = async (event: string, from = 0) => {
      for (;;) {
        const i = inbox.findIndex((m, idx) => idx >= from && m.event === event);
        if (i >= 0) return { msg: inbox[i]!, index: i };
        await new Promise<void>((r) => waiters.push(r));
      }
    };
    await new Promise((r) => ws.on('open', r));
    const sendAudio = (pcm: Buffer) => {
      for (let i = 0; i < pcm.length; i += 3200) ws.send(JSON.stringify({ event: 'media', stream_sid: 'MZ1', media: { payload: pcm.subarray(i, i + 3200).toString('base64') } }));
    };

    ws.send(JSON.stringify({ event: 'connected' }));
    ws.send(JSON.stringify({ event: 'start', stream_sid: 'MZ1', start: { call_sid: 'exo-stream-1', stream_sid: 'MZ1' } }));
    // Greeting: audio frames, then a mark.
    const greet = await next('mark');
    expect(inbox.slice(0, greet.index).every((m) => m.event === 'media' && m.stream_sid === 'MZ1')).toBe(true);
    expect(Buffer.from(inbox[0]!.media.payload, 'base64').length % 320).toBe(0);
    expect(spoken.length).toBeGreaterThan(0);
    expect((await api(app, ownerT).get(`${C()}/${callId}`)).body.data.status).toBe('in_progress');

    // The caller talks over the greeting → we clear our audio (barge-in), then answer.
    sendAudio(Buffer.concat([audio(600), audio(900, 0)]));
    await next('clear', greet.index);
    const reply = await next('mark', greet.index + 1);
    expect(heard).toEqual(['en-IN']);
    ws.send(JSON.stringify({ event: 'mark', stream_sid: 'MZ1', mark: { name: reply.msg.mark.name } }));
    // An opt-out ends the conversation: the stream closes and Exotel's flow continues (hang up).
    expect(await closed).toBe(1000);

    const detail = (await api(app, ownerT).get(`${C()}/${callId}`)).body.data;
    expect(detail.transcript.some((t: { role: string; text: string }) => t.role === 'caller' && t.text === 'Do not call me again')).toBe(true);
  });

  it('closes streams for calls it does not know', async () => {
    const ws = new WebSocket(local(streamUrl));
    await new Promise((r) => ws.on('open', r));
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.send(JSON.stringify({ event: 'start', stream_sid: 'MZ2', start: { call_sid: 'unknown-call' } }));
    expect(await closed).toBe(1008);
    transcript = '';
  });
});
