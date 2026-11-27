import { randomBytes } from 'node:crypto';
import type { BillingProvider, ParsedWebhook } from './types.js';

const id = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;

/**
 * Mock provider (BILLING_MODE=mock, the default). Makes no network requests and
 * moves no money. Checkout results are SIMULATED from the dashboard's mock
 * checkout page, which asks the API to generate the provider event server-side;
 * the event then goes through the same processing pipeline as real webhooks.
 */
export class MockBillingProvider implements BillingProvider {
  readonly key = 'mock' as const;

  async ensurePriceRef() {
    return null;
  }

  async createCheckout() {
    return {
      providerCheckoutId: id('mock_cs'),
      providerSubscriptionId: id('mock_sub'),
      providerCustomerId: id('mock_cus'),
      client: { kind: 'mock' as const },
    };
  }

  async changePrice() {}
  async cancelAtPeriodEnd() {}
  async undoCancel() {}
  async pause() {}
  async resume() {}

  async refund() {
    return { providerRefundId: id('mock_rf'), status: 'processed' as const };
  }

  /** Mock events never arrive over HTTP. */
  verifyWebhook(): boolean {
    return false;
  }

  parseWebhook(): ParsedWebhook {
    throw new Error('Mock provider has no webhook endpoint.');
  }
}

export const newMockPaymentId = () => id('mock_pay');
export const newMockEventId = () => id('mock_evt');
