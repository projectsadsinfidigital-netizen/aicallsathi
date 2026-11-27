import type { BillingConfig } from '../../config.js';
import { MockBillingProvider } from './mock.js';
import { RazorpayBillingProvider } from './razorpay.js';
import { StripeBillingProvider } from './stripe.js';
import type { BillingProvider, PaymentProviderKey } from './types.js';

export type ProviderRegistry = Partial<Record<PaymentProviderKey, BillingProvider>>;

/**
 * Providers available in the configured billing mode. Mock mode exposes ONLY the
 * mock provider, so no real payment API can be called; sandbox/live expose the
 * real providers whose credentials are configured (validated in config.ts).
 */
export function createProviderRegistry(config: BillingConfig): ProviderRegistry {
  if (config.mode === 'mock') return { mock: new MockBillingProvider() };
  const registry: ProviderRegistry = {};
  if (config.razorpay) registry.razorpay = new RazorpayBillingProvider(config.razorpay);
  if (config.stripe) registry.stripe = new StripeBillingProvider(config.stripe);
  return registry;
}

export * from './types.js';
