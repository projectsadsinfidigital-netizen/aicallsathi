-- =============================================================================
-- VoxLead — Phase 6 — Voice calls
-- Tables: calls, call_events, provider_usage; phone_numbers.inbound_agent_id
--
-- * Calls are written only by the API (service_role) after authorization, or by
--   verified provider webhooks. Customers read calls through RLS.
-- * Status comes from the provider (or the simulator for mock calls); a call is
--   never marked completed just because the provider accepted the request.
-- * Every call records organization, lead/contact, agent + version, campaign
--   (Phase 7), provider account, provider call id, ownership mode, environment,
--   consent reference, status, times, duration, recording and transcript.
-- =============================================================================

insert into public.permissions (key, description) values
  ('calls.read', 'View calls, transcripts and summaries (for leads you can see)'),
  ('calls.make', 'Start AI calls to leads');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin', 'manager', 'sales_agent') and p.key in ('calls.read', 'calls.make'))
  or (r.key = 'viewer' and p.key = 'calls.read')
)
where r.organization_id is null;

create table public.calls (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  direction              text not null check (direction in ('outbound', 'inbound')),
  lead_id                uuid references public.leads (id) on delete set null,
  contact_id             uuid references public.contacts (id) on delete set null,
  agent_id               uuid references public.agents (id) on delete set null,
  agent_version_id       uuid references public.agent_versions (id) on delete set null,
  campaign_id            uuid,
  provider_account_id    uuid references public.provider_accounts (id) on delete set null,
  provider               text not null,
  environment            text not null check (environment in ('mock', 'sandbox', 'live')),
  account_ownership_mode text not null default 'customer_owned' check (account_ownership_mode in ('customer_owned', 'platform_managed')),
  provider_call_id       text check (char_length(provider_call_id) <= 255),
  from_number            text check (from_number ~ '^\+[1-9][0-9]{6,14}$'),
  to_number              text check (to_number ~ '^\+[1-9][0-9]{6,14}$'),
  status                 text not null default 'queued'
                           check (status in ('queued', 'initiated', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled')),
  -- e.g. 'manual_attestation' (user confirmed consent before calling) or 'inbound_call'.
  consent_reference      text not null check (char_length(consent_reference) <= 100),
  consent_details        jsonb not null default '{}'::jsonb,
  agent_config           jsonb not null default '{}'::jsonb,
  engine_state           jsonb not null default '{}'::jsonb,
  transcript             jsonb not null default '[]'::jsonb,
  extraction             jsonb,
  summary                text,
  disposition            text check (disposition in
                           ('interested', 'not_interested', 'callback', 'do_not_contact', 'handoff', 'information_request', 'no_answer', 'busy', 'failed', 'canceled', 'completed')),
  recording_ref          text check (char_length(recording_ref) <= 500),
  failure_reason         text check (char_length(failure_reason) <= 500),
  silent_turns           integer not null default 0,
  initiated_by           uuid references public.profiles (id) on delete set null,
  queued_at              timestamptz not null default now(),
  started_at             timestamptz,
  answered_at            timestamptz,
  ended_at               timestamptz,
  duration_seconds       integer check (duration_seconds is null or duration_seconds >= 0),
  post_processed_at      timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint calls_customer_owned check (account_ownership_mode = 'customer_owned')
);
create unique index calls_provider_call_uidx on public.calls (provider, provider_call_id) where provider_call_id is not null;
create index calls_org_created_idx on public.calls (organization_id, created_at desc);
create index calls_lead_idx on public.calls (lead_id, created_at desc);
create index calls_active_idx on public.calls (organization_id) where status in ('queued', 'initiated', 'ringing', 'in_progress');
create trigger calls_set_updated_at before update on public.calls for each row execute function app.set_updated_at();

create table public.call_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  call_id         uuid not null references public.calls (id) on delete cascade,
  source          text not null check (source in ('provider', 'system', 'user', 'simulator')),
  event_type      text not null check (char_length(event_type) <= 60),
  status          text,
  -- Provider payload with secrets removed (never contains credentials).
  payload         jsonb not null default '{}'::jsonb,
  -- Webhook idempotency within a call.
  dedupe_key      text check (char_length(dedupe_key) <= 200),
  created_at      timestamptz not null default clock_timestamp()
);
create unique index call_events_dedupe_uidx on public.call_events (call_id, dedupe_key) where dedupe_key is not null;
create index call_events_call_idx on public.call_events (call_id, created_at);

-- Informational usage (the customer's provider bills them directly).
create table public.provider_usage (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  provider_account_id uuid references public.provider_accounts (id) on delete set null,
  call_id             uuid references public.calls (id) on delete set null,
  metric              text not null check (metric in ('voice_seconds')),
  quantity            numeric(14, 2) not null check (quantity >= 0),
  environment         text not null check (environment in ('mock', 'sandbox', 'live')),
  recorded_at         timestamptz not null default now()
);
create unique index provider_usage_call_metric_uidx on public.provider_usage (call_id, metric) where call_id is not null;
create index provider_usage_org_idx on public.provider_usage (organization_id, recorded_at desc);

-- Which published agent answers inbound calls to a number.
alter table public.phone_numbers add column inbound_agent_id uuid references public.agents (id) on delete set null;

-- -----------------------------------------------------------------------------
-- Privileges + RLS (writes only via the API's service role)
-- -----------------------------------------------------------------------------
revoke all on table public.calls, public.call_events, public.provider_usage from anon, authenticated;
grant all on table public.calls, public.call_events, public.provider_usage to service_role;
grant select on table public.calls, public.call_events, public.provider_usage to authenticated;

alter table public.calls          enable row level security;
alter table public.call_events    enable row level security;
alter table public.provider_usage enable row level security;

create or replace function app.can_view_call(p_org uuid, p_lead uuid, p_initiated_by uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.has_org_permission(p_org, 'calls.read')
     and (app.has_org_permission(p_org, 'leads.view_all')
          or p_initiated_by = auth.uid()
          or (p_lead is not null and app.can_view_lead_id(p_lead)));
$$;

create policy calls_select on public.calls for select to authenticated
  using (app.can_view_call(organization_id, lead_id, initiated_by) or app.is_superadmin());
create policy call_events_select on public.call_events for select to authenticated
  using (exists (select 1 from public.calls c where c.id = call_id and app.can_view_call(c.organization_id, c.lead_id, c.initiated_by)) or app.is_superadmin());
create policy provider_usage_select on public.provider_usage for select to authenticated
  using (app.has_org_permission(organization_id, 'integrations.read') or app.is_superadmin());

revoke execute on all functions in schema app from public;
grant execute on function app.can_view_call(uuid, uuid, uuid) to authenticated, service_role;
