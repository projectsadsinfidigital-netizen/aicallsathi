import { BellRing, Bot, CalendarCheck, CheckCircle2, Database, Globe, MessageSquare, ShieldCheck, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * "How a workflow runs": an animated timeline of one automated workflow, from a
 * new website lead to a booked, confirmed and reminded visit. Example timing only.
 */
export const WORKFLOW_STEPS: Array<{ icon: LucideIcon; time: string; title: string; detail: string; tag: string }> = [
  { icon: Globe, time: '0:00', title: 'New lead arrives', detail: 'Priya fills the form on your website (or a Meta / Google lead ad) and ticks the consent box.', tag: 'Trigger' },
  { icon: Database, time: '0:00', title: 'Added to your CRM', detail: 'Contact created, source and UTM saved, lead scored and assigned automatically.', tag: 'CRM' },
  { icon: ShieldCheck, time: '0:01', title: 'Compliance check', detail: 'Consent, Do Not Contact, opt-outs and calling hours are checked before anything is sent.', tag: 'Condition' },
  { icon: Bot, time: '0:02', title: 'AI agent calls', detail: 'Your agent calls from your own number, introduces itself as an AI assistant and qualifies the lead.', tag: 'Action' },
  { icon: CalendarCheck, time: '0:05', title: 'Visit booked', detail: 'A free slot is booked on your calendar; budget, location and timeline are saved to the lead.', tag: 'Action' },
  { icon: MessageSquare, time: '0:06', title: 'WhatsApp confirmation', detail: 'An approved template confirms the time and address from your WhatsApp Business account.', tag: 'Action' },
  { icon: BellRing, time: 'Day −1', title: 'Reminder sent', detail: 'A reminder goes out the day before; if Priya cancels, the slot frees up and your team is told.', tag: 'Schedule' },
  { icon: CheckCircle2, time: 'After', title: 'Team follows up', detail: 'Your sales team gets a qualified, booked lead with the summary and full transcript.', tag: 'Outcome' },
];
export const WORKFLOW_STEP_MS = 1800;

function reducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function WorkflowStory() {
  const reduced = React.useMemo(reducedMotion, []);
  const last = WORKFLOW_STEPS.length - 1;
  const [active, setActive] = React.useState(reduced ? last : 0);
  const [visible, setVisible] = React.useState(false);
  const [hover, setHover] = React.useState<number | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  React.useEffect(() => {
    if (reduced || !visible || hover !== null) return;
    const t = setTimeout(() => setActive((a) => (a >= last ? 0 : a + 1)), active >= last ? WORKFLOW_STEP_MS * 2 : WORKFLOW_STEP_MS);
    return () => clearTimeout(t);
  }, [active, visible, reduced, hover, last]);

  const shown = hover ?? active;
  const progress = (shown / last) * 100;
  const step = WORKFLOW_STEPS[shown]!;

  return (
    <div ref={ref} className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:items-start">
      {/* Timeline */}
      <ol className="relative space-y-1" aria-label="Workflow steps">
        <span className="absolute bottom-5 left-5.5 top-5 w-px bg-border" aria-hidden />
        <span className="absolute left-5.5 top-5 w-px bg-linear-to-b from-indigo-500 via-violet-500 to-cyan-400 transition-all duration-700" style={{ height: `calc((100% - 2.5rem) * ${progress / 100})` }} aria-hidden />
        {WORKFLOW_STEPS.map((s, n) => {
          const state = n < shown ? 'done' : n === shown ? 'active' : 'todo';
          return (
            <li key={s.title}>
              <button
                type="button"
                onMouseEnter={() => setHover(n)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(n)}
                onBlur={() => setHover(null)}
                onClick={() => setActive(n)}
                aria-current={state === 'active' ? 'step' : undefined}
                className={cn('relative flex w-full items-center gap-4 rounded-xl p-2 text-left transition-colors', state === 'active' && 'bg-violet-500/10')}
              >
                <span
                  className={cn(
                    'relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2 transition-all duration-500',
                    state === 'todo' && 'border-border bg-background text-muted-foreground',
                    state === 'done' && 'border-violet-500 bg-violet-500 text-white',
                    state === 'active' && 'scale-110 border-violet-500 bg-background text-violet-600 shadow-[0_0_0_6px] shadow-violet-500/20 dark:text-violet-300',
                  )}
                >
                  {state === 'done' ? <CheckCircle2 className="size-4" aria-hidden /> : <s.icon className="size-3.5" aria-hidden />}
                </span>
                <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{s.time}</span>
                <span className={cn('flex-1 text-sm', state === 'todo' ? 'text-muted-foreground' : 'font-medium')}>{s.title}</span>
                <span className="hidden rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground sm:inline">{s.tag}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* Detail card */}
      <div className="lg:sticky lg:top-24">
        <div className="relative overflow-hidden rounded-3xl border bg-card/70 p-6 shadow-2xl shadow-violet-500/10 backdrop-blur-xl sm:p-8">
          <div className="pointer-events-none absolute -right-16 -top-16 size-56 rounded-full bg-violet-500/15 blur-3xl" aria-hidden />
          <div key={shown} className="relative animate-fade-up" aria-live="polite">
            <div className="flex items-center gap-3">
              <span className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-600 to-violet-600 text-white shadow-lg shadow-violet-600/30">
                <step.icon className="size-6" aria-hidden />
              </span>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-violet-600 dark:text-violet-300">
                  Step {shown + 1} of {WORKFLOW_STEPS.length} · {step.tag}
                </p>
                <h3 className="text-xl font-semibold" data-testid="workflow-title">{step.title}</h3>
              </div>
            </div>
            <p className="mt-4 text-muted-foreground">{step.detail}</p>
          </div>
          <div className="relative mt-6 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            <span className="absolute inset-y-0 left-0 rounded-full bg-linear-to-r from-indigo-500 via-violet-500 to-cyan-400 transition-all duration-700" style={{ width: `${Math.max(progress, 4)}%` }} />
          </div>
          <div className="relative mt-6 grid grid-cols-3 gap-3 text-center">
            {[['0', 'manual steps'], ['6 min', 'lead to booking'], ['24/7', 'runs any hour']].map(([n, l]) => (
              <div key={l} className="rounded-xl border bg-background/60 p-3">
                <p className="text-lg font-semibold">{n}</p>
                <p className="text-[11px] text-muted-foreground">{l}</p>
              </div>
            ))}
          </div>
          <p className="relative mt-4 text-xs text-muted-foreground">Example timing for this workflow. You choose the triggers, conditions, waits and actions in the workflow builder.</p>
        </div>
      </div>
    </div>
  );
}
