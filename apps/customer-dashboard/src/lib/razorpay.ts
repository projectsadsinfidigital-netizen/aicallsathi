/**
 * Razorpay Checkout (https://checkout.razorpay.com/v1/checkout.js), loaded only
 * when a customer in India pays. The browser receives just the public key id
 * and subscription id. The `handler` callback is NOT treated as proof of
 * payment — the subscription activates only after Razorpay's signed webhook.
 */
const SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayOptions {
  key: string;
  subscription_id: string;
  name: string;
  description: string;
  prefill?: { email?: string };
  theme?: { color?: string };
  handler: () => void;
  modal?: { ondismiss?: () => void };
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
  }
}

let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      reject(new Error('Could not load Razorpay Checkout. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export async function openRazorpayCheckout(opts: {
  keyId: string;
  subscriptionId: string;
  name: string;
  description: string;
  prefillEmail: string | null;
  onSubmitted: () => void;
  onDismiss: () => void;
}) {
  await loadScript();
  if (!window.Razorpay) throw new Error('Razorpay Checkout is unavailable.');
  new window.Razorpay({
    key: opts.keyId,
    subscription_id: opts.subscriptionId,
    name: opts.name,
    description: opts.description,
    prefill: opts.prefillEmail ? { email: opts.prefillEmail } : undefined,
    theme: { color: '#4f46e5' },
    handler: opts.onSubmitted,
    modal: { ondismiss: opts.onDismiss },
  }).open();
}
