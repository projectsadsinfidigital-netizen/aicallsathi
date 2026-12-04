/**
 * Sarvam AI text-to-speech (Bulbul) for live demo calls, using VoxLead's OWN key.
 * Audio is kept in memory for a few minutes under an unguessable id so Twilio can
 * fetch it with <Play>. Any failure returns undefined and the caller falls back to <Say>.
 */
import { randomBytes } from 'node:crypto';

const SARVAM_TTS_URL = 'https://api.sarvam.ai/text-to-speech';
const TTL_MS = 10 * 60_000;
const MAX_CLIPS = 500;

/** Demo language → Sarvam target language (Hinglish is spoken by the Hindi voice). */
export function sarvamLanguage(lang: string): string {
  return lang === 'hinglish' ? 'hi-IN' : lang;
}

/** Default Bulbul v3 voice (female). Others: neha, pooja, simran, kavya, ishita, shreya, ritu… */
export const SARVAM_DEFAULT_SPEAKER = 'priya';

export async function sarvamTts(fetchImpl: typeof fetch, apiKey: string, text: string, lang: string, speaker = SARVAM_DEFAULT_SPEAKER): Promise<Buffer | undefined> {
  try {
    const res = await fetchImpl(SARVAM_TTS_URL, {
      method: 'POST',
      headers: { 'api-subscription-key': apiKey, 'Content-Type': 'application/json' },
      // 8 kHz matches phone audio and keeps the clip small.
      body: JSON.stringify({ text, target_language_code: sarvamLanguage(lang), model: 'bulbul:v3', speaker, speech_sample_rate: 8000 }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { audios?: string[] };
    const b64 = json.audios?.[0];
    return b64 ? Buffer.from(b64, 'base64') : undefined;
  } catch {
    return undefined;
  }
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
