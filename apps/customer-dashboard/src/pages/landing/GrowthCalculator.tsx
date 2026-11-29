import { Clock, IndianRupee, Moon, PhoneOutgoing, Target, TrendingUp, Users, Zap, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * "Grow faster, spend less": benefit cards and an interactive estimate built
 * from the visitor's own numbers. Clearly an estimate — not a promise.
 */
export const BENEFITS: Array<{ icon: LucideIcon; title: string; body: string }> = [
  { icon: Zap, title: 'Speed to lead', body: 'New leads get a call in minutes, while they are still interested — not the next day.' },
  { icon: PhoneOutgoing, title: 'Every lead gets a call', body: 'No more enquiries lost in a spreadsheet. Campaigns retry unanswered leads automatically.' },
  { icon: Moon, title: 'Works around the clock', body: 'Evening and weekend leads are followed up inside the calling hours you allow.' },
  { icon: Target, title: 'Your team closes, AI qualifies', body: 'Sales time goes to booked, qualified leads with a summary and transcript ready.' },
  { icon: TrendingUp, title: 'Scale without hiring', body: 'Handle a spike in leads by raising campaign concurrency instead of adding headcount.' },
  { icon: Users, title: 'One view of every lead', body: 'Calls, WhatsApp, SMS, email and website activity on one timeline in your CRM.' },
];

export interface GrowthInputs {
  leads: number; // leads per month
  teamReach: number; // % your team reaches today
  aiReach: number; // % reached with AI calling + retries (assumption)
  conversion: number; // % of reached leads that buy
  dealValue: number; // average deal value (₹)
  minutesPerLead: number; // team minutes spent on first contact / qualification per lead
  hourlyCost: number; // team cost per hour (₹)
}
export const DEFAULT_INPUTS: GrowthInputs = { leads: 1000, teamReach: 40, aiReach: 70, conversion: 3, dealValue: 50_000, minutesPerLead: 8, hourlyCost: 300 };

export function estimateGrowth(i: GrowthInputs) {
  const reachedToday = (i.leads * i.teamReach) / 100;
  const reachedWithAi = (i.leads * Math.max(i.aiReach, i.teamReach)) / 100;
  const extraReached = reachedWithAi - reachedToday;
  const extraDeals = (extraReached * i.conversion) / 100;
  const extraRevenue = extraDeals * i.dealValue;
  const hoursSaved = (reachedWithAi * i.minutesPerLead) / 60;
  const costSaved = hoursSaved * i.hourlyCost;
  return {
    extraReached: Math.round(extraReached),
    extraDeals: Math.round(extraDeals * 10) / 10,
    extraRevenue: Math.round(extraRevenue),
    hoursSaved: Math.round(hoursSaved),
    costSaved: Math.round(costSaved),
  };
}

const inr = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);
const num = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(n);

/** Counts up smoothly to the target value. */
function useCountUp(target: number, ms = 600) {
  const [v, setV] = React.useState(target);
  const from = React.useRef(target);
  React.useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return setV(target);
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      setV(a + (target - a) * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Slider({ id, label, value, min, max, step, suffix, prefix, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; suffix?: string; prefix?: string; onChange: (v: number) => void }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm">{label}</label>
        <span className="text-sm font-semibold tabular-nums">
          {prefix}
          {num(value)}
          {suffix}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 h-2 w-full cursor-pointer appearance-none rounded-full accent-violet-600"
        style={{ background: `linear-gradient(to right, rgb(124 58 237) ${pct}%, color-mix(in oklch, var(--muted-foreground) 25%, transparent) ${pct}%)` }}
      />
    </div>
  );
}

function Result({ icon: Icon, label, value, format, highlight }: { icon: LucideIcon; label: string; value: number; format: (n: number) => string; highlight?: boolean }) {
  const shown = useCountUp(value);
  return (
    <div className={cn('rounded-2xl border p-4', highlight ? 'border-transparent bg-linear-to-br from-indigo-600 to-violet-600 text-white shadow-xl shadow-violet-600/25' : 'bg-background/60')}>
      <Icon className={cn('size-5', highlight ? 'text-white/80' : 'text-violet-500')} aria-hidden />
      <p className="mt-3 text-2xl font-semibold tabular-nums" data-testid={`result-${label}`}>{format(shown)}</p>
      <p className={cn('text-xs', highlight ? 'text-white/80' : 'text-muted-foreground')}>{label}</p>
    </div>
  );
}

export function GrowthCalculator() {
  const [i, setI] = React.useState<GrowthInputs>(DEFAULT_INPUTS);
  const set = (k: keyof GrowthInputs) => (v: number) => setI((p) => ({ ...p, [k]: v }));
  const r = estimateGrowth(i);
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.1fr]">
      <div className="space-y-5 rounded-3xl border bg-card/70 p-6 backdrop-blur sm:p-8">
        <h3 className="font-semibold">Your numbers</h3>
        <Slider id="g-leads" label="New leads per month" value={i.leads} min={100} max={20_000} step={100} onChange={set('leads')} />
        <Slider id="g-team" label="Leads your team reaches today" value={i.teamReach} min={5} max={100} step={5} suffix="%" onChange={set('teamReach')} />
        <Slider id="g-ai" label="Leads reached with AI calling + retries" value={i.aiReach} min={5} max={100} step={5} suffix="%" onChange={set('aiReach')} />
        <Slider id="g-conv" label="Reached leads that become customers" value={i.conversion} min={0.5} max={30} step={0.5} suffix="%" onChange={set('conversion')} />
        <Slider id="g-deal" label="Average deal value" value={i.dealValue} min={1000} max={1_000_000} step={1000} prefix="₹" onChange={set('dealValue')} />
        <Slider id="g-min" label="Team minutes per first call" value={i.minutesPerLead} min={2} max={30} step={1} suffix=" min" onChange={set('minutesPerLead')} />
        <Slider id="g-cost" label="Team cost per hour" value={i.hourlyCost} min={100} max={3000} step={50} prefix="₹" onChange={set('hourlyCost')} />
      </div>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <Result icon={TrendingUp} label="Extra revenue per month" value={r.extraRevenue} format={(n) => inr(n)} highlight />
          </div>
          <Result icon={PhoneOutgoing} label="More leads reached" value={r.extraReached} format={(n) => num(Math.round(n))} />
          <Result icon={Target} label="Extra customers" value={r.extraDeals} format={(n) => num(Math.round(n * 10) / 10)} />
          <Result icon={Clock} label="Team hours freed" value={r.hoursSaved} format={(n) => num(Math.round(n))} />
          <Result icon={IndianRupee} label="Team time value" value={r.costSaved} format={(n) => inr(n)} />
        </div>
        <p className="text-xs text-muted-foreground">
          An estimate from the numbers above — not a guarantee. Results depend on your leads, offer and team. Calls and messages are billed separately by your own provider accounts.
        </p>
      </div>
    </div>
  );
}
