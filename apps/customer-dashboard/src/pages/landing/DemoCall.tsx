import { useMutation, useQuery } from '@tanstack/react-query';
import { DEMO_LANGUAGE_INFO, demoConversation, type DemoCallConfigDTO, type DemoCallStartedDTO, type DemoCallStatusDTO, type DemoLanguage } from '@voxlead/shared-types';
import { ArrowLeft, Check, Languages, Phone, PhoneCall, PhoneIncoming, PhoneOff, ShieldCheck, Smartphone } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Alert, Input } from '@/components/ui/primitives';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { speak, stopSpeaking } from './voice';
import { Orb, type OrbState } from './VoiceOrb';

type Step = 'language' | 'details' | 'otp' | 'call';
const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'language', label: 'Language' },
  { key: 'details', label: 'Your number' },
  { key: 'otp', label: 'Verify' },
  { key: 'call', label: 'Demo call' },
];

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.key === step);
  return (
    <ol className="flex items-center gap-2" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s.key} className="flex flex-1 items-center gap-2" aria-current={i === at ? 'step' : undefined}>
          <span
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors',
              i < at ? 'bg-violet-600 text-white' : i === at ? 'bg-violet-600/15 text-violet-700 ring-2 ring-violet-600 dark:text-violet-300' : 'bg-muted text-muted-foreground',
            )}
          >
            {i < at ? <Check className="size-4" aria-hidden /> : i + 1}
          </span>
          <span className={cn('hidden text-xs sm:block', i === at ? 'font-medium' : 'text-muted-foreground')}>{s.label}</span>
          {i < STEPS.length - 1 && <span className={cn('h-px flex-1', i < at ? 'bg-violet-600' : 'bg-border')} aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

/** In-browser demo call (simulated mode): incoming call → accept → spoken conversation. */
function BrowserCall({ language, name, onRestart }: { language: DemoLanguage; name: string; onRestart: () => void }) {
  const lines = React.useMemo(() => demoConversation(language, name), [language, name]);
  const [phase, setPhase] = React.useState<'ringing' | 'live' | 'ended'>('ringing');
  const [i, setI] = React.useState(0);
  const [thoughtAt, setThoughtAt] = React.useState(-1);
  const speechLang = DEMO_LANGUAGE_INFO[language].speechLang;
  const line = lines[i];
  // A short "thinking" beat (once) before each agent reply that follows the lead.
  const thinking = phase === 'live' && !!line && line.who === 'agent' && lines[i - 1]?.who === 'lead' && thoughtAt !== i;

  React.useEffect(() => {
    if (phase !== 'live') return;
    if (!line) return setPhase('ended');
    let t: ReturnType<typeof setTimeout> | undefined;
    if (thinking) {
      t = setTimeout(() => setThoughtAt(i), 700);
      return () => clearTimeout(t);
    }
    const cancel = speak(line.text, line.who, () => (t = setTimeout(() => setI((n) => n + 1), 300)), speechLang);
    return () => (cancel(), clearTimeout(t));
  }, [phase, i, line, thinking, speechLang]);
  React.useEffect(() => () => stopSpeaking(), []);

  const current = lines[Math.min(i, lines.length - 1)]!;
  const orb: OrbState = thinking ? 'thinking' : current.who === 'agent' ? 'speaking' : 'listening';

  if (phase === 'ringing') {
    return (
      <div className="flex flex-col items-center gap-5 py-4 text-center">
        <div className="relative flex size-24 items-center justify-center">
          <span className="absolute inset-0 animate-ripple rounded-full border-2 border-emerald-500/60" />
          <span className="absolute inset-0 animate-ripple rounded-full border-2 border-emerald-500/60 [animation-delay:0.8s]" />
          <span className="flex size-20 animate-bob items-center justify-center rounded-full bg-linear-to-br from-indigo-600 to-violet-600 text-white shadow-xl shadow-violet-600/30">
            <PhoneIncoming className="size-9" aria-hidden />
          </span>
        </div>
        <div>
          <p className="text-lg font-semibold">Incoming call · AI Call Sathi AI</p>
          <p className="text-sm text-muted-foreground">{DEMO_LANGUAGE_INFO[language].native} · Asha, AI voice assistant</p>
        </div>
        <div className="flex gap-4">
          <Button size="lg" variant="outline" className="rounded-full" onClick={onRestart}>
            <PhoneOff aria-hidden /> Decline
          </Button>
          <Button size="lg" className="rounded-full bg-emerald-600 text-white hover:bg-emerald-500" onClick={() => setPhase('live')}>
            <Phone aria-hidden /> Accept
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Turn your sound on. The voice uses your browser’s built-in {DEMO_LANGUAGE_INFO[language].label} voice.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-5 sm:grid-cols-[200px_1fr] sm:items-center">
      <div className="mx-auto w-48">
        <Orb state={phase === 'ended' ? 'thinking' : orb} />
      </div>
      <div className="min-w-0 space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {phase === 'ended' ? 'Call ended' : thinking ? 'AI agent · thinking…' : current.who === 'agent' ? 'AI agent · speaking' : 'You (sample answer)'}
        </p>
        <ol className="max-h-56 space-y-2 overflow-y-auto pr-1" aria-label="Demo call transcript" aria-live="polite">
          {lines.slice(0, Math.min(i + 1, lines.length)).map((l, n) => (
            <li key={n} className={cn('animate-fade-up rounded-2xl px-3 py-2 text-sm', l.who === 'agent' ? 'rounded-tl-sm bg-violet-500/10' : 'ml-8 rounded-tr-sm bg-muted')}>
              {l.text}
            </li>
          ))}
        </ol>
        {phase === 'ended' ? (
          <div className="flex flex-wrap gap-2">
            <Button asChild className="border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white">
              <Link to="/register">Start free trial</Link>
            </Button>
            <Button variant="outline" onClick={onRestart}>Try another language</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => (stopSpeaking(), setPhase('ended'), setI(lines.length))}>
            <PhoneOff aria-hidden /> End call
          </Button>
        )}
      </div>
    </div>
  );
}

/** Real call (live mode): polls the status while VoxLead calls the visitor. */
function LiveCall({ request, phoneMasked, onRestart }: { request: DemoCallStartedDTO; phoneMasked: string; onRestart: () => void }) {
  const q = useQuery({
    queryKey: ['demo-call', request.requestId],
    queryFn: () => api.post<DemoCallStatusDTO>(`/public/demo-call/${request.requestId}/status`, { token: request.token }),
    refetchInterval: (query) => (['completed', 'failed'].includes(query.state.data?.status ?? '') ? false : 3000),
  });
  const s = q.data?.status ?? 'calling';
  const done = s === 'completed';
  const failed = s === 'failed';
  return (
    <div className="flex flex-col items-center gap-4 py-4 text-center" aria-live="polite">
      <div className="relative flex size-24 items-center justify-center">
        {!done && !failed && <span className="absolute inset-0 animate-ripple rounded-full border-2 border-violet-500/60" />}
        <span className={cn('flex size-20 items-center justify-center rounded-full text-white shadow-xl', failed ? 'bg-destructive' : done ? 'bg-emerald-600' : 'animate-bob bg-linear-to-br from-indigo-600 to-violet-600')}>
          {done ? <Check className="size-9" aria-hidden /> : failed ? <PhoneOff className="size-9" aria-hidden /> : <PhoneCall className="size-9" aria-hidden />}
        </span>
      </div>
      {failed ? (
        <Alert variant="destructive" title={q.data?.error ?? 'The call could not be completed.'} />
      ) : done ? (
        <p className="text-lg font-semibold">Thanks for trying AI Call Sathi! Our team will be in touch.</p>
      ) : (
        <>
          <p className="text-lg font-semibold">{s === 'in_progress' ? 'You’re on the call' : `Calling ${phoneMasked} now…`}</p>
          <p className="text-sm text-muted-foreground">Pick up — Asha, our AI voice assistant, will speak in {DEMO_LANGUAGE_INFO[q.data?.language ?? 'en-IN'].label}.</p>
        </>
      )}
      {(done || failed) && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild className="border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white"><Link to="/register">Start free trial</Link></Button>
          <Button variant="outline" onClick={onRestart}>Back</Button>
        </div>
      )}
    </div>
  );
}

export function DemoCallSection() {
  const cfg = useQuery({ queryKey: ['public', 'demo-call', 'config'], queryFn: ({ signal }) => api.get<DemoCallConfigDTO>('/public/demo-call/config', signal), staleTime: 10 * 60_000 });
  const [step, setStep] = React.useState<Step>('language');
  const [language, setLanguage] = React.useState<DemoLanguage>('en-IN');
  const [name, setName] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [consent, setConsent] = React.useState(false);
  const [honeypot, setHoneypot] = React.useState('');
  const [code, setCode] = React.useState('');
  const [req, setReq] = React.useState<DemoCallStartedDTO | null>(null);
  const [resendAt, setResendAt] = React.useState(0);
  const [, force] = React.useReducer((x: number) => x + 1, 0);

  React.useEffect(() => {
    if (step !== 'otp') return;
    const t = setInterval(force, 1000);
    return () => clearInterval(t);
  }, [step]);

  const startM = useMutation({
    mutationFn: () => api.post<DemoCallStartedDTO>('/public/demo-call', { name, phone, language, consent, website: honeypot || undefined }),
    onSuccess: (r) => (setReq(r), setCode(''), setResendAt(Date.now() + 30_000), setStep('otp')),
  });
  const verifyM = useMutation({
    mutationFn: () => api.post<DemoCallStatusDTO>(`/public/demo-call/${req!.requestId}/verify`, { token: req!.token, code }),
    onSuccess: () => setStep('call'),
  });
  const resendM = useMutation({
    mutationFn: () => api.post<DemoCallStartedDTO>(`/public/demo-call/${req!.requestId}/resend`, { token: req!.token }),
    onSuccess: (r) => (setReq(r), setCode(''), setResendAt(Date.now() + 30_000)),
  });
  const restart = () => {
    stopSpeaking();
    setStep('language');
    setReq(null);
    setCode('');
    verifyM.reset();
    startM.reset();
  };

  const mode = cfg.data?.mode ?? 'simulated';
  const digits = phone.replace(/\D/g, '');
  const phoneOk = /^[6-9]\d{9}$/.test(digits.length > 10 ? digits.slice(-10) : digits);
  const wait = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  const attemptsLeft = verifyM.error instanceof ApiError ? (verifyM.error.details as { attemptsLeft?: number } | undefined)?.attemptsLeft : undefined;

  if (mode === 'off') {
    return (
      <div className="rounded-3xl border bg-card/80 p-6 text-center shadow-2xl shadow-violet-500/10 sm:p-8">
        <PhoneCall className="mx-auto size-8 text-violet-500" aria-hidden />
        <h3 className="mt-3 font-semibold">Free demo calls are coming soon</h3>
        <p className="mt-1 text-sm text-muted-foreground">Our demo line is being set up. Sign up to try AI Call Sathi with your own account in the meantime.</p>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-3xl border bg-card/80 p-5 shadow-2xl shadow-violet-500/10 backdrop-blur-xl sm:p-8">
      <div className="pointer-events-none absolute -right-20 -top-20 size-64 rounded-full bg-violet-500/15 blur-3xl" aria-hidden />
      <div className="relative space-y-6">
        <Stepper step={step} />

        {step === 'language' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Languages className="size-5 text-violet-500" aria-hidden />
              <h3 className="font-semibold">Which language should the agent speak?</h3>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" role="radiogroup" aria-label="Language">
              {(cfg.data?.languages ?? []).map((l) => (
                <button
                  key={l.code}
                  type="button"
                  role="radio"
                  aria-checked={language === l.code}
                  onClick={() => setLanguage(l.code)}
                  className={cn(
                    'rounded-xl border px-3 py-3 text-left transition-all hover:border-violet-500/50',
                    language === l.code ? 'border-violet-600 bg-violet-500/10 shadow-md shadow-violet-500/10 ring-1 ring-violet-600' : 'bg-background/60',
                  )}
                >
                  <span className="block text-base font-semibold">{l.native}</span>
                  <span className="block text-xs text-muted-foreground">{l.label}</span>
                </button>
              ))}
            </div>
            <div className="flex justify-end">
              <Button className="border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white" disabled={!cfg.data} onClick={() => setStep('details')}>
                Continue
              </Button>
            </div>
          </div>
        )}

        {step === 'details' && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              startM.mutate();
            }}
          >
            <div className="flex items-center gap-2">
              <Smartphone className="size-5 text-violet-500" aria-hidden />
              <h3 className="font-semibold">Where should we call you?</h3>
              <span className="ml-auto rounded-full bg-violet-500/10 px-2.5 py-0.5 text-xs text-violet-700 dark:text-violet-300">{DEMO_LANGUAGE_INFO[language].native}</span>
            </div>
            {startM.error && <Alert variant="destructive" title={errorMessage(startM.error)} />}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span>Your name (optional)</span>
                <Input value={name} maxLength={80} autoComplete="given-name" placeholder="Priya" onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span>Mobile number</span>
                <div className="flex">
                  <span className="flex items-center rounded-l-md border border-r-0 bg-muted px-3 text-sm text-muted-foreground">+91</span>
                  <Input className="rounded-l-none" inputMode="tel" autoComplete="tel-national" placeholder="98765 43210" maxLength={16} value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Mobile number" />
                </div>
              </label>
            </div>
            {/* Honeypot: hidden from people, filled by bots. */}
            <input type="text" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} name="website" />
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>{cfg.data?.consentText}</span>
            </label>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5" aria-hidden /> We send a one-time code first, so only you can request a call to your number. Indian mobile numbers only.
            </p>
            <div className="flex justify-between gap-2">
              <Button type="button" variant="ghost" onClick={() => setStep('language')}>
                <ArrowLeft aria-hidden /> Back
              </Button>
              <Button type="submit" className="border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white" disabled={!phoneOk || !consent} loading={startM.isPending}>
                Send code
              </Button>
            </div>
          </form>
        )}

        {step === 'otp' && req && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              verifyM.mutate();
            }}
          >
            <div>
              <h3 className="font-semibold">Enter the 6-digit code</h3>
              <p className="text-sm text-muted-foreground">Sent by SMS to {req.phoneMasked}.</p>
            </div>
            {req.devCode && (
              <Alert variant="info" title={`Preview mode: your code is ${req.devCode}`}>
                No SMS is sent while AI Call Sathi’s calling line is in preview.{' '}
                <button type="button" className="font-medium underline" onClick={() => setCode(req.devCode!)}>Fill it in</button>
              </Alert>
            )}
            {verifyM.error && <Alert variant="destructive" title={errorMessage(verifyM.error)}>{attemptsLeft !== undefined ? `${attemptsLeft} attempt(s) left.` : null}</Alert>}
            <Input
              aria-label="One-time code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className="h-14 max-w-56 text-center font-mono text-2xl tracking-[0.5em]"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className="text-sm text-muted-foreground underline-offset-2 hover:underline disabled:no-underline disabled:opacity-60" disabled={wait > 0 || resendM.isPending} onClick={() => resendM.mutate()}>
                {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
              </button>
              <Button type="submit" className="border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white" disabled={code.length !== 6} loading={verifyM.isPending}>
                <PhoneCall aria-hidden /> {mode === 'live' ? 'Verify & call me' : 'Verify & start demo'}
              </Button>
            </div>
          </form>
        )}

        {step === 'call' && req && (mode === 'live' ? <LiveCall request={req} phoneMasked={req.phoneMasked} onRestart={restart} /> : <BrowserCall language={language} name={name} onRestart={restart} />)}

        {mode === 'simulated' && step !== 'call' && (
          <p className="text-xs text-muted-foreground">Preview: the demo plays in your browser. Real phone calls start once AI Call Sathi’s calling line is switched on.</p>
        )}
      </div>
    </div>
  );
}
