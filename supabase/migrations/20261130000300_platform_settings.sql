-- =============================================================================
-- VoxLead — platform settings (Superadmin → Platform settings)
--
-- Lets VoxLead staff manage, from the admin panel instead of .env:
--   integration_mode  the most "real" environment customer integrations may use
--   public_api_url    the HTTPS address providers call back (webhooks)
--   demo_call         the landing-page demo line: VoxLead's OWN Twilio account
-- A row overrides the matching .env value; deleting it falls back to .env.
-- Secrets (the Twilio auth token) are stored only encrypted (AES-256-GCM with
-- CREDENTIALS_ENCRYPTION_KEY) and are never returned by the API.
-- Service role only: the API checks the Superadmin and writes the audit log.
-- =============================================================================

create table public.platform_settings (
  key        text primary key check (key in ('integration_mode', 'public_api_url', 'demo_call')),
  value      jsonb not null default '{}'::jsonb,
  -- {ciphertext, iv, authTag, keyVersion}
  secret     jsonb,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

revoke all on table public.platform_settings from anon, authenticated;
grant all on table public.platform_settings to service_role;
alter table public.platform_settings enable row level security;
-- No policies: only the service role (API) can read or write.

revoke execute on all functions in schema app from public;
