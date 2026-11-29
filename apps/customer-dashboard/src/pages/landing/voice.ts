/**
 * Demo voices for the landing page, using the browser's built-in speech
 * synthesis (no network, no account). The AI agent and the lead get different
 * voices / pitch so the call is easy to follow. Only ever started by a click.
 */
export type Speaker = 'agent' | 'lead';

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined';
}

/**
 * Voices for a language (BCP-47, e.g. "hi-IN"): the exact language first, then the
 * same language from any region, preferring Indian and natural-sounding voices.
 */
export function pickVoices(lang = 'en-IN'): Partial<Record<Speaker, SpeechSynthesisVoice>> {
  const all = window.speechSynthesis.getVoices();
  const norm = (l: string) => l.replace('_', '-').toLowerCase();
  const base = lang.split('-')[0]!.toLowerCase();
  const exact = all.filter((v) => norm(v.lang) === lang.toLowerCase());
  const sameBase = all.filter((v) => norm(v.lang).split('-')[0] === base);
  const pool = exact.length ? exact : sameBase;
  const india = pool.filter((v) => /-in$/i.test(norm(v.lang)));
  const natural = (v: SpeechSynthesisVoice) => /natural|neural|online|google/i.test(v.name);
  const ranked = [...india.filter(natural), ...pool.filter(natural), ...india, ...pool];
  const agent = ranked[0];
  const lead = ranked.find((v) => v !== agent) ?? agent;
  return { agent, lead };
}

/** Text tweaks so symbols read naturally. */
export function speakable(text: string): string {
  return text.replace(/₹\s?/g, 'rupees ').replace(/–/g, ' to ').replace(/·/g, ',');
}

/**
 * Speaks one line. Calls `onEnd` once when it finishes, fails or is cut off
 * (with a safety timer in case the browser never fires "end"). Returns a cancel function.
 */
export function speak(text: string, who: Speaker, onEnd: () => void, lang = 'en-IN'): () => void {
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    clearTimeout(safety);
    onEnd();
  };
  const safety = setTimeout(done, 2500 + text.length * 90);
  if (!speechSupported()) {
    clearTimeout(safety);
    const t = setTimeout(done, 2200);
    return () => clearTimeout(t);
  }
  const synth = window.speechSynthesis;
  const u = new SpeechSynthesisUtterance(speakable(text));
  const voice = pickVoices(lang)[who];
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else u.lang = lang;
  u.rate = who === 'agent' ? 1.02 : 1.0;
  u.pitch = who === 'agent' ? 1.08 : 0.92;
  u.onend = done;
  u.onerror = done;
  synth.cancel();
  synth.speak(u);
  return () => {
    finished = true;
    clearTimeout(safety);
    synth.cancel();
  };
}

export function stopSpeaking() {
  if (speechSupported()) window.speechSynthesis.cancel();
}
