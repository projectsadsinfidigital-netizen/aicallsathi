import { DEMO_LANGUAGES } from '@voxlead/shared-types';
import { z } from 'zod';

/** "98765 43210", "+91-98765-43210", "098765 43210" → "+919876543210". Indian mobiles only. */
export function normalizeIndianMobile(input: string): string | null {
  let d = input.replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.startsWith('0091')) d = d.slice(4);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

const token = z.string().min(20).max(100);

export const demoCallStartSchema = z.object({
  name: z.string().trim().max(80).optional().default(''),
  phone: z
    .string()
    .max(30)
    .transform((v, ctx) => {
      const p = normalizeIndianMobile(v);
      if (!p) {
        ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit Indian mobile number' });
        return z.NEVER;
      }
      return p;
    }),
  language: z.enum(DEMO_LANGUAGES),
  /** The visitor ticked the consent box (calls are never placed without it). */
  consent: z.literal(true, { message: 'Please agree to receive the demo call' }),
  /** Honeypot: hidden field people never fill. */
  website: z.string().max(200).optional(),
});

export const demoCallVerifySchema = z.object({ token, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const demoCallTokenSchema = z.object({ token });
