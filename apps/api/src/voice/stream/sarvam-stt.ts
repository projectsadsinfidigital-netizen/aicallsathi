/**
 * Sarvam speech-to-text (Saarika) with the CUSTOMER's own Sarvam key:
 * POST https://api.sarvam.ai/speech-to-text, multipart `file` (WAV), `model`,
 * `language_code`; header api-subscription-key. Response `{ transcript }`.
 */
import { pcmToWav } from './audio.js';

const SARVAM_STT_URL = 'https://api.sarvam.ai/speech-to-text';
export const SARVAM_STT_MODEL = 'saarika:v2.5';

/** Agent language → Sarvam language code (English variants use the Indian English model). */
export const sttLanguage = (lang: string) => (lang.startsWith('en-') ? 'en-IN' : lang);

export async function sarvamTranscribe(fetchImpl: typeof fetch, apiKey: string, pcm: Buffer, lang: string): Promise<{ text: string } | { error: string }> {
  try {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pcmToWav(pcm))], { type: 'audio/wav' }), 'speech.wav');
    form.append('model', SARVAM_STT_MODEL);
    form.append('language_code', sttLanguage(lang));
    const res = await fetchImpl(SARVAM_STT_URL, { method: 'POST', headers: { 'api-subscription-key': apiKey }, body: form, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json().catch(() => ({}))) as { transcript?: string; error?: { message?: string } };
    if (!res.ok || typeof json.transcript !== 'string') return { error: String(json.error?.message ?? `Sarvam returned HTTP ${res.status}`).slice(0, 200) };
    return { text: json.transcript.trim() };
  } catch {
    return { error: 'Sarvam could not be reached.' };
  }
}
