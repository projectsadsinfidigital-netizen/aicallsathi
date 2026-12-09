import { useMutation } from '@tanstack/react-query';
import {
  formatMoney,
  type BillingInterval,
  type BillingStateDTO,
  type CheckoutDTO,
  type PlanCatalogDTO,
  type PlanChangeResultDTO,
  type PlanDTO,
  type PlanPriceDTO,
  type SubscriptionDTO,
} from '@voxlead/shared-types';
import { Check, CreditCard, FlaskConical, Info } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import {
  ACCESS_STATE_LABELS,
  daysUntil,
  useBillingState,
  useInvalidateBilling,
  usePlanCatalog,
  useSubscriptionDetails,
} from '@/hooks/use-billing';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { openRazorpayCheckout } from '@/lib/razorpay';
import { cn, formatDate } from '@/lib/utils';

const PENDING_CHECKOUT_KEY = 'voxlead.pendingCheckout';
const CONFIRM_TIMEOUT_MS = 2 * 60_000;

function rememberPendingCheckout(subscriptionId: string) {
  try {
    sessionStorage.setItem(PENDING_CHECKOUT_KEY, JSON.stringify({ subscriptionId, at: Date.now() }));
  } catch {
    // storage unavailable
  }
}
function readPendingCheckout(): { subscriptionId: string; at: number } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_CHECKOUT_KEY);
    return raw ? (JSON.parse(raw) as { subscriptionId: string; at: number }) : null;
  } catch {
    return null;
  }
}
function clearPendingCheckout() {
  try {
    sessionStorage.removeItem(PENDING_CHECKOUT_KEY);
  } catch {
    // ignore
  }
}

const intervalLabel = (i: BillingInterval) => (i === 'year' ? 'year' : 'month');

export function stateBadgeVariant(state: BillingStateDTO['state']) {
  if (state === 'active' || state === 'trialing') return 'success' as const;
  if (state === 'grace' || state === 'renewal_pending' || state === 'paused') return 'warning' as const;
  if (state === 'expired') return 'destructive' as const;
  return 'secondary' as const;
}

function priceFor(plan: PlanDTO, interval: BillingInterval, currency: string | undefined): PlanPriceDTO | undefined {
  return plan.prices.find((p) => p.interval === interval && p.currency === currency && p.status === 'active');
}

/** Polls the server until a verified webhook has activated the checkout. */
function useCheckoutConfirmation(orgId: string, state: BillingStateDTO | undefined) {
  const [pending, setPending] = React.useState(() => readPendingCheckout());
  const invalidate = useInvalidateBilling(orgId);
  const confirming = !!pending && Date.now() - pending.at < CONFIRM_TIMEOUT_MS;
  const timedOut = !!pending && !confirming;

  React.useEffect(() => {
    if (pending && state?.subscriptionId === pending.subscriptionId && state.hasAccess) {
      clearPendingCheckout();
      setPending(null);
      invalidate();
      toast.success('Payment confirmed. Your subscription is active.');
    }
  }, [pending, state, invalidate]);

  const start = (subscriptionId: string) => {
    rememberPendingCheckout(subscriptionId);
    setPending(readPendingCheckout());
  };
  const dismiss = () => {
    clearPendingCheckout();
    setPending(null);
  };
  return { confirming, timedOut, start, dismiss };
}

function CurrentSubscriptionCard({
  orgId,
  state,
  subscription,
  canManage,
  canRead,
}: {
  orgId: string;
  state: BillingStateDTO;
  subscription: SubscriptionDTO | null | undefined;
  canManage: boolean;
  canRead: boolean;
}) {
  const invalidate = useInvalidateBilling(orgId);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const action = useMutation({
    mutationFn: (a: { method: 'post' | 'delete'; path: string; body?: object }) =>
      a.method === 'post' ? api.post(`/organizations/${orgId}/billing/${a.path}`, a.body) : api.delete(`/organizations/${orgId}/billing/${a.path}`),
    onSuccess: () => {
      invalidate();
      setConfirmCancel(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const run = (path: string, success: string, method: 'post' | 'delete' = 'post', body?: object) =>
    action.mutate({ method, path, body }, { onSuccess: () => toast.success(success) });

  const sub = state.subscription;
  const trialDays = daysUntil(sub?.trialEndsAt);
  const live = sub && ['trialing', 'active', 'past_due', 'paused'].includes(sub.status);
  const paid = sub && ['active', 'past_due', 'paused'].includes(sub.status);
  const isMock = subscription?.provider === 'mock' || (state.billingMode === 'mock' && !!paid);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            {state.plan ? `${state.plan.name} plan` : 'No plan yet'}
            <Badge variant={stateBadgeVariant(state.state)}>{ACCESS_STATE_LABELS[state.state]}</Badge>
          </CardTitle>
          <CardDescription>
            {subscription?.price
              ? `${formatMoney(subscription.price.amountMinor, subscription.price.currency)} per ${intervalLabel(subscription.price.interval)}${subscription.price.taxRateBps ? ' (incl. GST)' : ''}`
              : state.state === 'trialing'
                ? 'Free trial — no payment details needed.'
                : 'Choose a plan below to unlock AI Call Sathi.'}
          </CardDescription>
        </div>
        {subscription?.provider && (
          <Badge variant={subscription.provider === 'mock' ? 'warning' : 'outline'}>
            {subscription.provider === 'mock' ? 'Simulated payments' : `${subscription.provider} · ${subscription.environment}`}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {state.state === 'trialing' && trialDays !== null && (
          <p>
            Trial ends on <strong>{formatDate(sub!.trialEndsAt!)}</strong> ({trialDays} {trialDays === 1 ? 'day' : 'days'} left). Subscribe any time to keep access.
          </p>
        )}
        {sub?.currentPeriodEnd && paid && (
          <p>
            {sub.cancelAtPeriodEnd ? 'Access ends on ' : 'Renews on '}
            <strong>{formatDate(sub.currentPeriodEnd)}</strong>
          </p>
        )}
        {state.state === 'grace' && sub?.graceEndsAt && (
          <Alert variant="warning" title="Your last payment failed">
            The payment provider will retry. Access continues until {formatDate(sub.graceEndsAt)}. Update your payment method with the provider to avoid interruption.
          </Alert>
        )}
        {state.state === 'expired' && (
          <Alert variant="destructive" title="Your subscription has ended">
            Your data is kept. You can still view billing and invoices, and renew at any time below.
          </Alert>
        )}
        {state.state === 'paused' && <Alert variant="warning" title="Subscription paused">Features are unavailable while paused. Your data is kept.</Alert>}
        {subscription?.pendingChange && (
          <Alert variant="info" title={`Switching to ${subscription.pendingChange.plan.name} at renewal`}>
            From {sub?.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : 'the next renewal'}:{' '}
            {formatMoney(subscription.pendingChange.price.amountMinor, subscription.pendingChange.price.currency)} per{' '}
            {intervalLabel(subscription.pendingChange.price.interval)}.
          </Alert>
        )}
        {!canRead && <p className="text-muted-foreground">Ask an owner or admin for billing details.</p>}
      </CardContent>
      {canManage && live && (
        <CardFooter className="flex-wrap">
          {sub!.status === 'paused' ? (
            <Button size="sm" onClick={() => run('unpause', 'Subscription resumed.')} loading={action.isPending}>
              Resume subscription
            </Button>
          ) : sub!.cancelAtPeriodEnd ? (
            <Button size="sm" onClick={() => run('resume', 'Cancellation withdrawn.')} loading={action.isPending}>
              Keep my subscription
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setConfirmCancel(true)}>
              {sub!.status === 'trialing' ? 'End trial' : 'Cancel subscription'}
            </Button>
          )}
          {subscription?.pendingChange && (
            <Button size="sm" variant="ghost" onClick={() => run('scheduled-change', 'Scheduled change canceled.', 'delete')} loading={action.isPending}>
              Keep current plan
            </Button>
          )}
          {state.pauseEnabled && sub!.status === 'active' && !sub!.cancelAtPeriodEnd && (
            <Button size="sm" variant="ghost" onClick={() => run('pause', 'Subscription paused.')} loading={action.isPending}>
              Pause
            </Button>
          )}
        </CardFooter>
      )}
      {canManage && isMock && paid && state.billingMode === 'mock' && (
        <CardFooter className="flex-wrap bg-warning/5">
          <FlaskConical className="size-4 text-muted-foreground" aria-hidden />
          <span className="text-xs text-muted-foreground">Mock mode · simulate the next renewal:</span>
          <Button size="sm" variant="outline" onClick={() => run('mock/renewal', 'Simulated renewal succeeded.', 'post', { outcome: 'success' })}>
            Successful
          </Button>
          <Button size="sm" variant="outline" onClick={() => run('mock/renewal', 'Simulated renewal failed.', 'post', { outcome: 'failure' })}>
            Failed
          </Button>
        </CardFooter>
      )}
      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title={sub?.status === 'trialing' ? 'End your free trial?' : 'Cancel your subscription?'}
        description={
          sub?.status === 'trialing'
            ? 'Access ends immediately. Your data is kept and you can subscribe later.'
            : `You keep access until ${sub?.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : 'the end of the period'}. Nothing is deleted, and you can resubscribe at any time.`
        }
        confirmLabel={sub?.status === 'trialing' ? 'End trial' : 'Cancel at period end'}
        destructive
        loading={action.isPending}
        onConfirm={() => run('cancel', sub?.status === 'trialing' ? 'Trial ended.' : 'Subscription will cancel at period end.')}
      />
    </Card>
  );
}

type PlanAction =
  | { kind: 'trial'; plan: PlanDTO }
  | { kind: 'checkout'; plan: PlanDTO; price: PlanPriceDTO }
  | { kind: 'change'; plan: PlanDTO; price: PlanPriceDTO; immediate: boolean };

function PlanCard({
  plan,
  catalog,
  interval,
  state,
  subscription,
  canManage,
  onAction,
  busy,
}: {
  plan: PlanDTO;
  catalog: PlanCatalogDTO;
  interval: BillingInterval;
  state: BillingStateDTO;
  subscription: SubscriptionDTO | null | undefined;
  canManage: boolean;
  onAction: (a: PlanAction) => void;
  busy: boolean;
}) {
  const price = priceFor(plan, interval, catalog.region?.currency);
  const monthly = priceFor(plan, 'month', catalog.region?.currency);
  const annualSavings =
    interval === 'year' && price && monthly ? Math.round((1 - price.amountMinor / (monthly.amountMinor * 12)) * 100) : null;
  const paid = state.subscription && ['active', 'past_due', 'paused'].includes(state.subscription.status);
  const isCurrent = state.plan?.key === plan.key && (state.state === 'trialing' ? true : subscription?.price?.interval === interval) && state.hasAccess;
  const currentPrice = subscription?.price;
  const enabledFeatures = catalog.features.filter((f) => f.kind === 'boolean' && plan.entitlements.features[f.key]);
  const limitText = (key: string, noun: string) => {
    const v = plan.entitlements.limits[key];
    return v === null ? `Unlimited ${noun}` : v ? `${v} ${noun}` : null;
  };

  let action: React.ReactNode = null;
  if (plan.isCustom) {
    action = (
      <Button variant="outline" className="w-full" asChild>
        <Link to="../support">Contact sales</Link>
      </Button>
    );
  } else if (!price) {
    action = <p className="text-center text-xs text-muted-foreground">Not available for your billing region.</p>;
  } else if (isCurrent && state.state !== 'trialing') {
    action = (
      <Button variant="outline" className="w-full" disabled>
        <Check aria-hidden /> Current plan
      </Button>
    );
  } else if (paid && currentPrice) {
    const immediate = price.amountMinor > currentPrice.amountMinor;
    action = (
      <Button
        className="w-full"
        variant={immediate ? 'default' : 'outline'}
        disabled={!canManage || busy || state.subscription?.status !== 'active' || state.subscription.cancelAtPeriodEnd}
        onClick={() => onAction({ kind: 'change', plan, price, immediate })}
      >
        {immediate ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`}
      </Button>
    );
  } else {
    action = (
      <div className="grid gap-2">
        <Button className="w-full" disabled={!canManage || busy} onClick={() => onAction({ kind: 'checkout', plan, price })}>
          <CreditCard aria-hidden /> {state.state === 'trialing' && isCurrent ? 'Subscribe now' : `Subscribe to ${plan.name}`}
        </Button>
        {state.trialEligible && plan.trialDays > 0 && !state.subscription && (
          <Button variant="outline" className="w-full" disabled={!canManage || busy} onClick={() => onAction({ kind: 'trial', plan })}>
            Start {plan.trialDays}-day free trial
          </Button>
        )}
      </div>
    );
  }

  return (
    <Card className={cn('flex flex-col', isCurrent && 'border-primary ring-1 ring-primary')}>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          {plan.name}
          {isCurrent && <Badge>{state.state === 'trialing' ? 'Trial' : 'Current'}</Badge>}
        </CardTitle>
        <CardDescription>{plan.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1 space-y-4">
        <div>
          {plan.isCustom ? (
            <p className="text-2xl font-semibold">Custom</p>
          ) : price ? (
            <>
              <p className="text-2xl font-semibold tracking-tight">
                {formatMoney(price.amountMinor, price.currency)}
                <span className="text-sm font-normal text-muted-foreground"> / {intervalLabel(price.interval)}</span>
              </p>
              <p className="text-xs text-muted-foreground">{price.taxRateBps ? `Incl. ${price.taxRateBps / 100}% GST` : 'Taxes may apply'}</p>
              {annualSavings !== null && annualSavings > 0 && (
                <p className="text-xs font-medium text-success">
                  {formatMoney(Math.round(price.amountMinor / 12), price.currency)}/month · save {annualSavings}% vs monthly
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">—</p>
          )}
        </div>
        <ul className="space-y-1.5 text-sm">
          {[limitText('team_members', 'team members'), limitText('ai_agents', 'AI agents'), limitText('websites', 'websites')]
            .filter(Boolean)
            .map((t) => (
              <li key={t} className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> {t}
              </li>
            ))}
          {enabledFeatures.map((f) => (
            <li key={f.key} className="flex gap-2 text-muted-foreground">
              <Check className="mt-0.5 size-4 shrink-0 text-primary/60" aria-hidden /> {f.name}
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="border-t-0 pt-0">{action}</CardFooter>
    </Card>
  );
}

export function SubscriptionPage() {
  const { membership, orgId } = useCurrentMembership();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canRead = can(membership, 'billing.read');
  const canManage = can(membership, 'billing.manage') && membership?.organization.status === 'active';
  const [interval, setInterval] = React.useState<BillingInterval>('month');
  const [pendingAction, setPendingAction] = React.useState<PlanAction | null>(null);
  const invalidate = useInvalidateBilling(orgId);

  const stateQuery = useBillingState(orgId);
  const confirmation = useCheckoutConfirmation(orgId, stateQuery.data);
  const liveState = useBillingState(orgId, { refetchInterval: confirmation.confirming ? 3000 : false });
  const state = liveState.data ?? stateQuery.data;
  const catalog = usePlanCatalog(orgId);
  const details = useSubscriptionDetails(orgId, canRead);
  const subscription = details.data?.subscription;

  React.useEffect(() => {
    const result = searchParams.get('checkout');
    if (!result) return;
    if (result === 'canceled') {
      confirmation.dismiss();
      toast.info('Checkout canceled. You have not been charged.');
    }
    searchParams.delete('checkout');
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (subscription?.price) setInterval(subscription.price.interval);
  }, [subscription?.price]);

  const mutate = useMutation({
    mutationFn: async (a: PlanAction) => {
      const base = `/organizations/${orgId}/billing`;
      if (a.kind === 'trial') return { kind: 'trial' as const, sub: await api.post<SubscriptionDTO>(`${base}/trial`, { planKey: a.plan.key }) };
      if (a.kind === 'change')
        return { kind: 'change' as const, result: await api.post<PlanChangeResultDTO>(`${base}/change-plan`, { planKey: a.plan.key, interval }) };
      return { kind: 'checkout' as const, checkout: await api.post<CheckoutDTO>(`${base}/checkout`, { planKey: a.plan.key, interval }) };
    },
    onSuccess: async (r) => {
      setPendingAction(null);
      invalidate();
      if (r.kind === 'trial') toast.success(`Your free trial of ${r.sub.plan.name} has started.`);
      else if (r.kind === 'change')
        toast.success(r.result.effective === 'immediate' ? `Upgraded to ${r.result.subscription.plan.name}.` : 'Your plan will change at the next renewal.');
      else {
        const c = r.checkout;
        if (c.kind === 'mock') navigate(`mock-checkout/${c.subscriptionId}`);
        else if (c.kind === 'stripe') {
          confirmation.start(c.subscriptionId);
          window.location.assign(c.url);
        } else {
          await openRazorpayCheckout({
            ...c.razorpay,
            onSubmitted: () => {
              confirmation.start(c.subscriptionId);
              toast.info('Payment submitted. Waiting for confirmation from Razorpay…');
            },
            onDismiss: () => toast.info('Checkout closed. You have not been charged.'),
          });
        }
      }
    },
    onError: (e) => {
      setPendingAction(null);
      toast.error(errorMessage(e));
    },
  });

  if (stateQuery.error) return <ErrorState error={stateQuery.error} onRetry={() => stateQuery.refetch()} />;

  const plans = catalog.data?.plans ?? [];

  return (
    <div className="space-y-8">
      <PageHeader title="Subscription" description="Your AI Call Sathi plan and billing cycle." />

      {state?.billingMode === 'mock' && (
        <Alert variant="warning" title="Mock billing mode — payments are simulated">
          No real money moves and no payment provider is contacted. Invoices are numbered TEST-…
        </Alert>
      )}
      {confirmation.confirming && (
        <Alert variant="info" title="Confirming your payment…">
          We activate your plan as soon as the payment provider confirms the payment. This usually takes a few seconds.
        </Alert>
      )}
      {confirmation.timedOut && (
        <Alert variant="warning" title="Still waiting for payment confirmation">
          If you completed the payment, your plan will activate once the provider confirms it. You can refresh this page later.{' '}
          <button className="underline" onClick={confirmation.dismiss}>
            Dismiss
          </button>
        </Alert>
      )}

      {state ? (
        <CurrentSubscriptionCard orgId={orgId} state={state} subscription={subscription} canManage={canManage} canRead={canRead} />
      ) : (
        <Skeleton className="h-36 w-full" />
      )}

      <section className="space-y-4" aria-labelledby="plans-heading">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="plans-heading" className="text-lg font-semibold">
              Plans
            </h2>
            <p className="text-sm text-muted-foreground">
              {catalog.data?.region ? `Prices in ${catalog.data.region.currency}.` : ''} Upgrades apply immediately (prorated); downgrades apply at your next renewal.
            </p>
          </div>
          <div role="radiogroup" aria-label="Billing cycle" className="inline-flex rounded-lg border bg-muted p-1 text-sm">
            {(['month', 'year'] as const).map((i) => (
              <button
                key={i}
                role="radio"
                aria-checked={interval === i}
                onClick={() => setInterval(i)}
                className={cn('rounded-md px-3 py-1.5 font-medium transition-colors', interval === i ? 'bg-card shadow-xs' : 'text-muted-foreground')}
              >
                {i === 'month' ? 'Monthly' : 'Annual'}
              </button>
            ))}
          </div>
        </div>

        {catalog.data && !catalog.data.region && (
          <Alert variant="warning" title="Set your organization's country first">
            Your country decides the billing currency and payment provider. <Link to="../settings">Open settings</Link>
          </Alert>
        )}
        {!canManage && <Alert variant="info" title="Only owners and admins can change the plan." />}

        {catalog.error ? (
          <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />
        ) : !catalog.data || !state ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-96" />
            ))}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {plans.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                catalog={catalog.data}
                interval={interval}
                state={state}
                subscription={subscription}
                canManage={canManage}
                busy={mutate.isPending}
                onAction={(a) => (a.kind === 'trial' ? mutate.mutate(a) : setPendingAction(a))}
              />
            ))}
          </div>
        )}

        <Alert variant="info" title="Your subscription covers AI Call Sathi software only">
          Calls, AI voice minutes, WhatsApp, SMS, email and other third-party usage are billed to you directly by the provider accounts you connect.
          AI Call Sathi never charges you for that usage, and no plan includes calling credits.
        </Alert>
      </section>

      <ConfirmDialog
        open={!!pendingAction}
        onOpenChange={(o) => !o && setPendingAction(null)}
        title={
          pendingAction?.kind === 'change'
            ? pendingAction.immediate
              ? `Upgrade to ${pendingAction.plan.name}?`
              : `Switch to ${pendingAction.plan.name} at renewal?`
            : `Subscribe to ${pendingAction?.plan.name}?`
        }
        description={
          pendingAction && pendingAction.kind !== 'trial' ? (
            <>
              {formatMoney(pendingAction.price.amountMinor, pendingAction.price.currency)} per {intervalLabel(pendingAction.price.interval)}.{' '}
              {pendingAction.kind === 'change'
                ? pendingAction.immediate
                  ? 'The new plan starts now. You pay the prorated difference for the rest of this period.'
                  : `You keep your current plan until ${state?.subscription?.currentPeriodEnd ? formatDate(state.subscription.currentPeriodEnd) : 'renewal'}.`
                : catalog.data?.region?.provider === 'mock'
                  ? 'Mock mode: you will choose a simulated payment result.'
                  : `You'll pay securely with ${catalog.data?.region?.provider === 'stripe' ? 'Stripe' : 'Razorpay'}. Your plan activates when the payment is confirmed.`}
            </>
          ) : undefined
        }
        confirmLabel={pendingAction?.kind === 'change' ? 'Confirm change' : 'Continue to payment'}
        loading={mutate.isPending}
        onConfirm={() => pendingAction && mutate.mutate(pendingAction)}
      />

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Info className="size-3.5" aria-hidden /> Invoices and payment history are under <Link className="underline" to="../invoices">Invoices</Link>.
      </p>
    </div>
  );
}
