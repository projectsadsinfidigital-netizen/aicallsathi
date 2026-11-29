-- =============================================================================
-- VoxLead — landing-page demo calls
--
-- A visitor asks for a demo call: chooses a language, enters an Indian mobile
-- number, ticks consent, and proves the number is theirs with an SMS OTP. Only
-- then does VoxLead call them, from VoxLead's OWN telephony account (configured
-- on the server; simulated in the browser by default).
-- These rows are VoxLead's own prospects (not tenant data): Superadmins can read
-- them; every write goes through the API (service role). IP addresses are stored
-- only as a salted hash, for rate limiting.
-- =============================================================================

create table public.demo_call_requests (
  id                uuid primary key default gen_random_uuid(),
  name              text check (char_length(name) <= 80),
  phone_e164        text not null check (phone_e164 ~ '^\+91[6-9][0-9]{9}$'),
  language          text not null check (language in ('en-IN', 'hi-IN', 'hinglish', 'mr-IN', 'gu-IN', 'bn-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN')),
  mode              text not null check (mode in ('simulated', 'live')),
  status            text not null default 'otp_sent' check (status in ('otp_sent', 'verified', 'calling', 'in_progress', 'completed', 'failed', 'simulated')),
  -- SHA-256 of the browser's status token.
  token_hash        text not null,
  -- Simulated mode only: SHA-256 of the on-screen code. Live codes are held by Twilio Verify.
  otp_hash          text,
  otp_attempts      integer not null default 0,
  otp_expires_at    timestamptz not null,
  consent_text      text not null check (char_length(consent_text) between 10 and 1000),
  consent_at        timestamptz not null default now(),
  ip_hash           text,
  user_agent        text check (char_length(user_agent) <= 300),
  provider_call_sid text,
  error             text check (char_length(error) <= 300),
  verified_at       timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default clock_timestamp(),
  updated_at        timestamptz not null default now()
);
create index demo_call_requests_phone_idx on public.demo_call_requests (phone_e164, created_at desc);
create index demo_call_requests_ip_idx on public.demo_call_requests (ip_hash, created_at desc);
create index demo_call_requests_created_idx on public.demo_call_requests (created_at desc);
create trigger demo_call_requests_set_updated_at before update on public.demo_call_requests for each row execute function app.set_updated_at();

revoke all on table public.demo_call_requests from anon, authenticated;
grant all on table public.demo_call_requests to service_role;
grant select on table public.demo_call_requests to authenticated;
alter table public.demo_call_requests enable row level security;
create policy demo_call_requests_select on public.demo_call_requests for select to authenticated using (app.is_superadmin());

revoke execute on all functions in schema app from public;
