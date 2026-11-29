import { AudioLines, Mic, Sparkles, Volume2, VolumeX } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';
import { TRAILER_SCRIPT } from './AiTrailer';
import { speak, speechSupported } from './voice';

/**
 * Hero visual: an AI voice agent "orb" with a radial audio spectrum.
 * It cycles listening → thinking → speaking through a scripted (simulated) call,
 * shows live captions and the details the agent extracts. Pauses off-screen and
 * shows a still frame when the visitor prefers reduced motion.
 */
export type OrbState = 'listening' | 'thinking' | 'speaking';

const BAR_COUNT = 72;
const BARS = Array.from({ length: BAR_COUNT }, (_, i) => ({
  angle: (i * 360) / BAR_COUNT,
  delay: (i * 53) % 900,
  duration: 650 + ((i * 89) % 600),
  // A gentle "spectrum" shape: taller bars at a few points around the circle.
  height: 0.55 + 0.45 * Math.abs(Math.sin((i / BAR_COUNT) * Math.PI * 3)),
}));
export const ORB_TIMING = { listening: 2600, thinking: 900, speaking: 3200, pause: 2200 };

type Frame = { state: OrbState; line: number };

/** The sequence of frames for the script: a thinking beat before each agent line. */
export function buildFrames(): Frame[] {
  const frames: Frame[] = [];
  TRAILER_SCRIPT.forEach((t, i) => {
    if (t.who === 'agent') {
      if (i > 0) frames.push({ state: 'thinking', line: i });
      frames.push({ state: 'speaking', line: i });
    } else frames.push({ state: 'listening', line: i });
  });
  return frames;
}
const FRAMES = buildFrames();

const LABEL: Record<OrbState, string> = { listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };

function reducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The orb itself (presentational). */
export function Orb({ state, className }: { state: OrbState; className?: string }) {
  const speaking = state === 'speaking';
  const listening = state === 'listening';
  return (
    <div className={cn('relative aspect-square w-full max-w-85', className)} aria-hidden>
      {/* Ripples while speaking */}
      {speaking &&
        [0, 0.8, 1.6].map((d) => (
          <span key={d} className="absolute inset-[18%] animate-ripple rounded-full border border-violet-400/50 dark:border-violet-300/40" style={{ animationDelay: `${d}s` }} />
        ))}

      {/* Radial spectrum */}
      <div className="absolute inset-0">
        {BARS.map((b, i) => (
          <div key={i} className="absolute inset-0" style={{ transform: `rotate(${b.angle}deg)` }}>
            <span
              className={cn(
                'absolute left-1/2 top-[7%] h-[11%] w-0.75 -translate-x-1/2 origin-bottom rounded-full transition-colors duration-500',
                speaking ? 'animate-voice-bar bg-linear-to-t from-violet-500 to-cyan-400' : listening ? 'animate-voice-soft bg-linear-to-t from-emerald-500 to-teal-300' : 'bg-violet-400/40',
              )}
              style={speaking || listening ? { animationDelay: `${b.delay}ms`, animationDuration: `${b.duration}ms`, height: `${11 * b.height}%` } : { transform: 'scaleY(0.18)' }}
            />
          </div>
        ))}
      </div>

      {/* Thinking: spinning arc */}
      {state === 'thinking' && (
        <span
          className="absolute inset-[19%] animate-spin-fast rounded-full"
          style={{ background: 'conic-gradient(from 0deg, transparent 0deg, rgb(167 139 250 / 0.9) 90deg, transparent 160deg)', mask: 'radial-gradient(farthest-side, transparent calc(100% - 3px), black calc(100% - 2px))' }}
        />
      )}

      {/* Core sphere */}
      <div className="absolute inset-[22%] animate-breathe overflow-hidden rounded-full shadow-[0_0_80px_-10px] shadow-violet-500/60 ring-1 ring-white/20">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_25%,#c4b5fd_0%,#7c3aed_38%,#312e81_75%,#0f172a_100%)]" />
        <div className="absolute -inset-1/4 animate-spin-slow">
          <span className="absolute left-[8%] top-[10%] size-[60%] rounded-full bg-fuchsia-400/50 blur-2xl" />
          <span className="absolute bottom-[6%] right-[6%] size-[55%] rounded-full bg-cyan-300/50 blur-2xl" />
        </div>
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_35%_25%,rgb(255_255_255/0.55),transparent_35%)]" />
        <span className="absolute inset-0 flex items-center justify-center text-white/90">
          {listening ? <Mic className="size-9" /> : state === 'thinking' ? <Sparkles className="size-9" /> : <AudioLines className="size-9" />}
        </span>
      </div>
    </div>
  );
}

/** Animated agent panel for the hero: orb, status, captions and extracted details. */
export function VoiceAgentShowcase() {
  const reduced = React.useMemo(reducedMotion, []);
  const lastAgent = FRAMES.length - 1;
  const [i, setI] = React.useState(reduced ? lastAgent : 0);
  const [visible, setVisible] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Sound (click only): speaking and listening frames last as long as the spoken line.
  const [sound, setSound] = React.useState(false);
  const canSpeak = React.useMemo(speechSupported, []);
  const running = (!reduced || sound) && visible;
  React.useEffect(() => {
    if (!running) return;
    const f = FRAMES[i]!;
    const atEnd = i === FRAMES.length - 1;
    const next = () => setI(atEnd ? 0 : i + 1);
    if (sound && f.state !== 'thinking') {
      const line = TRAILER_SCRIPT[f.line]!;
      let gap: ReturnType<typeof setTimeout> | undefined;
      const cancel = speak(line.text, line.who, () => {
        gap = setTimeout(next, atEnd ? ORB_TIMING.pause : 300);
      });
      return () => (cancel(), clearTimeout(gap));
    }
    const t = setTimeout(next, ORB_TIMING[f.state] + (atEnd ? ORB_TIMING.pause : 0));
    return () => clearTimeout(t);
  }, [i, running, sound]);
  const toggleSound = () => {
    if (!sound) setI(0);
    setSound(!sound);
  };

  const frame = FRAMES[i]!;
  const turn = TRAILER_SCRIPT[frame.line]!;
  const details = TRAILER_SCRIPT.slice(0, frame.state === 'thinking' ? frame.line : frame.line + 1).reduce<Record<string, string>>((acc, t) => ({ ...acc, ...t.fills }), {});
  const chips = Object.entries(details);

  return (
    <div ref={ref} className="relative rounded-3xl border bg-card/70 p-5 shadow-2xl shadow-violet-500/10 backdrop-blur-xl sm:p-6">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-2 rounded-full border bg-background/60 px-2.5 py-1 font-medium">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
          </span>
          Live call · simulated
        </span>
        <span className={cn('rounded-full px-2.5 py-1 font-medium', frame.state === 'speaking' ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300' : frame.state === 'listening' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-muted text-muted-foreground')} aria-live="polite">
          {LABEL[frame.state]}
          {frame.state === 'thinking' ? '…' : ''}
        </span>
      </div>

      <div className="relative mx-auto my-4 flex justify-center">
        <Orb state={frame.state} />
        {canSpeak && (
          <button
            type="button"
            onClick={toggleSound}
            aria-pressed={sound}
            className={cn(
              'absolute bottom-1 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-lg backdrop-blur transition-colors',
              sound ? 'border-violet-500/40 bg-violet-600 text-white' : 'bg-background/80 hover:bg-background',
            )}
          >
            {sound ? <Volume2 className="size-3.5" aria-hidden /> : <VolumeX className="size-3.5" aria-hidden />}
            {sound ? 'Sound on' : 'Hear the agent'}
          </button>
        )}
      </div>

      <figure className="min-h-22 rounded-2xl border bg-background/60 p-4">
        <figcaption className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {frame.state === 'thinking' ? 'AI agent' : turn.who === 'agent' ? 'AI agent' : 'Priya (lead)'}
        </figcaption>
        <p key={`${i}`} className="mt-1 animate-fade-up text-sm leading-relaxed" data-testid="orb-caption">
          {frame.state === 'thinking' ? <span className="text-muted-foreground">Checking availability and your qualification rules…</span> : turn.text}
        </p>
      </figure>

      <div className="mt-3 flex min-h-8 flex-wrap gap-1.5" aria-label="Details captured">
        {chips.length === 0 ? (
          <span className="text-xs text-muted-foreground">Details appear here as the agent captures them.</span>
        ) : (
          chips.map(([k, v]) => (
            <span key={k} className="animate-fade-up rounded-full border border-violet-500/25 bg-violet-500/10 px-2.5 py-1 text-xs">
              <span className="text-muted-foreground capitalize">{k}:</span> <span className="font-medium">{v}</span>
            </span>
          ))
        )}
      </div>
    </div>
  );
}
