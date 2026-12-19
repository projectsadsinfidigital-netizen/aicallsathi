/**
 * Phone audio helpers for media streams: 16-bit little-endian PCM, mono, 8 kHz
 * (what Exotel's Voicebot applet sends and expects).
 */
export const SAMPLE_RATE = 8000;
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
/** 20 ms of audio. */
export const FRAME_BYTES = 320;

/** Wraps raw PCM in a WAV container (for speech-to-text uploads). */
export function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Extracts 16-bit mono PCM from a WAV file, resampled to 8 kHz if needed. Undefined if not 16-bit PCM. */
export function wavToPcm(wav: Buffer): Buffer | undefined {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return undefined;
  let rate = 0;
  let channels = 1;
  let bits = 16;
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      if (wav.readUInt16LE(body) !== 1) return undefined;
      channels = wav.readUInt16LE(body + 2);
      rate = wav.readUInt32LE(body + 4);
      bits = wav.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (bits !== 16 || !rate) return undefined;
      let pcm = wav.subarray(body, Math.min(wav.length, body + size));
      if (channels > 1) pcm = downmix(pcm, channels);
      return rate === SAMPLE_RATE ? Buffer.from(pcm) : resample(pcm, rate, SAMPLE_RATE);
    }
    off = body + size + (size % 2);
  }
  return undefined;
}

function downmix(pcm: Buffer, channels: number): Buffer {
  const frames = Math.floor(pcm.length / (2 * channels));
  const out = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += pcm.readInt16LE((i * channels + c) * 2);
    out.writeInt16LE(Math.round(sum / channels), i * 2);
  }
  return out;
}

/** Linear-interpolation resampler (good enough for speech on a phone line). */
export function resample(pcm: Buffer, from: number, to: number): Buffer {
  const inSamples = Math.floor(pcm.length / 2);
  const outSamples = Math.floor((inSamples * to) / from);
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const pos = (i * from) / to;
    const j = Math.floor(pos);
    const a = pcm.readInt16LE(Math.min(j, inSamples - 1) * 2);
    const b = pcm.readInt16LE(Math.min(j + 1, inSamples - 1) * 2);
    out.writeInt16LE(Math.round(a + (b - a) * (pos - j)), i * 2);
  }
  return out;
}

/** Root-mean-square level of a 16-bit PCM frame (0–32767). */
export function rms(frame: Buffer): number {
  const n = Math.floor(frame.length / 2);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = frame.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/** Splits audio into chunks (a multiple of 320 bytes, as Exotel requires). */
export function chunk(pcm: Buffer, size = 3200): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < pcm.length; i += size) {
    let c = pcm.subarray(i, i + size);
    if (c.length % FRAME_BYTES) c = Buffer.concat([c, Buffer.alloc(FRAME_BYTES - (c.length % FRAME_BYTES))]);
    out.push(c);
  }
  return out;
}

export interface VadOptions {
  /** RMS level that counts as speech. */
  threshold: number;
  /** Voiced frames in a row that start an utterance. */
  startFrames: number;
  /** Silent frames in a row that end it. */
  endFrames: number;
  /** Utterances shorter than this (frames) are treated as noise. */
  minFrames: number;
  /** Hard cap on one utterance (frames). */
  maxFrames: number;
}

export const DEFAULT_VAD: VadOptions = { threshold: 600, startFrames: 3, endFrames: 35, minFrames: 15, maxFrames: 750 };

/**
 * Energy-based voice activity detection: emits `start` when the caller begins
 * speaking and `end` (with the utterance audio) after a pause.
 */
export class Vad {
  private pending = Buffer.alloc(0);
  private voicedRun = 0;
  private silentRun = 0;
  private speaking = false;
  private frames: Buffer[] = [];
  private preroll: Buffer[] = [];

  constructor(private readonly o: VadOptions = DEFAULT_VAD) {}

  get isSpeaking() {
    return this.speaking;
  }

  /** Feeds audio; returns the events it produced, in order. */
  push(pcm: Buffer): Array<{ type: 'start' } | { type: 'end'; audio: Buffer }> {
    const events: Array<{ type: 'start' } | { type: 'end'; audio: Buffer }> = [];
    this.pending = Buffer.concat([this.pending, pcm]);
    while (this.pending.length >= FRAME_BYTES) {
      const frame = this.pending.subarray(0, FRAME_BYTES);
      this.pending = this.pending.subarray(FRAME_BYTES);
      const voiced = rms(frame) >= this.o.threshold;
      if (!this.speaking) {
        this.preroll.push(frame);
        if (this.preroll.length > 10) this.preroll.shift();
        this.voicedRun = voiced ? this.voicedRun + 1 : 0;
        if (this.voicedRun >= this.o.startFrames) {
          this.speaking = true;
          this.silentRun = 0;
          this.frames = [...this.preroll];
          this.preroll = [];
          events.push({ type: 'start' });
        }
        continue;
      }
      this.frames.push(frame);
      this.silentRun = voiced ? 0 : this.silentRun + 1;
      if (this.silentRun >= this.o.endFrames || this.frames.length >= this.o.maxFrames) {
        const voicedFrames = this.frames.length - this.silentRun;
        const audio = Buffer.concat(this.frames);
        this.reset();
        if (voicedFrames >= this.o.minFrames) events.push({ type: 'end', audio });
      }
    }
    return events;
  }

  reset() {
    this.speaking = false;
    this.voicedRun = 0;
    this.silentRun = 0;
    this.frames = [];
    this.preroll = [];
  }
}
