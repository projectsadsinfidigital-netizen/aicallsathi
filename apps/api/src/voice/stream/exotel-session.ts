/**
 * One live Exotel Voicebot stream = one AI conversation, in real time:
 *   caller audio → voice activity detection → Sarvam speech-to-text (customer's key)
 *   → the agent engine (same brain as every other call) → Sarvam text-to-speech
 *   → audio back to Exotel.
 * Exotel's Voicebot protocol (JSON text frames): `connected`, `start` {stream_sid,
 * start.call_sid}, `media` {media.payload = base64 16-bit 8 kHz mono PCM}, `mark`,
 * `stop`. We send `media`, `mark` (echoed when played) and `clear` (barge-in).
 * Closing the socket hands the call back to the next step of the customer's flow.
 */
import { randomUUID } from 'node:crypto';
import type { Queryable } from '@voxlead/database';
import { SARVAM_DEFAULT_SPEAKER, SARVAM_SPEAKERS } from '@voxlead/shared-types';
import type { Logger } from 'pino';
import type { ApiConfig } from '../../config.js';
import { sarvamLanguage, sarvamSpeak } from '../../demo-call/sarvam.js';
import { readCredentials } from '../../integrations/credentials.js';
import { allowedEnvironments } from '../../modules/integrations.js';
import { parseAgentConfig, type VoiceService } from '../service.js';
import { BYTES_PER_SECOND, chunk, Vad, wavToPcm, type VadOptions } from './audio.js';
import { sarvamTranscribe } from './sarvam-stt.js';

type Row = Record<string, any>;

export interface StreamSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface StreamDeps {
  voice: VoiceService;
  config: ApiConfig;
  logger: Logger;
  fetch: typeof fetch;
}

export interface SessionOptions {
  /** Silence after the agent finishes speaking before it re-prompts. */
  silenceMs?: number;
  /** Extra wait after the expected playback time if Exotel never echoes the mark. */
  markGraceMs?: number;
  vad?: VadOptions;
}

const ttsLanguage = (lang: string) => (lang.startsWith('en-') ? 'en-IN' : sarvamLanguage(lang));

export class ExotelStreamSession {
  private streamSid = '';
  private callId: string | null = null;
  private sarvamKey = '';
  private language = 'en-IN';
  private speaker: string = SARVAM_DEFAULT_SPEAKER;
  private vad: Vad;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private playing = false;
  private endAfterPlayback = false;
  private lastMark = '';
  private marks = 0;
  private playbackTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private readonly silenceMs: number;
  private readonly markGraceMs: number;

  constructor(
    private readonly d: StreamDeps,
    private readonly account: { id: string; orgId: string },
    private readonly socket: StreamSocket,
    opts: SessionOptions = {},
  ) {
    this.vad = new Vad(opts.vad);
    this.silenceMs = opts.silenceMs ?? 8_000;
    this.markGraceMs = opts.markGraceMs ?? 1_500;
  }

  /** Resolves when all queued work (transcription, replies) has finished. */
  idle() {
    return this.queue;
  }

  handle(raw: string) {
    if (this.closed) return;
    let m: Row;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m.event) {
      case 'start': {
        this.streamSid = String(m.stream_sid ?? m.streamSid ?? m.start?.stream_sid ?? '');
        const callSid = String(m.start?.call_sid ?? m.start?.callSid ?? '');
        this.enqueue(() => this.begin(callSid));
        break;
      }
      case 'media': {
        if (!this.callId || typeof m.media?.payload !== 'string') return;
        for (const e of this.vad.push(Buffer.from(m.media.payload, 'base64'))) {
          if (e.type === 'start') {
            this.clearSilence();
            if (this.playing) this.bargeIn();
          } else this.enqueue(() => this.onUtterance(e.audio));
        }
        break;
      }
      case 'mark':
        if (m.mark?.name && m.mark.name === this.lastMark) this.playbackDone();
        break;
      case 'stop':
        this.shutdown();
        break;
    }
  }

  /** The socket closed (caller hung up or Exotel moved on). */
  shutdown() {
    this.closed = true;
    this.clearSilence();
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
  }

  private enqueue(fn: () => Promise<void>) {
    this.queue = this.queue.then(fn).catch((err) => this.d.logger.error({ err, callId: this.callId }, 'voice stream step failed'));
  }

  private tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.d.voice.tx({ requestId: randomUUID() }, undefined, fn);
  }

  private async begin(callSid: string) {
    const ready = await this.tx(async (tx) => {
      const call = (
        await tx.query<Row>(`select * from public.calls where provider = 'exotel' and provider_account_id = $1 and organization_id = $2 and provider_call_id = $3`, [
          this.account.id,
          this.account.orgId,
          callSid,
        ])
      ).rows[0];
      if (!call) return { error: 'no_call' as const };
      const sarvam = (
        await tx.query<Row>(
          `select id from public.provider_accounts where organization_id = $1 and provider = 'sarvam' and status = 'connected' and environment = any ($2::text[]) order by created_at desc limit 1`,
          [this.account.orgId, allowedEnvironments(this.d.config)],
        )
      ).rows[0];
      const key = sarvam ? (await readCredentials(tx, this.d.config.credentialsKeyring, this.account.orgId, sarvam.id).catch(() => ({}) as Record<string, string>)).apiKey : undefined;
      if (!key) {
        await tx.query(`update public.calls set failure_reason = coalesce(failure_reason, $2) where id = $1`, [call.id, 'No connected Sarvam account for the AI voice.']);
        return { error: 'no_sarvam' as const };
      }
      await this.d.voice.applyStatus(tx, call.id, 'in_progress', { source: 'provider', payload: { stream: 'started', streamSid: this.streamSid }, dedupeKey: 'exotel:stream-start' });
      const turns = await this.d.voice.openConversation(tx, call.id);
      const cfg = parseAgentConfig(call.agent_config);
      return { callId: call.id as string, key, cfg, lines: turns.filter((t) => t.role === 'agent').map((t) => t.text) };
    });
    if ('error' in ready) {
      this.d.logger.warn({ accountId: this.account.id, reason: ready.error }, 'Exotel stream refused');
      return this.finish(1008, String(ready.error));
    }
    this.callId = ready.callId;
    this.sarvamKey = ready.key ?? '';
    this.language = ready.cfg.language;
    this.speaker = (SARVAM_SPEAKERS as readonly string[]).includes(ready.cfg.voice.voiceId) ? ready.cfg.voice.voiceId : SARVAM_DEFAULT_SPEAKER;
    await this.speak(ready.lines, false);
  }

  private async onUtterance(audio: Buffer) {
    if (this.closed || !this.callId) return;
    const r = await sarvamTranscribe(this.d.fetch, this.sarvamKey, audio, this.language);
    if ('error' in r) {
      this.d.logger.warn({ callId: this.callId, error: r.error }, 'speech-to-text failed');
      return this.armSilence();
    }
    if (!r.text) return this.armSilence();
    await this.reply(r.text);
  }

  private async reply(speech: string) {
    if (this.closed || !this.callId) return;
    const callId = this.callId;
    const turn = await this.tx((tx) => this.d.voice.takeTurn(tx, callId, speech));
    if (turn.transferTo) this.d.logger.info({ callId }, 'handoff requested; ending the AI part of the flow');
    await this.speak(turn.lines, turn.ended);
  }

  private async speak(lines: string[], end: boolean) {
    if (this.closed) return;
    const audio: Buffer[] = [];
    for (const line of lines) {
      const r = await sarvamSpeak(this.d.fetch, this.sarvamKey, line, ttsLanguage(this.language), this.speaker);
      const pcm = 'audio' in r ? wavToPcm(r.audio) : undefined;
      if (pcm) audio.push(pcm);
      else this.d.logger.warn({ callId: this.callId, error: 'error' in r ? r.error : 'unreadable audio' }, 'text-to-speech failed');
    }
    if (this.closed) return;
    const pcm = Buffer.concat(audio);
    if (!pcm.length) return end ? this.finish(1000, 'conversation ended') : this.armSilence();
    for (const c of chunk(pcm)) this.send({ event: 'media', stream_sid: this.streamSid, media: { payload: c.toString('base64') } });
    this.lastMark = `turn-${++this.marks}`;
    this.send({ event: 'mark', stream_sid: this.streamSid, mark: { name: this.lastMark } });
    this.playing = true;
    this.endAfterPlayback = end;
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    this.playbackTimer = setTimeout(() => this.playbackDone(), Math.ceil((pcm.length / BYTES_PER_SECOND) * 1000) + this.markGraceMs);
  }

  private playbackDone() {
    if (!this.playing) return;
    this.playing = false;
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    if (this.endAfterPlayback) this.finish(1000, 'conversation ended');
    else this.armSilence();
  }

  private bargeIn() {
    this.send({ event: 'clear', stream_sid: this.streamSid });
    this.playing = false;
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    // The conversation already moved on; if it was ending, end once the caller stops.
    if (this.endAfterPlayback) this.finish(1000, 'conversation ended');
  }

  private armSilence() {
    this.clearSilence();
    if (this.closed) return;
    this.silenceTimer = setTimeout(() => this.enqueue(() => this.reply('')), this.silenceMs);
  }

  private clearSilence() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private send(msg: Record<string, unknown>) {
    if (!this.closed) this.socket.send(JSON.stringify(msg));
  }

  private finish(code: number, reason: string) {
    if (this.closed) return;
    this.shutdown();
    this.socket.close(code, reason);
  }
}
