import { z } from 'zod';

/**
 * Browser-visible configuration. ONLY public values belong here:
 * the Supabase URL + anon/publishable key (protected by RLS) and the API URL.
 * Never put a service-role key or provider secret in a VITE_* variable.
 */
const schema = z.object({
  VITE_SUPABASE_URL: z.url(),
  VITE_SUPABASE_ANON_KEY: z.string().min(1),
  VITE_API_URL: z.url(),
});

export type PublicEnv = z.infer<typeof schema>;

const parsed = schema.safeParse(import.meta.env);

export const envError: string | null = parsed.success
  ? null
  : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');

export const env: PublicEnv = parsed.success
  ? parsed.data
  : { VITE_SUPABASE_URL: 'http://invalid.local', VITE_SUPABASE_ANON_KEY: 'invalid', VITE_API_URL: 'http://invalid.local' };

if (parsed.success && /service_role/i.test(atobSafe(parsed.data.VITE_SUPABASE_ANON_KEY.split('.')[1] ?? ''))) {
  // Defense in depth: refuse to run with a service-role key in the browser.
  throw new Error('VITE_SUPABASE_ANON_KEY must be the anon/publishable key, never the service-role key.');
}

function atobSafe(value: string) {
  try {
    return atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return '';
  }
}
