/**
 * Sarvam AI text-to-speech (Bulbul) for live demo calls, using VoxLead's OWN key.
 * Audio is kept in memory for a few minutes under an unguessable id so Twilio can
 * fetch it with <Play>. Any failure returns undefined and the caller falls back to <Say>.
 */
import { randomBytes } from 'node:crypto';
import { SARVAM_DEFAULT_SPEAKER } from '@voxlead/shared-types';

const SARVAM_TTS_URL = 'https://api.sarvam.ai/text-to-speech';
const TTL_MS = 10 * 60_000;
const MAX_CLIPS = 500;

/** Demo language → Sarvam target language (Hinglish is spoken by the Hindi voice). */
export function sarvamLanguage(lang: string): string {
  return lang === 'hinglish' ? 'hi-IN' : lang;
}

/** One TTS request: the WAV audio, or Sarvam's error message (shown in the admin panel). */
export async function sarvamSpeak(fetchImpl: typeof fetch, apiKey: string, text: string, lang: string, speaker = SARVAM_DEFAULT_SPEAKER): Promise<{ audio: Buffer } | { error: string }> {
  try {
    const res = await fetchImpl(SARVAM_TTS_URL, {
      method: 'POST',
      headers: { 'api-subscription-key': apiKey, 'Content-Type': 'application/json' },
      // 8 kHz matches phone audio and keeps the clip small.
      body: JSON.stringify({ text, target_language_code: sarvamLanguage(lang), model: 'bulbul:v3', speaker, speech_sample_rate: 8000 }),
      signal: AbortSignal.timeout(8_000),
    });
    const json = (await res.json().catch(() => ({}))) as { audios?: string[]; error?: { message?: string } };
    const b64 = json.audios?.[0];
    if (!res.ok || !b64) return { error: String(json.error?.message ?? `Sarvam returned HTTP ${res.status}`).slice(0, 200) };
    return { audio: Buffer.from(b64, 'base64') };
  } catch {
    return { error: 'Sarvam could not be reached.' };
  }
}

export async function sarvamTts(fetchImpl: typeof fetch, apiKey: string, text: string, lang: string, speaker?: string): Promise<Buffer | undefined> {
  const r = await sarvamSpeak(fetchImpl, apiKey, text, lang, speaker);
  return 'audio' in r ? r.audio : undefined;
}

const clips = new Map<string, { audio: Buffer; expires: number }>();

export function storeClip(audio: Buffer, now = Date.now()): string {
  for (const [k, v] of clips) if (v.expires <= now) clips.delete(k);
  while (clips.size >= MAX_CLIPS) clips.delete(clips.keys().next().value!);
  const id = randomBytes(18).toString('base64url');
  clips.set(id, { audio, expires: now + TTL_MS });
  return id;
}

export function getClip(id: string, now = Date.now()): Buffer | undefined {
  const c = clips.get(id);
  return c && c.expires > now ? c.audio : undefined;
}
