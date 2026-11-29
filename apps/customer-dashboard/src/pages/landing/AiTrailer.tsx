import { AudioLines, Bot, Brain, CalendarCheck, Check, Database, Ear, Pause, PhoneCall, Play, RotateCcw, Route, ScanSearch, Sparkles, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';
import { speak, speechSupported } from './voice';

/**
 * Landing-page "trailer": a scripted, simulated AI call that plays turn by turn and
 * shows HOW the agent works — listen → understand → extract → update CRM → decide →
 * speak — while the lead record, score and stage fill in. Available in Hinglish,
 * English and Hindi. Illustrative only (no real call, no real person). Respects
 * prefers-reduced-motion by showing the finished conversation.
 */
type FieldKey = 'interest' | 'budget' | 'location' | 'timeline' | 'outcome';
/** `note` = what the AI understood (lead turns) or decided (agent turns). `highlights` = words it picked up. */
type Turn = { who: 'agent' | 'lead'; text: string; note: string; fills?: Partial<Record<FieldKey, string>>; highlights?: string[] };
export type TrailerLang = 'hinglish' | 'en' | 'hi';

// CRM values stay as structured data whatever language is spoken.
const F = {
  qualify: { interest: '2BHK flat', location: 'Baner', budget: '₹80 lakh' },
  timeline: { timeline: '0–3 months' },
  outcome: { outcome: 'Site visit booked · Sat 11:00' },
} as const;
const NOTES = [
  'Greet, disclose AI and recording, confirm interest',
  'Agrees to talk',
  'Ask location and budget',
  'Location + budget',
  'Match projects in budget, ask timeline',
  'Purchase timeline',
  'Offer two free calendar slots',
  'Picks a slot',
  'Book the slot, send WhatsApp, close politely',
];

function script(lines: Array<[text: string, highlights?: string[]]>): Turn[] {
  return lines.map(([text, highlights], i) => ({
    who: i % 2 === 0 ? 'agent' : 'lead',
    text,
    note: NOTES[i]!,
    highlights,
    fills: i === 3 ? F.qualify : i === 5 ? F.timeline : i === 8 ? F.outcome : undefined,
  }));
}

export const TRAILER_SCRIPTS: Record<TrailerLang, Turn[]> = {
  en: script([
    ['Hi Priya, this is Asha, the virtual assistant from Adsinfi Digital Marketing. You asked about 2BHK flats — is now a good time? This call may be recorded.'],
    ['Yes, go ahead.'],
    ['Great! Which area are you looking in, and what budget did you have in mind?'],
    ['Near Baner, around 80 lakh.', ['Baner', '80 lakh']],
    ['We have two projects there within your budget. When are you planning to buy?'],
    ['In the next three months.', ['next three months']],
    ['Would you like a site visit? I have Saturday at 11 am or Sunday at 4 pm.'],
    ['Saturday works.', ['Saturday']],
    ['Done — Saturday 11 am at the Baner site. I’ll send the details on WhatsApp. Thank you, Priya!'],
  ]),
  hinglish: script([
    ['नमस्ते Priya जी, मैं Asha बोल रही हूँ, Adsinfi Digital Marketing से — आपकी virtual assistant. आपने 2BHK flats के बारे में enquiry की थी — क्या अभी बात करना ठीक रहेगा? ये call record हो सकती है।'],
    ['हाँ, बोलिए।'],
    ['Great! आप कौन से area में देख रहे हैं, और budget कितना सोचा है?'],
    ['Baner के पास, लगभग 80 lakh तक।', ['Baner', '80 lakh']],
    ['वहाँ आपके budget में हमारे दो projects हैं। आप कब तक खरीदने का plan कर रहे हैं?'],
    ['अगले तीन महीने में।', ['अगले तीन महीने']],
    ['क्या आप site visit करना चाहेंगे? Saturday 11 बजे या Sunday 4 बजे का slot available है।'],
    ['Saturday ठीक रहेगा।', ['Saturday']],
    ['Done — Saturday 11 बजे, Baner site पर। मैं details WhatsApp पर भेज देती हूँ। Thank you, Priya जी!'],
  ]),
  hi: script([
    ['नमस्ते प्रिया जी, मैं आशा बोल रही हूँ, ऐड्सइन्फ़ी डिजिटल मार्केटिंग से — आपकी वर्चुअल असिस्टेंट। आपने 2BHK फ्लैट्स के बारे में पूछताछ की थी — क्या अभी बात करना ठीक रहेगा? यह कॉल रिकॉर्ड हो सकती है।'],
    ['हाँ, बताइए।'],
    ['बहुत बढ़िया! आप किस इलाके में देख रहे हैं, और आपका बजट कितना है?'],
    ['बानेर के पास, लगभग 80 लाख तक।', ['बानेर', '80 लाख']],
    ['वहाँ आपके बजट में हमारे दो प्रोजेक्ट हैं। आप कब तक खरीदने की सोच रहे हैं?'],
    ['अगले तीन महीने में।', ['अगले तीन महीने']],
    ['क्या आप साइट विज़िट करना चाहेंगे? शनिवार सुबह 11 बजे या रविवार शाम 4 बजे का समय है।'],
    ['शनिवार ठीक रहेगा।', ['शनिवार']],
    ['हो गया — शनिवार सुबह 11 बजे, बानेर साइट पर। मैं जानकारी WhatsApp पर भेज देती हूँ। धन्यवाद, प्रिया जी!'],
  ]),
};
/** English script (also used by the hero orb). */
export const TRAILER_SCRIPT = TRAILER_SCRIPTS.en;

const LANGS: Array<{ key: TrailerLang; label: string; speech: string }> = [
  { key: 'hinglish', label: 'Hinglish', speech: 'hi-IN' },
  { key: 'en', label: 'English', speech: 'en-IN' },
  { key: 'hi', label: 'हिन्दी', speech: 'hi-IN' },
];

const FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: 'interest', label: 'Interest' },
  { key: 'location', label: 'Location' },
  { key: 'budget', label: 'Budget' },
  { key: 'timeline', label: 'Timeline' },
  { key: 'outcome', label: 'Outcome' },
];

// ------------------------------------------------------------------ how the AI works
type StageKey = 'listen' | 'understand' | 'extract' | 'crm' | 'decide' | 'speak';
const STAGES: Array<{ key: StageKey; icon: LucideIcon; label: string; sub: string }> = [
  { key: 'listen', icon: Ear, label: 'Listen', sub: 'Speech → text' },
  { key: 'understand', icon: Brain, label: 'Understand', sub: 'Intent, any language' },
  { key: 'extract', icon: ScanSearch, label: 'Extract', sub: 'Budget, area, timeline' },
  { key: 'crm', icon: Database, label: 'Update CRM', sub: 'Fields, score, stage' },
  { key: 'decide', icon: Route, label: 'Decide', sub: 'Next best question' },
  { key: 'speak', icon: AudioLines, label: 'Speak', sub: 'Natural Indian voice' },
];
const LEAD_FLOW: StageKey[] = ['listen', 'understand', 'extract', 'crm'];
const AGENT_FLOW: StageKey[] = ['decide', 'speak'];
export const STAGE_MS = 450;

const STAGE_NAMES = ['New', 'Contacted', 'Qualified', 'Visit booked'] as const;
const SCORES = [12, 30, 48, 66, 84, 97];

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

/** The six-stage "how it works" strip; the current turn's stages light up in order. */
function Pipeline({ flow, stage, caption, chips }: { flow: StageKey[] | null; stage: number; caption: string; chips: Array<[string, string]> }) {
  const activeKey = flow ? flow[stage] : null;
  const doneKeys = flow ? flow.slice(0, stage) : [];
  return (
    <div className="border-b bg-muted/20 px-4 py-4" aria-label="How the AI works">
      <ol className="relative grid grid-cols-3 gap-2 sm:grid-cols-6">
        {STAGES.map((s) => {
          const active = s.key === activeKey;
          const done = doneKeys.includes(s.key);
          const inFlow = !!flow?.includes(s.key);
          return (
            <li
              key={s.key}
              aria-current={active ? 'step' : undefined}
              className={cn(
                'relative flex items-center gap-2 overflow-hidden rounded-xl border px-2.5 py-2 transition-all duration-300',
                active ? 'scale-[1.03] border-violet-500/60 bg-violet-500/10 shadow-lg shadow-violet-500/15' : done ? 'border-violet-500/30 bg-background/60' : 'bg-background/40',
                !inFlow && !active && 'opacity-55',
              )}
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors duration-300',
                  active ? 'bg-linear-to-br from-indigo-600 to-violet-600 text-white' : done ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300' : 'bg-muted text-muted-foreground',
                )}
              >
                {done ? <Check className="size-3.5" aria-hidden /> : <s.icon className={cn('size-3.5', active && 'animate-pulse')} aria-hidden />}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold">{s.label}</span>
                <span className="hidden truncate text-[10px] text-muted-foreground lg:block">{s.sub}</span>
              </span>
              {active && <span className="absolute bottom-0 h-0.5 w-6 animate-packet rounded-full bg-linear-to-r from-violet-500 to-cyan-400" aria-hidden />}
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex min-h-7 flex-wrap items-center gap-2 text-xs" aria-live="polite">
        <Sparkles className="size-3.5 shrink-0 text-violet-500" aria-hidden />
        <span key={caption} className="animate-fade-up text-muted-foreground" data-testid="pipeline-caption">{caption}</span>
        {chips.map(([k, v], i) => (
          <span key={k} className="animate-in fade-in slide-in-from-left-4 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-medium duration-500" style={{ animationDelay: `${i * 120}ms`, animationFillMode: 'both' }}>
            {k}: {v}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Lead's words with the picked-up details highlighted (sweep animation on the latest turn). */
function Highlighted({ text, words, animate }: { text: string; words?: string[]; animate: boolean }) {
  if (!words?.length) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return (
    <>
      {text.split(re).map((part, i) =>
        words.includes(part) ? (
          <mark
            key={i}
            className={cn('rounded bg-linear-to-r from-violet-500/40 to-fuchsia-500/40 bg-no-repeat px-0.5 text-inherit', animate && 'animate-mark')}
            style={{ backgroundSize: animate ? '0% 100%' : '100% 100%' }}
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 22;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative size-14 shrink-0" aria-label={`Lead score ${score}`}>
      <svg viewBox="0 0 56 56" className="size-14 -rotate-90" aria-hidden>
        <circle cx="28" cy="28" r={r} fill="none" strokeWidth="5" className="stroke-muted" />
        <circle cx="28" cy="28" r={r} fill="none" strokeWidth="5" strokeLinecap="round" stroke="url(#score-grad)" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className="transition-[stroke-dashoffset] duration-700 ease-out" />
        <defs>
          <linearGradient id="score-grad" x1="0" x2="1">
            <stop offset="0%" stopColor="#6366f1" />
            <stop offset="100%" stopColor="#22d3ee" />
          </linearGradient>
        </defs>
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold tabular-nums">{score}</span>
    </div>
  );
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AiTrailer() {
  const reduced = React.useMemo(prefersReducedMotion, []);
  const [lang, setLang] = React.useState<TrailerLang>('hinglish');
  const turns = TRAILER_SCRIPTS[lang];
  const speechLang = LANGS.find((l) => l.key === lang)!.speech;
  // step k (1..length) = line k is showing / being spoken; length + 1 = call over.
  // The call only ends after the LAST line has had its turn (spoken, with sound on).
  const [step, setStep] = React.useState(reduced ? turns.length + 1 : 0);
  const [playing, setPlaying] = React.useState(!reduced);
  const [visible, setVisible] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLOListElement>(null);
  const done = step > turns.length;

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
      const line = turns[step - 1]!;
      let gap: ReturnType<typeof setTimeout> | undefined;
      const cancel = speak(line.text, line.who, () => {
        gap = setTimeout(() => setStep((s) => s + 1), 350);
      }, speechLang);
      return () => (cancel(), clearTimeout(gap));
    }
    const t = setTimeout(() => setStep((s) => s + 1), step === 0 ? 600 : STEP_MS);
    return () => clearTimeout(t);
  }, [playing, visible, step, done, sound, turns, speechLang]);

  // Pipeline stages for the turn just shown, all scheduled at once.
  const last = step > 0 && step <= turns.length ? turns[step - 1]! : null;
  const flow = done ? null : last ? (last.who === 'lead' ? LEAD_FLOW : AGENT_FLOW) : null;
  const [stage, setStage] = React.useState(0);
  React.useEffect(() => {
    setStage(reduced || !flow ? (flow?.length ?? 1) - 1 : 0);
    if (reduced || !flow || !playing) return;
    const timers = flow.slice(1).map((_, k) => setTimeout(() => setStage(k + 1), (k + 1) * STAGE_MS));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, lang, reduced]);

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

  const restart = (nextLang = lang) => {
    setLang(nextLang);
    setStep(0);
    setSeconds(0);
    setPlaying(true);
  };
  const toggleSound = () => {
    if (sound) return setSound(false);
    setSound(true);
    setPlaying(true);
    if (done) restart();
  };

  const shown = turns.slice(0, step);
  // The latest turn's details land in the CRM once the "Update CRM" stage is reached.
  const lastSaved = !last || done || (last.who === 'lead' ? stage >= LEAD_FLOW.indexOf('crm') : stage >= AGENT_FLOW.indexOf('speak'));
  const fields = shown.reduce<Partial<Record<FieldKey, string>>>((acc, t, i) => (i < shown.length - 1 || lastSaved ? { ...acc, ...t.fills } : acc), {});
  const fresh = new Set(lastSaved && last?.fills ? Object.keys(last.fills) : []);
  const count = Object.keys(fields).length;
  const score = step === 0 ? SCORES[0]! : SCORES[Math.min(count, SCORES.length - 1)]!;
  const leadStage = fields.outcome ? 3 : fields.location && fields.budget ? 2 : step > 1 ? 1 : 0;

  const typing = playing && visible && !done && step > 0;
  const next = turns[step];
  const speaker: Speaker = live ? (last?.who ?? null) : null;
  const voiceStatus = done ? 'Call ended' : step === 0 ? 'Ringing…' : !playing ? 'Paused' : speaker === 'agent' ? 'AI agent speaking' : 'Priya speaking';

  const stageKey = flow?.[stage];
  const extracted = Object.entries(last?.fills ?? {}).map(([k, v]) => [FIELDS.find((f) => f.key === k)!.label, v] as [string, string]);
  const caption = done
    ? 'Summary, transcript and next steps saved to the lead automatically.'
    : !last
      ? 'Dialing the lead from your own number…'
      : stageKey === 'listen'
        ? `Heard: “${last.text.length > 70 ? `${last.text.slice(0, 70)}…` : last.text}”`
        : stageKey === 'understand'
          ? `Understood: ${last.note}`
          : stageKey === 'extract'
            ? extracted.length ? 'Extracted:' : 'No new details — keep the conversation going'
            : stageKey === 'crm'
              ? extracted.length ? `Saved ${extracted.length} field${extracted.length > 1 ? 's' : ''} · lead score ${score}` : 'Logged on the lead timeline'
              : stageKey === 'decide'
                ? `Next step: ${last.note}`
                : `Speaking ${LANGS.find((l) => l.key === lang)!.label} in a natural Indian voice`;
  const chips = stageKey === 'extract' ? extracted : [];
  const capturing = stageKey === 'extract' || stageKey === 'crm';

  return (
    <section id="demo" className="scroll-mt-20 py-20" aria-labelledby="demo-title">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <Badge variant="outline"><Sparkles aria-hidden className="mr-1 size-3" />See it in action</Badge>
          <h2 id="demo-title" className="mt-4 text-3xl font-semibold tracking-tight">One call. Qualified, booked and in your CRM.</h2>
          <p className="mt-3 text-muted-foreground">Watch the AI agent listen, understand, pick out the details and update the lead record live — in Hinglish, English or Hindi.</p>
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
            <div className="flex flex-wrap items-center gap-1">
              <div className="mr-1 inline-flex rounded-full border bg-background p-0.5" role="group" aria-label="Call language">
                {LANGS.map((l) => (
                  <button
                    key={l.key}
                    type="button"
                    aria-pressed={lang === l.key}
                    onClick={() => lang !== l.key && restart(l.key)}
                    className={cn('rounded-full px-3 py-1 text-xs transition-colors', lang === l.key ? 'bg-violet-600 font-medium text-white' : 'text-muted-foreground hover:text-foreground')}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
              {canSpeak && (
                <Button size="sm" variant={sound ? 'default' : 'outline'} aria-pressed={sound} onClick={toggleSound}>
                  {sound ? <><Volume2 aria-hidden /> Sound on</> : <><VolumeX aria-hidden /> Play with sound</>}
                </Button>
              )}
              {done ? (
                <Button size="sm" variant="outline" onClick={() => restart()}>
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
          <Pipeline flow={flow} stage={stage} caption={caption} chips={chips} />

          <div className="grid md:grid-cols-[1fr_320px]">
            <ol ref={listRef} className="h-80 space-y-3 overflow-y-auto p-4 sm:h-96" aria-label="Demo conversation" aria-live="polite">
              {shown.map((t, i) => (
                <li key={`${lang}-${i}`} className={cn('flex animate-in fade-in slide-in-from-bottom-2 duration-500', t.who === 'lead' && 'justify-end')}>
                  <div className={cn('max-w-[85%] rounded-2xl px-4 py-2 text-sm', t.who === 'agent' ? 'rounded-tl-sm bg-primary/10' : 'rounded-tr-sm bg-muted')}>
                    <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">{t.who === 'agent' ? 'AI agent' : 'Lead'}</p>
                    <Highlighted text={t.text} words={t.highlights} animate={i === shown.length - 1 && !reduced} />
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

            <aside className="relative border-t bg-muted/20 p-4 md:border-l md:border-t-0" aria-label="Lead record">
              {/* Data flowing from the conversation into the CRM */}
              <span
                className={cn('absolute inset-y-0 left-0 hidden w-0.5 transition-opacity duration-300 md:block', capturing ? 'animate-flow opacity-100' : 'opacity-0')}
                style={{ backgroundImage: 'linear-gradient(to bottom, rgb(139 92 246) 50%, transparent 50%)', backgroundSize: '2px 12px' }}
                aria-hidden
              />
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">CRM · lead record</p>
              <div className="mt-3 flex items-center gap-3">
                <ScoreRing score={score} />
                <div className="min-w-0">
                  <p className="font-semibold">Priya S.</p>
                  <p className="text-xs text-muted-foreground">Source: Website form · {LANGS.find((l) => l.key === lang)!.label}</p>
                </div>
              </div>
              <ol className="mt-3 flex gap-1" aria-label="Pipeline stage">
                {STAGE_NAMES.map((s, i) => (
                  <li
                    key={s}
                    aria-current={i === leadStage ? 'step' : undefined}
                    className={cn(
                      'flex-1 rounded-md px-1 py-1 text-center text-[10px] font-medium transition-all duration-500',
                      i < leadStage ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300' : i === leadStage ? 'bg-linear-to-r from-indigo-600 to-violet-600 text-white shadow' : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {s}
                  </li>
                ))}
              </ol>
              <dl className="mt-4 space-y-2 text-sm">
                {FIELDS.map((f) => {
                  const v = fields[f.key];
                  return (
                    <div key={`${f.key}-${v ?? ''}`} className={cn('rounded-lg px-2 py-1.5 transition-colors duration-500', fresh.has(f.key) ? 'animate-field-pop bg-violet-500/10' : v ? 'bg-background/50' : '')}>
                      <dt className="flex items-center justify-between text-xs text-muted-foreground">
                        {f.label}
                        {fresh.has(f.key) && <span className="rounded-full bg-violet-600 px-1.5 text-[9px] font-semibold uppercase text-white">AI</span>}
                      </dt>
                      <dd className={cn('transition-colors duration-500', v ? 'font-medium text-foreground' : 'text-muted-foreground/50')}>{v ?? '—'}</dd>
                    </div>
                  );
                })}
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
