import { Bot, CalendarCheck, Pause, PhoneCall, Play, RotateCcw, Sparkles, Volume2, VolumeX } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';
import { speak, speechSupported } from './voice';

/**
 * Landing-page "trailer": a scripted, simulated AI call that plays turn by turn
 * while the CRM record fills in. Illustrative only (no real call, no real person).
 * Respects prefers-reduced-motion by showing the finished conversation.
 */
type Turn = { who: 'agent' | 'lead'; text: string; fills?: Partial<Record<FieldKey, string>> };
type FieldKey = 'interest' | 'budget' | 'location' | 'timeline' | 'outcome';

export const TRAILER_SCRIPT: Turn[] = [
  { who: 'agent', text: 'Hi Priya, this is Asha, the virtual assistant from Skyline Homes. You asked about 2BHK flats — is now a good time? This call may be recorded.' },
  { who: 'lead', text: 'Yes, go ahead.' },
  { who: 'agent', text: 'Great! Which area are you looking in, and what budget did you have in mind?' },
  { who: 'lead', text: 'Near Baner, around 80 lakh.', fills: { interest: '2BHK flat', location: 'Baner', budget: '₹80 lakh' } },
  { who: 'agent', text: 'We have two projects there within your budget. When are you planning to buy?' },
  { who: 'lead', text: 'In the next three months.', fills: { timeline: '0–3 months' } },
  { who: 'agent', text: 'Would you like a site visit? I have Saturday at 11 am or Sunday at 4 pm.' },
  { who: 'lead', text: 'Saturday works.' },
  { who: 'agent', text: 'Done — Saturday 11 am at Skyline Baner. I’ll send the details on WhatsApp. Thank you, Priya!', fills: { outcome: 'Site visit booked · Sat 11:00' } },
];

const FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: 'interest', label: 'Interest' },
  { key: 'location', label: 'Location' },
  { key: 'budget', label: 'Budget' },
  { key: 'timeline', label: 'Timeline' },
  { key: 'outcome', label: 'Outcome' },
];

const STEP_MS = 2200;
const BARS = Array.from({ length: 28 }, (_, i) => ({ delay: (i * 97) % 700, duration: 700 + ((i * 131) % 500) }));
const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

type Speaker = 'agent' | 'lead' | null;

function Avatar({ label, active, tone, children }: { label: string; active: boolean; tone: 'agent' | 'lead'; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative flex size-16 items-center justify-center">
        {active && (
          <>
            <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', tone === 'agent' ? 'bg-primary/30' : 'bg-success/30')} aria-hidden />
            <span className={cn('absolute -inset-2 animate-pulse rounded-full', tone === 'agent' ? 'bg-primary/10' : 'bg-success/10')} aria-hidden />
          </>
        )}
        <span
          className={cn(
            'relative flex size-16 items-center justify-center rounded-full text-lg font-semibold ring-4 transition-all duration-300',
            tone === 'agent' ? 'bg-primary text-primary-foreground' : 'bg-success text-white',
            active ? 'scale-105 ring-background' : 'opacity-70 ring-transparent',
          )}
        >
          {children}
        </span>
      </div>
      <span className={cn('text-xs', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>{label}</span>
    </div>
  );
}

/** Animated waveform: moves while someone speaks, flat otherwise. */
function Waveform({ speaker }: { speaker: Speaker }) {
  return (
    <div className="flex h-12 flex-1 items-center justify-center gap-0.75" aria-hidden>
      {BARS.map((b, i) => (
        <span
          key={i}
          className={cn('h-full w-1 origin-center rounded-full transition-colors duration-300', speaker === 'agent' ? 'bg-primary' : speaker === 'lead' ? 'bg-success' : 'bg-muted-foreground/30', speaker && 'animate-voice-bar')}
          style={speaker ? { animationDelay: `${b.delay}ms`, animationDuration: `${b.duration}ms` } : { transform: 'scaleY(0.12)' }}
        />
      ))}
    </div>
  );
}

/** Live call strip: who is speaking, waveform and call timer. */
function VoiceCall({ speaker, status, seconds }: { speaker: Speaker; status: string; seconds: number }) {
  return (
    <div className="border-b bg-linear-to-r from-primary/5 via-background to-success/5 px-4 py-5">
      <div className="mx-auto flex max-w-2xl items-center gap-4 sm:gap-6">
        <Avatar label="AI agent" tone="agent" active={speaker === 'agent'}>
          <Bot className="size-7" aria-hidden />
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
          <Waveform speaker={speaker} />
          <p className="text-xs text-muted-foreground" aria-live="polite">
            <span className="font-medium text-foreground">{status}</span> · <span className="tabular-nums">{clock(seconds)}</span>
          </p>
        </div>
        <Avatar label="Priya" tone="lead" active={speaker === 'lead'}>
          PS
        </Avatar>
      </div>
    </div>
  );
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AiTrailer() {
  const reduced = React.useMemo(prefersReducedMotion, []);
  const [step, setStep] = React.useState(reduced ? TRAILER_SCRIPT.length : 0);
  const [playing, setPlaying] = React.useState(!reduced);
  const [visible, setVisible] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLOListElement>(null);
  const done = step >= TRAILER_SCRIPT.length;

  // Start only when the trailer scrolls into view.
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setVisible(true), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // With sound on, each line is spoken and the call moves on when it finishes.
  const [sound, setSound] = React.useState(false);
  const canSpeak = React.useMemo(speechSupported, []);
  React.useEffect(() => {
    if (!playing || !visible || done) return;
    if (sound && step > 0) {
      const line = TRAILER_SCRIPT[step - 1]!;
      let gap: ReturnType<typeof setTimeout> | undefined;
      const cancel = speak(line.text, line.who, () => {
        gap = setTimeout(() => setStep((s) => s + 1), 350);
      });
      return () => (cancel(), clearTimeout(gap));
    }
    const t = setTimeout(() => setStep((s) => s + 1), step === 0 ? 600 : STEP_MS);
    return () => clearTimeout(t);
  }, [playing, visible, step, done, sound]);
  const toggleSound = () => {
    if (sound) return setSound(false);
    setSound(true);
    setPlaying(true);
    if (done) (setStep(0), setSeconds(0));
  };

  React.useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step]);

  // Call timer: runs while the call is connected and playing.
  const [seconds, setSeconds] = React.useState(reduced ? 47 : 0);
  const live = playing && visible && !done && step > 0;
  React.useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [live]);

  const shown = TRAILER_SCRIPT.slice(0, step);
  const fields = shown.reduce<Partial<Record<FieldKey, string>>>((acc, t) => ({ ...acc, ...t.fills }), {});
  const typing = playing && visible && !done && step > 0;
  const next = TRAILER_SCRIPT[step];
  // The person whose line was just shown is "speaking" until the next line.
  const speaker: Speaker = live ? (shown[shown.length - 1]?.who ?? null) : null;
  const voiceStatus = done ? 'Call ended' : step === 0 ? 'Ringing…' : !playing ? 'Paused' : speaker === 'agent' ? 'AI agent speaking' : 'Priya speaking';

  return (
    <section id="demo" className="scroll-mt-20 py-20" aria-labelledby="demo-title">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <Badge variant="outline"><Sparkles aria-hidden className="mr-1 size-3" />See it in action</Badge>
          <h2 id="demo-title" className="mt-4 text-3xl font-semibold tracking-tight">One call. Qualified, booked and in your CRM.</h2>
          <p className="mt-3 text-muted-foreground">Watch an AI agent call a new enquiry, ask your qualification questions and book a site visit — while the lead record updates itself.</p>
        </div>

        <div ref={ref} className="mt-10 overflow-hidden rounded-2xl border bg-card shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3">
            <div className="flex items-center gap-2 text-sm">
              <span className={cn('flex size-8 items-center justify-center rounded-full', done ? 'bg-success/15 text-success' : 'bg-primary/15 text-primary')}>
                {done ? <CalendarCheck className="size-4" aria-hidden /> : <PhoneCall className={cn('size-4', typing && 'animate-pulse')} aria-hidden />}
              </span>
              <span className="font-medium">Outbound call · Priya S.</span>
              <Badge variant={done ? 'success' : 'secondary'}>{done ? 'Completed' : step === 0 ? 'Dialing…' : 'In progress'}</Badge>
            </div>
            <div className="flex gap-1">
              {canSpeak && (
                <Button size="sm" variant={sound ? 'default' : 'outline'} aria-pressed={sound} onClick={toggleSound}>
                  {sound ? <><Volume2 aria-hidden /> Sound on</> : <><VolumeX aria-hidden /> Play with sound</>}
                </Button>
              )}
              {done ? (
                <Button size="sm" variant="outline" onClick={() => (setStep(0), setSeconds(0), setPlaying(true))}>
                  <RotateCcw aria-hidden /> Replay
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setPlaying((p) => !p)}>
                  {playing ? <><Pause aria-hidden /> Pause</> : <><Play aria-hidden /> Play</>}
                </Button>
              )}
            </div>
          </div>

          <VoiceCall speaker={speaker} status={voiceStatus} seconds={seconds} />

          <div className="grid md:grid-cols-[1fr_300px]">
            <ol ref={listRef} className="h-80 space-y-3 overflow-y-auto p-4 sm:h-96" aria-label="Demo conversation" aria-live="polite">
              {shown.map((t, i) => (
                <li key={i} className={cn('flex animate-in fade-in slide-in-from-bottom-2 duration-500', t.who === 'lead' && 'justify-end')}>
                  <div className={cn('max-w-[85%] rounded-2xl px-4 py-2 text-sm', t.who === 'agent' ? 'rounded-tl-sm bg-primary/10' : 'rounded-tr-sm bg-muted')}>
                    <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">{t.who === 'agent' ? 'AI agent' : 'Lead'}</p>
                    {t.text}
                  </div>
                </li>
              ))}
              {typing && next && (
                <li className={cn('flex', next.who === 'lead' && 'justify-end')} aria-hidden>
                  <span className="flex gap-1 rounded-2xl bg-muted px-4 py-3">
                    {[0, 150, 300].map((d) => <span key={d} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${d}ms` }} />)}
                  </span>
                </li>
              )}
            </ol>

            <aside className="border-t bg-muted/20 p-4 md:border-l md:border-t-0" aria-label="Lead record">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">CRM · lead record</p>
              <p className="mt-2 font-semibold">Priya S.</p>
              <p className="text-xs text-muted-foreground">Source: Website form</p>
              <dl className="mt-4 space-y-3 text-sm">
                {FIELDS.map((f) => (
                  <div key={f.key}>
                    <dt className="text-xs text-muted-foreground">{f.label}</dt>
                    <dd className={cn('transition-colors duration-500', fields[f.key] ? 'font-medium text-foreground' : 'text-muted-foreground/50')}>
                      {fields[f.key] ?? '—'}
                    </dd>
                  </div>
                ))}
              </dl>
              {done && <p className="mt-4 rounded-md bg-success/10 p-2 text-xs text-success">Summary, transcript and next steps saved automatically.</p>}
            </aside>
          </div>
        </div>
        <p className="mt-3 text-center text-xs text-muted-foreground">Illustrative simulation. Real calls run only on your own provider account, with consent checks and an AI disclosure.</p>
      </div>
    </section>
  );
}
