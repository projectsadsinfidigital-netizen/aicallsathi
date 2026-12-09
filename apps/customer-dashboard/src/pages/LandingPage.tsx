import { useQuery } from '@tanstack/react-query';
import { formatMoney, type PlanDTO, type PlanFeatureDTO } from '@voxlead/shared-types';
import {
  ArrowRight,
  BarChart3,
  Bot,
  CalendarCheck,
  Check,
  ChevronDown,
  Globe,
  KeyRound,
  MessageSquare,
  PhoneCall,
  Plug,
  Rocket,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { Logo } from '@/app/AppShell';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { ThemeToggle } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { AiTrailer } from './landing/AiTrailer';
import { DemoCallSection } from './landing/DemoCall';
import { BENEFITS, GrowthCalculator } from './landing/GrowthCalculator';
import { VoiceAgentShowcase } from './landing/VoiceOrb';
import { WorkflowStory } from './landing/WorkflowStory';
import { RootRedirect } from './RootRedirect';

const FEATURES: Array<{ icon: LucideIcon; title: string; body: string }> = [
  { icon: Bot, title: 'AI voice agents', body: 'Build agents from industry templates with FAQs, knowledge and qualification questions. Version, test and publish them.' },
  { icon: PhoneCall, title: 'Calling campaigns', body: 'Call leads within calling windows, with retries, concurrency limits and automatic CRM updates after every call.' },
  { icon: Users, title: 'Built-in CRM', body: 'Leads, contacts, pipeline, tasks, notes, scoring, custom fields and CSV import/export in one place.' },
  { icon: MessageSquare, title: 'WhatsApp, SMS and email', body: 'Templates, two-way inbox, opt-outs and one-click unsubscribe, all through your own provider accounts.' },
  { icon: Workflow, title: 'Workflows', body: 'Trigger → condition → action automations with versioning and execution logs.' },
  { icon: CalendarCheck, title: 'Appointments', body: 'Calendars with working hours and slot booking, connected to your agents and workflows.' },
  { icon: Globe, title: 'Website widget', body: 'One script tag adds forms, a chatbot and cookieless analytics to your existing website.' },
  { icon: BarChart3, title: 'Reports', body: 'Lead sources, pipeline, agent performance, campaigns and messaging at a glance.' },
];

const STEPS: Array<{ icon: LucideIcon; title: string; body: string }> = [
  { icon: Plug, title: 'Connect your accounts', body: 'Link your own Twilio, WhatsApp, Meta and email accounts.' },
  { icon: Bot, title: 'Build your agent', body: 'Pick an industry template, add your FAQs and qualification questions, and test it in a live chat.' },
  { icon: Rocket, title: 'Launch and follow up', body: 'Run campaigns, let leads from forms and ads flow in, and watch calls update your CRM automatically.' },
];

const PRINCIPLES = [
  { icon: KeyRound, title: 'Your accounts, your bills', body: 'Usage is billed by your providers straight to you — AI Call Sathi never marks it up. We never ask for your passwords.' },
  { icon: ShieldCheck, title: 'Consent first', body: 'Every call and message is checked for consent, opt-outs, Do Not Contact and calling hours at the moment it is sent.' },
  { icon: Sparkles, title: 'Test safely', body: 'Test your agent in a live chat before it calls anyone. Try a sandbox or trial account first, then go live when you decide to.' },
];

const FAQ = [
  { q: 'Do I pay AI Call Sathi for calls and messages?', a: 'No. Your AI Call Sathi subscription covers the software. Calls, SMS, WhatsApp and email are billed by your own provider accounts.' },
  { q: 'Is there a free trial?', a: 'Yes — plans with a trial show it below. Build and chat-test your agents before connecting any provider.' },
  { q: 'Can I use it with my existing website?', a: 'Yes. Verify your domain, paste one script tag, and forms and the chatbot send leads straight into the CRM.' },
  { q: 'Do you guarantee legal compliance?', a: 'No software can. AI Call Sathi gives you consent records, opt-outs and calling-hour checks; you remain responsible for following the rules in your country.' },
];

const INDUSTRIES = ['Real estate', 'Education', 'Healthcare', 'Insurance', 'Automotive', 'Financial services', 'Travel', 'Solar', 'Home services', 'Recruitment'];

type Catalog = { plans: PlanDTO[]; features: PlanFeatureDTO[] };

const gradientText = 'bg-linear-to-r from-indigo-600 via-violet-600 to-cyan-500 bg-size-[200%_auto] bg-clip-text text-transparent animate-gradient-x dark:from-indigo-300 dark:via-violet-300 dark:to-cyan-300';
const brandButton = 'border-0 bg-linear-to-r from-indigo-600 to-violet-600 text-white shadow-lg shadow-violet-600/25 transition-all hover:from-indigo-500 hover:to-violet-500 hover:shadow-violet-600/40';

/** `/`: the dashboard for signed-in users, the landing page for everyone else. */
export function HomeRoute() {
  const { session, loading } = useAuth();
  if (loading) return null;
  return session ? <RootRedirect /> : <LandingPage />;
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/25 bg-violet-500/10 px-3 py-1 text-xs font-medium text-violet-700 dark:text-violet-300">
      <Sparkles className="size-3" aria-hidden />
      {children}
    </span>
  );
}

function SectionTitle({ eyebrow, title, sub }: { eyebrow: string; title: React.ReactNode; sub?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h2>
      {sub && <p className="mt-3 text-pretty text-muted-foreground">{sub}</p>}
    </div>
  );
}

function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-11 items-center justify-center rounded-xl bg-linear-to-br from-indigo-500/15 to-violet-500/15 text-violet-600 ring-1 ring-violet-500/20 dark:text-violet-300">
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

function PlanCard({ plan, features, currency, interval, featured }: { plan: PlanDTO; features: PlanFeatureDTO[]; currency: string; interval: 'month' | 'year'; featured: boolean }) {
  const price = plan.prices.find((p) => p.status === 'active' && p.currency === currency && p.interval === interval);
  const included = features.filter((f) => f.kind === 'boolean' && plan.entitlements.features[f.key]);
  const limits = features.filter((f) => f.kind === 'limit');
  return (
    <div className={cn('rounded-2xl p-px', featured ? 'bg-linear-to-b from-indigo-500 via-violet-500 to-cyan-400 shadow-2xl shadow-violet-500/20 lg:-translate-y-3' : 'bg-border')}>
      <div className="flex h-full flex-col gap-4 rounded-2xl bg-card p-6">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-lg font-semibold">{plan.name}</h3>
            {featured && <span className="rounded-full bg-violet-600 px-2.5 py-0.5 text-xs font-medium text-white">Most popular</span>}
          </div>
          {plan.description && <p className="mt-1 text-sm text-muted-foreground">{plan.description}</p>}
        </div>
        <div>
          {plan.isCustom || !price ? (
            <p className="text-4xl font-semibold">Custom</p>
          ) : (
            <p>
              <span className="text-4xl font-semibold tabular-nums">{formatMoney(price.amountMinor, price.currency)}</span>
              <span className="text-sm text-muted-foreground"> / {interval}</span>
            </p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {price && price.taxRateBps > 0 ? `Includes ${price.taxRateBps / 100}% tax. ` : ''}
            {plan.trialDays > 0 && !plan.isCustom ? `${plan.trialDays}-day free trial.` : ''}
          </p>
        </div>
        <ul className="flex-1 space-y-2 border-t pt-4 text-sm">
          {limits.map((f) => {
            const v = plan.entitlements.limits[f.key];
            return (
              <li key={f.key} className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-violet-500" aria-hidden />
                {v === null || v === undefined ? 'Unlimited' : v} {f.name.toLowerCase()}
              </li>
            );
          })}
          {included.map((f) => (
            <li key={f.key} className="flex gap-2">
              <Check className="mt-0.5 size-4 shrink-0 text-violet-500" aria-hidden />
              {f.name}
            </li>
          ))}
        </ul>
        <Button asChild variant={featured ? 'default' : 'outline'} className={cn(featured && brandButton)}>
          {plan.isCustom ? <a href="mailto:sales@aicallsathi.com">Contact sales</a> : <Link to="/register">{plan.trialDays > 0 ? 'Start free trial' : 'Get started'}</Link>}
        </Button>
      </div>
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-full border bg-card/70 p-1 backdrop-blur" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn('rounded-full px-4 py-1.5 text-sm transition-all', value === v ? 'bg-violet-600 font-medium text-white shadow' : 'text-muted-foreground hover:text-foreground')}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Pricing() {
  const [currency, setCurrency] = React.useState<'INR' | 'USD'>('INR');
  const [interval, setInterval] = React.useState<'month' | 'year'>('month');
  const q = useQuery({ queryKey: ['public', 'plans'], queryFn: ({ signal }) => api.get<Catalog>('/public/plans', signal), staleTime: 5 * 60_000 });
  const featuredKey = q.data?.plans.find((p) => p.key === 'growth')?.key ?? q.data?.plans[1]?.key;
  return (
    <section id="pricing" className="relative scroll-mt-20 py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionTitle eyebrow="Pricing" title="Simple subscription pricing" sub="Pay AI Call Sathi for the software. Pay your providers directly for calls and messages." />
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Segmented label="Billing interval" value={interval} onChange={setInterval} options={[['month', 'Monthly'], ['year', 'Yearly']]} />
          <Segmented label="Currency" value={currency} onChange={setCurrency} options={[['INR', '₹ INR'], ['USD', '$ USD']]} />
        </div>
        <div className="mt-12 grid items-stretch gap-6 md:grid-cols-2 lg:grid-cols-4">
          {q.error ? (
            <p className="col-span-full text-center text-sm text-muted-foreground">Pricing is unavailable right now. Please try again later.</p>
          ) : !q.data ? (
            [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-96 w-full rounded-2xl" />)
          ) : (
            q.data.plans.map((p) => <PlanCard key={p.id} plan={p} features={q.data.features} currency={currency} interval={interval} featured={p.key === featuredKey} />)
          )}
        </div>
      </div>
    </section>
  );
}

export function LandingPage() {
  const signedIn = !!useAuth().session;
  return (
    <div className="relative min-h-screen overflow-hidden bg-background text-foreground antialiased">
      {/* Soft brand glow behind the hero */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[900px]" aria-hidden>
        <div className="absolute -left-40 -top-48 size-[560px] animate-float-slow rounded-full bg-indigo-400/25 blur-3xl dark:bg-indigo-600/25" />
        <div className="absolute -right-40 top-10 size-[520px] animate-float-slower rounded-full bg-violet-400/25 blur-3xl dark:bg-violet-600/20" />
        <div className="absolute left-1/3 top-96 size-[420px] animate-float-slow rounded-full bg-cyan-300/25 blur-3xl dark:bg-cyan-500/15" />
        <div className="landing-grid absolute inset-0" />
      </div>

      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/70 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
          <Logo />
          <nav className="hidden flex-1 gap-6 text-sm text-muted-foreground md:flex" aria-label="Main">
            {[['#demo-call', 'Free demo call'], ['#demo', 'Demo'], ['#workflow', 'Workflow'], ['#growth', 'Growth'], ['#features', 'Features'], ['#pricing', 'Pricing'], ['#faq', 'FAQ']].map(([href, label]) => (
              <a key={href} href={href} className="transition-colors hover:text-foreground">{label}</a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <ThemeToggle />
            {signedIn ? (
              <Button asChild className={brandButton}><Link to="/">Open dashboard <ArrowRight aria-hidden /></Link></Button>
            ) : (
              <>
                <Button variant="ghost" asChild><Link to="/login">Sign in</Link></Button>
                <Button asChild className={brandButton}><Link to="/register">Start free trial</Link></Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="relative">
        {/* Hero */}
        <section className="relative py-16 sm:py-24">
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-[1.1fr_1fr]">
            <div className="text-center lg:text-left">
              <Eyebrow>AI voice calling · CRM · lead generation</Eyebrow>
              <h1 className="mt-6 text-balance text-4xl font-semibold tracking-tight sm:text-5xl lg:text-6xl">
                AI agents that <span className={gradientText}>call, qualify and book</span> your leads
              </h1>
              <p className="mx-auto mt-6 max-w-xl text-pretty text-lg text-muted-foreground lg:mx-0">
                AI Call Sathi brings AI voice agents, campaigns, WhatsApp, SMS, email, your website and a full CRM together — running on your own provider accounts, with consent checks built in.
              </p>
              <div className="mt-9 flex flex-wrap justify-center gap-3 lg:justify-start">
                <Button size="lg" asChild className={brandButton}>
                  {signedIn ? <Link to="/">Open dashboard <ArrowRight aria-hidden /></Link> : <Link to="/register">Start free trial <ArrowRight aria-hidden /></Link>}
                </Button>
                <Button size="lg" variant="outline" asChild className="bg-card/60 backdrop-blur">
                  <a href="#demo-call">
                    <PhoneCall aria-hidden /> Get a free demo call
                  </a>
                </Button>
              </div>
              <ul className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground lg:justify-start">
                {['Simulation mode included', 'Your own provider accounts', 'Consent-checked calls'].map((t) => (
                  <li key={t} className="flex items-center gap-1.5">
                    <Check className="size-4 text-violet-500" aria-hidden />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="relative mx-auto w-full max-w-md">
              <div className="pointer-events-none absolute -inset-8 rounded-[2.5rem] bg-linear-to-br from-indigo-500/20 via-violet-500/20 to-cyan-400/20 blur-2xl" aria-hidden />
              <VoiceAgentShowcase />
            </div>
          </div>
        </section>

        {/* Industry marquee */}
        <section className="border-y border-border/60 bg-card/40 py-5 backdrop-blur" aria-label="Industries">
          <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 sm:px-6">
            <p className="hidden shrink-0 text-xs font-medium uppercase tracking-wider text-muted-foreground sm:block">Businesses we help</p>
            <div className="relative flex flex-1 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
              <ul className="flex shrink-0 animate-marquee gap-10 pr-10 text-sm font-medium text-muted-foreground">
                {[...INDUSTRIES, ...INDUSTRIES].map((i, n) => (
                  <li key={n} className="flex items-center gap-10 whitespace-nowrap" aria-hidden={n >= INDUSTRIES.length}>
                    {i}
                    <span className="size-1 rounded-full bg-violet-500/60" aria-hidden />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Free demo call */}
        <section id="demo-call" className="scroll-mt-20 py-24" aria-labelledby="demo-call-title">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_1.4fr] lg:items-center">
            <div>
              <Eyebrow>Try it yourself</Eyebrow>
              <h2 id="demo-call-title" className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
                Get a <span className={gradientText}>free AI demo call</span> in your language
              </h2>
              <p className="mt-3 text-pretty text-muted-foreground">
                Pick from 10 Indian languages — English, हिन्दी, Hinglish, मराठी, ગુજરાતી, বাংলা, தமிழ், తెలుగు, ಕನ್ನಡ, മലയാളം — enter your mobile number and hear how AI Call Sathi’s AI agent qualifies a lead and books a visit.
              </p>
              <ul className="mt-6 space-y-2 text-sm">
                {['Indian voices, natural accent', 'One-time code first — only you can request a call to your number', 'One short call, no spam, no sales pressure'].map((t) => (
                  <li key={t} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-violet-500" aria-hidden />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <DemoCallSection />
          </div>
        </section>

        <AiTrailer />

        {/* Workflow story */}
        <section id="workflow" className="scroll-mt-20 py-24" aria-labelledby="workflow-title">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="mx-auto max-w-2xl text-center">
              <Eyebrow>Automation</Eyebrow>
              <h2 id="workflow-title" className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
                From form to booked visit — <span className={gradientText}>without lifting a finger</span>
              </h2>
              <p className="mt-3 text-pretty text-muted-foreground">One workflow, running on its own. Hover any step to see what happens.</p>
            </div>
            <div className="mt-14">
              <WorkflowStory />
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="scroll-mt-20 py-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <SectionTitle eyebrow="Platform" title="Everything from first touch to booked appointment" sub="One workspace for your sales team and your AI agents." />
            <div className="mt-14 grid gap-px overflow-hidden rounded-2xl border bg-border sm:grid-cols-2 lg:grid-cols-4">
              {FEATURES.map((f) => (
                <div key={f.title} className="group bg-card p-6 transition-colors duration-300 hover:bg-accent/40">
                  <IconTile icon={f.icon} />
                  <h3 className="mt-4 font-semibold">{f.title}</h3>
                  <p className="mt-1.5 text-sm text-muted-foreground">{f.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="scroll-mt-20 pb-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <SectionTitle eyebrow="How it works" title="Live in three steps" />
            <ol className="relative mt-14 grid gap-8 md:grid-cols-3">
              <span className="absolute left-[16%] right-[16%] top-6 hidden h-px bg-linear-to-r from-indigo-500/0 via-violet-500/50 to-cyan-400/0 md:block" aria-hidden />
              {STEPS.map((s, n) => (
                <li key={s.title} className="relative text-center">
                  <span className="relative mx-auto flex size-12 items-center justify-center rounded-full bg-linear-to-br from-indigo-600 to-violet-600 text-white shadow-lg shadow-violet-600/30">
                    <s.icon className="size-5" aria-hidden />
                    <span className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-background text-[11px] font-semibold text-foreground ring-1 ring-border">{n + 1}</span>
                  </span>
                  <h3 className="mt-5 font-semibold">{s.title}</h3>
                  <p className="mx-auto mt-1.5 max-w-xs text-sm text-muted-foreground">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Growth */}
        <section id="growth" className="scroll-mt-20 pb-24" aria-labelledby="growth-title">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="mx-auto max-w-2xl text-center">
              <Eyebrow>Business impact</Eyebrow>
              <h2 id="growth-title" className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
                Grow faster. <span className={gradientText}>Spend less on follow-up.</span>
              </h2>
              <p className="mt-3 text-pretty text-muted-foreground">Leads go cold fast. AI Call Sathi reaches them first, qualifies them, and hands your team the ones ready to buy.</p>
            </div>
            <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {BENEFITS.map((b) => (
                <div key={b.title} className="flex gap-4 rounded-2xl border bg-card/60 p-5 backdrop-blur transition-all duration-300 hover:-translate-y-0.5 hover:border-violet-500/40 hover:shadow-xl hover:shadow-violet-500/10">
                  <IconTile icon={b.icon} />
                  <div>
                    <h3 className="font-semibold">{b.title}</h3>
                    <p className="mt-1 text-sm text-muted-foreground">{b.body}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-16">
              <h3 className="text-center text-xl font-semibold">Estimate your growth</h3>
              <p className="mt-1 text-center text-sm text-muted-foreground">Move the sliders to match your business.</p>
              <div className="mt-8">
                <GrowthCalculator />
              </div>
            </div>
          </div>
        </section>

        {/* Trust panel (dark in both themes) */}
        <section className="px-4 sm:px-6">
          <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-linear-to-br from-slate-950 via-indigo-950 to-slate-950 px-6 py-16 text-white shadow-2xl ring-1 ring-white/10 sm:px-12">
            <div className="pointer-events-none absolute -right-24 -top-24 size-80 rounded-full bg-violet-500/30 blur-3xl" aria-hidden />
            <div className="pointer-events-none absolute -bottom-28 -left-16 size-80 rounded-full bg-cyan-500/20 blur-3xl" aria-hidden />
            <div className="landing-grid absolute inset-0 opacity-50" aria-hidden />
            <div className="relative grid gap-10 lg:grid-cols-[1fr_2fr] lg:items-center">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-violet-300">Trust & compliance</p>
                <h2 className="mt-3 text-balance text-3xl font-semibold tracking-tight">Built the responsible way</h2>
                <p className="mt-3 text-sm text-white/70">Automation you can put in front of real customers.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                {PRINCIPLES.map((p) => (
                  <div key={p.title} className="rounded-2xl border border-white/10 bg-white/5 p-5 backdrop-blur-md">
                    <p.icon className="size-5 text-violet-300" aria-hidden />
                    <h3 className="mt-3 font-semibold">{p.title}</h3>
                    <p className="mt-1.5 text-sm text-white/70">{p.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <Pricing />

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 pb-20">
          <div className="mx-auto max-w-3xl px-4 sm:px-6">
            <SectionTitle eyebrow="FAQ" title="Questions" />
            <div className="mt-10 divide-y rounded-2xl border bg-card/60 backdrop-blur">
              {FAQ.map((f) => (
                <details key={f.q} className="group p-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium">
                    {f.q}
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <p className="mt-3 text-sm text-muted-foreground">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="px-4 pb-24 sm:px-6">
          <div className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl bg-linear-to-r from-indigo-600 via-violet-600 to-indigo-600 bg-size-[200%_auto] px-6 py-16 text-center text-white shadow-2xl shadow-violet-600/20 animate-gradient-x">
            <div className="landing-grid absolute inset-0 opacity-40" aria-hidden />
            <h2 className="relative text-balance text-3xl font-semibold tracking-tight sm:text-4xl">Ready to let AI handle your first calls?</h2>
            <p className="relative mx-auto mt-3 max-w-xl text-white/80">Set up an agent in minutes and chat-test it before connecting your own provider account.</p>
            <div className="relative mt-8 flex flex-wrap justify-center gap-3">
              <Button size="lg" asChild className="bg-white text-violet-700 shadow-lg hover:bg-white/90">
                <Link to="/register">Start free trial</Link>
              </Button>
              <Button size="lg" variant="outline" asChild className="border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white">
                {signedIn ? <Link to="/">Open dashboard</Link> : <Link to="/login">Sign in</Link>}
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative border-t border-border/60 py-10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 text-sm text-muted-foreground sm:px-6">
          <Logo />
          <nav className="flex gap-5" aria-label="Footer">
            <a href="#features" className="hover:text-foreground">Features</a>
            <a href="#pricing" className="hover:text-foreground">Pricing</a>
            <a href="#faq" className="hover:text-foreground">FAQ</a>
          </nav>
          <p>© {new Date().getFullYear()} AI Call Sathi. AI Call Sathi does not guarantee legal compliance.</p>
        </div>
      </footer>
    </div>
  );
}
