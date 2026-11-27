/**
 * Pure billing arithmetic (no I/O). All money is in integer minor units.
 */
import type { BillingInterval } from '@voxlead/shared-types';

/** Adds one billing interval in UTC, clamping to the last day of shorter months. */
export function addInterval(from: Date, interval: BillingInterval, count = 1): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  if (interval === 'month') {
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + count);
  } else {
    d.setUTCDate(1);
    d.setUTCFullYear(d.getUTCFullYear() + count);
  }
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/** Splits a tax-inclusive total into subtotal + tax (e.g. 18% GST = 1800 bps). */
export function taxBreakdown(totalMinor: number, taxRateBps: number): { subtotalMinor: number; taxMinor: number; totalMinor: number } {
  if (taxRateBps <= 0) return { subtotalMinor: totalMinor, taxMinor: 0, totalMinor };
  const taxMinor = Math.round((totalMinor * taxRateBps) / (10_000 + taxRateBps));
  return { subtotalMinor: totalMinor - taxMinor, taxMinor, totalMinor };
}

export interface PriceLike {
  amountMinor: number;
  currency: string;
  interval: BillingInterval;
}

/**
 * Plan changes that cost more per billing cycle take effect immediately
 * (prorated); everything else is scheduled for the next renewal so customers
 * keep what they already paid for.
 */
export function isImmediateChange(current: PriceLike, next: PriceLike): boolean {
  return next.amountMinor > current.amountMinor;
}

/**
 * Amount due now for an immediate change, crediting unused time on the current price.
 *  - Same interval: (new − old) × remaining fraction; the period is unchanged.
 *  - Different interval: new full price − unused credit; a new period starts now.
 */
export function prorationFor(
  current: PriceLike,
  next: PriceLike,
  periodStart: Date,
  periodEnd: Date,
  now: Date,
): { amountDueMinor: number; restartsPeriod: boolean } {
  const total = periodEnd.getTime() - periodStart.getTime();
  const remaining = Math.min(Math.max(periodEnd.getTime() - now.getTime(), 0), total);
  const fraction = total > 0 ? remaining / total : 0;
  if (current.interval === next.interval) {
    return { amountDueMinor: Math.max(0, Math.round((next.amountMinor - current.amountMinor) * fraction)), restartsPeriod: false };
  }
  const credit = Math.round(current.amountMinor * fraction);
  return { amountDueMinor: Math.max(0, next.amountMinor - credit), restartsPeriod: true };
}

/** Later of two optional dates (provider events may arrive out of order). */
export function laterOf(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}
