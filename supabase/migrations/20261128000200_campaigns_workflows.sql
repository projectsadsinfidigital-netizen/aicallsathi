-- =============================================================================
-- VoxLead — Phase 7 — Compliance, campaigns, workflows, appointments
--
-- * consent_records: channel-specific consent with evidence (voice is separate
--   from WhatsApp/SMS/email). suppression_list: numbers/emails never contacted.
--   compliance_events: every pre-communication check and its decision.
-- * Campaigns never dial on their own: a user must start them, and every dial
--   passes the full compliance check at the moment of dialing.
-- * Workflows react to automation_events (written by triggers in the same
--   transaction as the change) and run versioned definitions with logs.
-- * Appointments are reserved atomically (book_appointment) — never "confirmed"
--   unless the slot was actually free and is now held.
-- VoxLead provides controls; it does not guarantee legal compliance.
-- =============================================================================

insert into public.permissions (key, description) values
  ('campaigns.manage',    'Create, start, pause, stop and emergency-stop calling campaigns'),
  ('workflows.manage',    'Create, publish, pause and inspect automation workflows'),
  ('appointments.manage', 'Book, reschedule and cancel appointments'),
  ('calendars.manage',    'Configure calendars and working hours'),
  ('compliance.manage',   'Manage the suppression list and compliance settings');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('campaigns.manage', 'workflows.manage', 'appointments.manage', 'calendars.manage', 'compliance.manage'))
  or (r.key = 'manager' and p.key in ('campaigns.manage', 'workflows.manage', 'appointments.manage', 'calendars.manage'))
  or (r.key = 'sales_agent' and p.key = 'appointments.manage')
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- Compliance
-- -----------------------------------------------------------------------------
create table public.consent_records (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id      uuid not null references public.contacts (id) on delete cascade,
  channel         text not null check (channel in ('voice', 'whatsapp', 'sms', 'email')),
  purpose         text not null check (char_length(btrim(purpose)) between 1 and 200),
  source          text not null check (source in ('manual', 'manual_attestation', 'import', 'web_form', 'inbound_call', 'api')),
  evidence        text not null check (char_length(btrim(evidence)) between 1 and 2000),
  policy_version  text check (char_length(policy_version) <= 50),
  captured_by     uuid references public.profiles (id) on delete set null,
  granted_at      timestamptz not null default now(),
  withdrawn_at    timestamptz,
  withdrawn_reason text check (char_length(withdrawn_reason) <= 500),
  created_at      timestamptz not null default now()
);
create unique index consent_records_one_active_uidx on public.consent_records (contact_id, channel) where withdrawn_at is null;
create index consent_records_org_idx on public.consent_records (organization_id, created_at desc);

create table public.suppression_list (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  channel         text not null check (channel in ('all', 'voice', 'whatsapp', 'sms', 'email')),
  value           text not null check (char_length(value) between 3 and 320),
  reason          text check (char_length(reason) <= 300),
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now()
);
create unique index suppression_list_uidx on public.suppression_list (organization_id, channel, lower(value));

create table public.compliance_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id      uuid references public.contacts (id) on delete set null,
  channel         text not null,
  action          text not null check (char_length(action) <= 60),
  allowed         boolean not null,
  reasons         text[] not null default '{}',
  context         jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default clock_timestamp()
);
create index compliance_events_org_idx on public.compliance_events (organization_id, created_at desc);
create index compliance_events_contact_idx on public.compliance_events (contact_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Campaigns
-- -----------------------------------------------------------------------------
create table public.campaigns (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  name                text not null check (char_length(btrim(name)) between 1 and 120),
  description         text check (char_length(description) <= 1000),
  agent_id            uuid not null references public.agents (id) on delete restrict,
  provider_account_id uuid not null references public.provider_accounts (id) on delete restrict,
  from_number_id      uuid not null references public.phone_numbers (id) on delete restrict,
  country_code        text not null check (country_code ~ '^[A-Z]{2}$'),
  timezone            text not null check (char_length(timezone) <= 64),
  window_start        time not null default '09:00',
  window_end          time not null default '21:00',
  window_days         smallint[] not null default '{1,2,3,4,5,6}' check (window_days <@ '{1,2,3,4,5,6,7}'::smallint[] and cardinality(window_days) > 0),
  max_attempts        smallint not null default 3 check (max_attempts between 1 and 10),
  retry_delay_minutes integer not null default 240 check (retry_delay_minutes between 15 and 10080),
  retry_on            text[] not null default '{no_answer,busy}' check (retry_on <@ '{no_answer,busy,failed}'::text[]),
  concurrency         smallint not null default 1 check (concurrency between 1 and 20),
  status              text not null default 'draft' check (status in ('draft', 'scheduled', 'running', 'paused', 'completed', 'stopped')),
  start_at            timestamptz,
  started_at          timestamptz,
  stopped_at          timestamptz,
  stop_reason         text check (char_length(stop_reason) <= 300),
  -- The member whose authority the campaign dials under (re-checked before every call).
  created_by          uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint campaigns_window check (window_end > window_start)
);
create index campaigns_org_idx on public.campaigns (organization_id, status);
create trigger campaigns_set_updated_at before update on public.campaigns for each row execute function app.set_updated_at();

create table public.campaign_leads (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  campaign_id     uuid not null references public.campaigns (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,
  status          text not null default 'pending' check (status in ('pending', 'in_progress', 'retry_wait', 'completed', 'failed', 'skipped', 'stopped')),
  attempts        smallint not null default 0,
  next_attempt_at timestamptz,
  last_call_id    uuid references public.calls (id) on delete set null,
  last_outcome    text,
  skip_reasons    text[] not null default '{}',
  added_at        timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint campaign_leads_unique unique (campaign_id, lead_id)
);
create index campaign_leads_due_idx on public.campaign_leads (campaign_id, status, next_attempt_at);
create trigger campaign_leads_set_updated_at before update on public.campaign_leads for each row execute function app.set_updated_at();

create table public.campaign_attempts (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  campaign_id      uuid not null references public.campaigns (id) on delete cascade,
  campaign_lead_id uuid not null references public.campaign_leads (id) on delete cascade,
  call_id          uuid references public.calls (id) on delete set null,
  attempt_no       smallint not null,
  result           text not null check (result in ('dialed', 'blocked', 'error')),
  reasons          text[] not null default '{}',
  created_at       timestamptz not null default clock_timestamp()
);
create index campaign_attempts_campaign_idx on public.campaign_attempts (campaign_id, created_at desc);

alter table public.calls add constraint calls_campaign_fk foreign key (campaign_id) references public.campaigns (id) on delete set null;

-- -----------------------------------------------------------------------------
-- Workflows
-- -----------------------------------------------------------------------------
create table public.workflows (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  name               text not null check (char_length(btrim(name)) between 1 and 120),
  description        text check (char_length(description) <= 1000),
  status             text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  trigger_type       text not null check (trigger_type ~ '^[a-z_]+\.[a-z_]+$'),
  draft_definition   jsonb not null default '{"steps":[]}'::jsonb,
  current_version_id uuid,
  -- Secret for the external-webhook trigger URL (hex). Never shown again after creation.
  webhook_secret_hash text,
  created_by         uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index workflows_org_trigger_idx on public.workflows (organization_id, trigger_type) where status = 'active';
create trigger workflows_set_updated_at before update on public.workflows for each row execute function app.set_updated_at();

create table public.workflow_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  workflow_id     uuid not null references public.workflows (id) on delete cascade,
  version         integer not null,
  trigger_type    text not null,
  definition      jsonb not null,
  published_by    uuid references public.profiles (id) on delete set null,
  published_at    timestamptz not null default now(),
  constraint workflow_versions_unique unique (workflow_id, version)
);
alter table public.workflows add constraint workflows_current_version_fk foreign key (current_version_id) references public.workflow_versions (id) on delete set null;

-- Outbox of things that can trigger workflows (written in the same transaction as the change).
create table public.automation_events (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  event_type          text not null,
  lead_id             uuid references public.leads (id) on delete set null,
  entity_id           uuid,
  payload             jsonb not null default '{}'::jsonb,
  caused_by_execution uuid,
  depth               smallint not null default 0,
  created_at          timestamptz not null default clock_timestamp(),
  processed_at        timestamptz
);
create index automation_events_pending_idx on public.automation_events (created_at) where processed_at is null;

create table public.workflow_executions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  workflow_id     uuid not null references public.workflows (id) on delete cascade,
  version_id      uuid not null references public.workflow_versions (id) on delete cascade,
  event_id        uuid references public.automation_events (id) on delete set null,
  lead_id         uuid references public.leads (id) on delete set null,
  status          text not null default 'running' check (status in ('running', 'waiting', 'completed', 'failed', 'canceled')),
  -- Remaining steps to run (a stack of step lists), so delays and retries can resume exactly.
  cursor          jsonb not null default '[]'::jsonb,
  context         jsonb not null default '{}'::jsonb,
  depth           smallint not null default 0,
  resume_at       timestamptz,
  retries         smallint not null default 0,
  error           text check (char_length(error) <= 1000),
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  updated_at      timestamptz not null default now()
);
create index workflow_executions_due_idx on public.workflow_executions (resume_at) where status in ('running', 'waiting');
create index workflow_executions_wf_idx on public.workflow_executions (workflow_id, started_at desc);
create trigger workflow_executions_set_updated_at before update on public.workflow_executions for each row execute function app.set_updated_at();

create table public.workflow_execution_logs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  execution_id    uuid not null references public.workflow_executions (id) on delete cascade,
  step_id         text,
  step_type       text not null,
  status          text not null check (status in ('ok', 'skipped', 'blocked', 'failed', 'waiting')),
  message         text check (char_length(message) <= 1000),
  created_at      timestamptz not null default clock_timestamp()
);
create index workflow_execution_logs_exec_idx on public.workflow_execution_logs (execution_id, created_at);

-- -----------------------------------------------------------------------------
-- Appointments
-- -----------------------------------------------------------------------------
create table public.calendars (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 120),
  owner_user_id   uuid references public.profiles (id) on delete set null,
  timezone        text not null check (char_length(timezone) <= 64),
  -- {"1":[["09:00","18:00"]], ... "7":[]} keyed by ISO weekday (1 = Monday).
  working_hours   jsonb not null,
  slot_minutes    smallint not null default 30 check (slot_minutes between 5 and 480),
  buffer_minutes  smallint not null default 0 check (buffer_minutes between 0 and 240),
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create trigger calendars_set_updated_at before update on public.calendars for each row execute function app.set_updated_at();

create table public.appointments (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  calendar_id      uuid not null references public.calendars (id) on delete restrict,
  lead_id          uuid references public.leads (id) on delete set null,
  contact_id       uuid references public.contacts (id) on delete set null,
  title            text not null check (char_length(btrim(title)) between 1 and 200),
  notes            text check (char_length(notes) <= 2000),
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  status           text not null default 'confirmed' check (status in ('confirmed', 'canceled', 'completed', 'no_show')),
  source           text not null default 'manual' check (source in ('manual', 'ai_call', 'workflow')),
  rescheduled_from uuid references public.appointments (id) on delete set null,
  cancel_reason    text check (char_length(cancel_reason) <= 300),
  created_by       uuid references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint appointments_time check (ends_at > starts_at)
);
create index appointments_calendar_time_idx on public.appointments (calendar_id, starts_at) where status = 'confirmed';
create index appointments_org_time_idx on public.appointments (organization_id, starts_at);
create trigger appointments_set_updated_at before update on public.appointments for each row execute function app.set_updated_at();

-- Reserves a slot atomically: serializes per calendar, checks working hours and overlaps.
create or replace function app.reserve_appointment_slot(p_calendar uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  c        public.calendars;
  v_local_start timestamp;
  v_local_end   timestamp;
  v_dow    text;
  v_ok     boolean := false;
  v_range  jsonb;
begin
  select * into c from public.calendars where id = p_calendar for update;
  if c.id is null or not c.active then raise exception 'CALENDAR_NOT_FOUND' using errcode = 'VX404'; end if;
  if p_end <= p_start then raise exception 'INVALID_TIME' using errcode = 'VX422'; end if;
  if p_start < now() then raise exception 'SLOT_IN_PAST' using errcode = 'VX422'; end if;
  v_local_start := p_start at time zone c.timezone;
  v_local_end := p_end at time zone c.timezone;
  if v_local_start::date <> v_local_end::date then raise exception 'OUTSIDE_WORKING_HOURS' using errcode = 'VX422'; end if;
  v_dow := extract(isodow from v_local_start)::int::text;
  for v_range in select * from jsonb_array_elements(coalesce(c.working_hours -> v_dow, '[]'::jsonb)) loop
    if v_local_start::time >= (v_range ->> 0)::time and v_local_end::time <= (v_range ->> 1)::time then v_ok := true; end if;
  end loop;
  if not v_ok then raise exception 'OUTSIDE_WORKING_HOURS' using errcode = 'VX422'; end if;
  if exists (
    select 1 from public.appointments a
     where a.calendar_id = p_calendar and a.status = 'confirmed' and (p_ignore is null or a.id <> p_ignore)
       and tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes), '[)')
           && tstzrange(p_start, p_end, '[)')
  ) then
    raise exception 'SLOT_UNAVAILABLE' using errcode = 'VX409';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Automation outbox triggers
-- -----------------------------------------------------------------------------
create or replace function app.emit_automation_event(p_org uuid, p_type text, p_lead uuid, p_entity uuid, p_payload jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_exec uuid := nullif(current_setting('voxlead.workflow_execution', true), '')::uuid;
  v_depth smallint := coalesce(nullif(current_setting('voxlead.workflow_depth', true), '')::smallint, 0);
begin
  insert into public.automation_events (organization_id, event_type, lead_id, entity_id, payload, caused_by_execution, depth)
  values (p_org, p_type, p_lead, p_entity, coalesce(p_payload, '{}'::jsonb), v_exec, v_depth + case when v_exec is null then 0 else 1 end);
end;
$$;

create or replace function app.leads_automation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_stage text;
begin
  if new.deleted_at is not null then return null; end if;
  if tg_op = 'INSERT' then
    perform app.emit_automation_event(new.organization_id, 'lead.created', new.id, new.id, jsonb_build_object('source', (select key from public.lead_sources where id = new.source_id)));
    return null;
  end if;
  if new.stage_id is distinct from old.stage_id then
    select key into v_stage from public.lead_stages where id = new.stage_id;
    perform app.emit_automation_event(new.organization_id, 'lead.stage_changed', new.id, new.id, jsonb_build_object('stage', v_stage));
    if v_stage = 'qualified' then perform app.emit_automation_event(new.organization_id, 'lead.qualified', new.id, new.id, '{}'::jsonb); end if;
  end if;
  if (new.stage_id, new.assigned_to, new.title, new.requirements, new.budget_amount, new.location, new.purchase_timeline, new.appointment_interest, new.last_call_outcome)
     is distinct from (old.stage_id, old.assigned_to, old.title, old.requirements, old.budget_amount, old.location, old.purchase_timeline, old.appointment_interest, old.last_call_outcome) then
    perform app.emit_automation_event(new.organization_id, 'lead.updated', new.id, new.id, '{}'::jsonb);
  end if;
  return null;
end;
$$;
create trigger leads_automation after insert or update on public.leads for each row execute function app.leads_automation();

create or replace function app.calls_automation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and new.status in ('completed', 'no_answer', 'busy', 'failed', 'canceled') then
    perform app.emit_automation_event(new.organization_id,
      case when new.status = 'completed' then 'call.completed' when new.status in ('no_answer', 'busy') then 'call.missed' else 'call.failed' end,
      new.lead_id, new.id, jsonb_build_object('status', new.status, 'direction', new.direction, 'campaign_id', new.campaign_id));
  end if;
  return null;
end;
$$;
create trigger calls_automation after update of status on public.calls for each row execute function app.calls_automation();

create or replace function app.appointments_automation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.status = 'confirmed' then
    perform app.emit_automation_event(new.organization_id, 'appointment.created', new.lead_id, new.id, jsonb_build_object('starts_at', new.starts_at));
  elsif tg_op = 'UPDATE' and new.status = 'canceled' and old.status <> 'canceled' then
    perform app.emit_automation_event(new.organization_id, 'appointment.canceled', new.lead_id, new.id, jsonb_build_object('starts_at', new.starts_at));
  end if;
  return null;
end;
$$;
create trigger appointments_automation after insert or update of status on public.appointments for each row execute function app.appointments_automation();

-- -----------------------------------------------------------------------------
-- Privileges + RLS: customers read through RLS; writes go through the API
-- (service role) after permission, entitlement and compliance checks.
-- -----------------------------------------------------------------------------
revoke all on table
  public.consent_records, public.suppression_list, public.compliance_events, public.campaigns, public.campaign_leads,
  public.campaign_attempts, public.workflows, public.workflow_versions, public.automation_events, public.workflow_executions,
  public.workflow_execution_logs, public.calendars, public.appointments
from anon, authenticated;
grant all on table
  public.consent_records, public.suppression_list, public.compliance_events, public.campaigns, public.campaign_leads,
  public.campaign_attempts, public.workflows, public.workflow_versions, public.automation_events, public.workflow_executions,
  public.workflow_execution_logs, public.calendars, public.appointments
to service_role;
grant select on table
  public.consent_records, public.suppression_list, public.compliance_events, public.campaigns, public.campaign_leads,
  public.campaign_attempts, public.workflows, public.workflow_versions, public.workflow_executions,
  public.workflow_execution_logs, public.calendars, public.appointments
to authenticated;

alter table public.consent_records         enable row level security;
alter table public.suppression_list        enable row level security;
alter table public.compliance_events       enable row level security;
alter table public.campaigns               enable row level security;
alter table public.campaign_leads          enable row level security;
alter table public.campaign_attempts       enable row level security;
alter table public.workflows               enable row level security;
alter table public.workflow_versions       enable row level security;
alter table public.automation_events       enable row level security;
alter table public.workflow_executions     enable row level security;
alter table public.workflow_execution_logs enable row level security;
alter table public.calendars               enable row level security;
alter table public.appointments            enable row level security;

create policy consent_records_select on public.consent_records for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_id) or app.is_superadmin());
create policy suppression_list_select on public.suppression_list for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.view_all') or app.is_superadmin());
create policy compliance_events_select on public.compliance_events for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.view_all') or app.is_superadmin());
create policy campaigns_select on public.campaigns for select to authenticated
  using (app.has_org_permission(organization_id, 'calls.read') or app.is_superadmin());
create policy campaign_leads_select on public.campaign_leads for select to authenticated
  using (app.has_org_permission(organization_id, 'calls.read') and app.can_view_lead_id(lead_id) or app.is_superadmin());
create policy campaign_attempts_select on public.campaign_attempts for select to authenticated
  using (app.has_org_permission(organization_id, 'campaigns.manage') or app.is_superadmin());
create policy workflows_select on public.workflows for select to authenticated
  using (app.has_org_permission(organization_id, 'workflows.manage') or app.is_superadmin());
create policy workflow_versions_select on public.workflow_versions for select to authenticated
  using (app.has_org_permission(organization_id, 'workflows.manage') or app.is_superadmin());
create policy workflow_executions_select on public.workflow_executions for select to authenticated
  using (app.has_org_permission(organization_id, 'workflows.manage') or app.is_superadmin());
create policy workflow_execution_logs_select on public.workflow_execution_logs for select to authenticated
  using (app.has_org_permission(organization_id, 'workflows.manage') or app.is_superadmin());
create policy calendars_select on public.calendars for select to authenticated
  using (app.is_org_member(organization_id) or app.is_superadmin());
create policy appointments_select on public.appointments for select to authenticated
  using ((app.is_org_member(organization_id) and (lead_id is null or app.can_view_lead_id(lead_id) or app.has_org_permission(organization_id, 'leads.view_all'))) or app.is_superadmin());
-- automation_events: no policies → service role only.

revoke execute on all functions in schema app from public;
grant execute on function app.reserve_appointment_slot(uuid, timestamptz, timestamptz, uuid), app.emit_automation_event(uuid, text, uuid, uuid, jsonb) to service_role;
