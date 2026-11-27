-- =============================================================================
-- VoxLead — Phase 3 — CRM
-- Tables: contacts, lead_stages, lead_sources, leads, lead_tags, lead_tag_links,
--         lead_custom_fields, lead_custom_values, lead_notes, tasks, activities,
--         lead_scoring_rules, lead_imports
--
-- Visibility: members with leads.view_all see every lead; sales agents
-- (leads.read only) see leads assigned to them. Notes, tasks, custom values,
-- tags and activities follow the lead's visibility.
-- Writes need the plan feature `crm_basic` (checked in the API AND here), so an
-- expired organization keeps read/export access to its data but cannot write.
-- Leads and contacts are soft-deleted (deleted_at); nothing is hard-deleted.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('leads.read',          'View leads assigned to you (and their contacts, notes and tasks)'),
  ('leads.view_all',      'View every lead in the organization'),
  ('leads.write',         'Create and edit leads, contacts, notes and tasks'),
  ('leads.assign',        'Assign leads to team members'),
  ('leads.delete',        'Delete leads and contacts'),
  ('leads.import_export', 'Import and export leads as CSV'),
  ('crm.configure',       'Configure stages, sources, tags, custom fields and scoring rules');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('leads.read', 'leads.view_all', 'leads.write', 'leads.assign', 'leads.delete', 'leads.import_export', 'crm.configure'))
  or (r.key = 'manager'     and p.key in ('leads.read', 'leads.view_all', 'leads.write', 'leads.assign', 'leads.delete', 'leads.import_export'))
  or (r.key = 'sales_agent' and p.key in ('leads.read', 'leads.write'))
  or (r.key = 'viewer'      and p.key in ('leads.read', 'leads.view_all'))
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function app.org_feature_enabled(p_org uuid, p_feature text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((app.organization_entitlements(p_org) -> 'features' ->> p_feature)::boolean, false);
$$;

-- Can the current user see a lead with this owner/assignee in this org?
create or replace function app.can_view_lead(p_org uuid, p_assigned_to uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.has_org_permission(p_org, 'leads.view_all')
      or (p_assigned_to = auth.uid() and app.has_org_permission(p_org, 'leads.read'))
      or app.is_superadmin();
$$;

create or replace function app.can_view_lead_id(p_lead uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (
    select 1 from public.leads l
    where l.id = p_lead and l.deleted_at is null and app.can_view_lead(l.organization_id, l.assigned_to)
  );
end;
$$;

-- Writable = visible + leads.write + active org + plan includes the CRM.
create or replace function app.can_write_crm(p_org uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_org_active(p_org)
     and app.has_org_permission(p_org, 'leads.write')
     and app.org_feature_enabled(p_org, 'crm_basic');
$$;

-- -----------------------------------------------------------------------------
-- Pipeline configuration
-- -----------------------------------------------------------------------------
create table public.lead_stages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name            text not null check (char_length(btrim(name)) between 1 and 60),
  color           text not null default '#64748b' check (color ~ '^#[0-9a-fA-F]{6}$'),
  -- open = in progress; won = converted; lost; dnc = Do Not Contact (blocks outreach)
  kind            text not null default 'open' check (kind in ('open', 'won', 'lost', 'dnc')),
  position        integer not null default 0,
  is_default      boolean not null default false,
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint lead_stages_org_key unique (organization_id, key)
);
create unique index lead_stages_one_default_uidx on public.lead_stages (organization_id) where is_default and archived_at is null;
create index lead_stages_org_position_idx on public.lead_stages (organization_id, position);
create trigger lead_stages_set_updated_at before update on public.lead_stages for each row execute function app.set_updated_at();

create table public.lead_sources (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name            text not null check (char_length(btrim(name)) between 1 and 60),
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint lead_sources_org_key unique (organization_id, key)
);
create trigger lead_sources_set_updated_at before update on public.lead_sources for each row execute function app.set_updated_at();

create table public.lead_tags (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 40),
  color           text not null default '#6366f1' check (color ~ '^#[0-9a-fA-F]{6}$'),
  created_at      timestamptz not null default now()
);
create unique index lead_tags_org_name_uidx on public.lead_tags (organization_id, lower(name));

create table public.lead_custom_fields (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label           text not null check (char_length(btrim(label)) between 1 and 60),
  field_type      text not null check (field_type in ('text', 'number', 'date', 'boolean', 'select', 'multiselect', 'url', 'email', 'phone')),
  options         jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  required        boolean not null default false,
  position        integer not null default 0,
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint lead_custom_fields_org_key unique (organization_id, key)
);
create trigger lead_custom_fields_set_updated_at before update on public.lead_custom_fields for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Contacts and leads
-- -----------------------------------------------------------------------------
create table public.contacts (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations (id) on delete cascade,
  first_name            text check (char_length(first_name) <= 80),
  last_name             text check (char_length(last_name) <= 80),
  email                 text check (email is null or (char_length(email) <= 320 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  -- E.164, normalized by the API (e.g. +919876543210)
  phone                 text check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
  company               text check (char_length(company) <= 120),
  job_title             text check (char_length(job_title) <= 120),
  city                  text check (char_length(city) <= 80),
  region                text check (char_length(region) <= 80),
  country_code          text check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  do_not_contact        boolean not null default false,
  do_not_contact_reason text check (char_length(do_not_contact_reason) <= 200),
  created_by            uuid references public.profiles (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  constraint contacts_has_identity check (coalesce(first_name, last_name, email, phone, company) is not null)
);
-- Duplicate prevention: one live contact per email / phone per organization.
create unique index contacts_org_email_uidx on public.contacts (organization_id, lower(email)) where email is not null and deleted_at is null;
create unique index contacts_org_phone_uidx on public.contacts (organization_id, phone) where phone is not null and deleted_at is null;
create index contacts_org_created_idx on public.contacts (organization_id, created_at desc);
create trigger contacts_set_updated_at before update on public.contacts for each row execute function app.set_updated_at();

create table public.leads (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  contact_id           uuid not null references public.contacts (id) on delete restrict,
  title                text check (char_length(title) <= 200),
  stage_id             uuid not null references public.lead_stages (id) on delete restrict,
  source_id            uuid references public.lead_sources (id) on delete set null,
  assigned_to          uuid references public.profiles (id) on delete set null,
  -- Rule-based score 0–100 (see lead_scoring_rules). Never AI confidence alone.
  score                integer not null default 0 check (score between 0 and 100),
  score_breakdown      jsonb not null default '[]'::jsonb,
  requirements         text check (char_length(requirements) <= 2000),
  budget_amount        numeric(14, 2) check (budget_amount is null or budget_amount >= 0),
  budget_currency      text check (budget_currency is null or budget_currency ~ '^[A-Z]{3}$'),
  location             text check (char_length(location) <= 200),
  purchase_timeline    text not null default 'unknown'
                         check (purchase_timeline in ('immediate', 'within_1_month', 'within_3_months', 'within_6_months', 'later', 'unknown')),
  appointment_interest boolean not null default false,
  last_call_outcome    text check (last_call_outcome in
                         ('interested', 'not_interested', 'callback_requested', 'no_answer', 'busy', 'wrong_number', 'voicemail')),
  engagement_count     integer not null default 0 check (engagement_count >= 0),
  utm_source           text check (char_length(utm_source) <= 200),
  utm_medium           text check (char_length(utm_medium) <= 200),
  utm_campaign         text check (char_length(utm_campaign) <= 200),
  utm_term             text check (char_length(utm_term) <= 200),
  utm_content          text check (char_length(utm_content) <= 200),
  referrer_url         text check (char_length(referrer_url) <= 2048),
  landing_page_url     text check (char_length(landing_page_url) <= 2048),
  next_follow_up_at    timestamptz,
  converted_at         timestamptz,
  lost_reason          text check (char_length(lost_reason) <= 500),
  -- Lowercased text for search (lead title + contact fields), maintained by triggers.
  search_text          text not null default '',
  import_id            uuid,
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  deleted_by           uuid references public.profiles (id) on delete set null
);
create index leads_org_created_idx on public.leads (organization_id, created_at desc) where deleted_at is null;
create index leads_org_stage_idx on public.leads (organization_id, stage_id) where deleted_at is null;
create index leads_org_assignee_idx on public.leads (organization_id, assigned_to) where deleted_at is null;
create index leads_contact_idx on public.leads (contact_id);
create index leads_org_score_idx on public.leads (organization_id, score desc) where deleted_at is null;
create trigger leads_set_updated_at before update on public.leads for each row execute function app.set_updated_at();

create table public.lead_tag_links (
  lead_id         uuid not null references public.leads (id) on delete cascade,
  tag_id          uuid not null references public.lead_tags (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (lead_id, tag_id)
);
create index lead_tag_links_tag_idx on public.lead_tag_links (tag_id);

create table public.lead_custom_values (
  lead_id         uuid not null references public.leads (id) on delete cascade,
  field_id        uuid not null references public.lead_custom_fields (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  value           jsonb not null,
  updated_at      timestamptz not null default now(),
  primary key (lead_id, field_id)
);

create table public.lead_notes (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,
  body            text not null check (char_length(btrim(body)) between 1 and 10000),
  pinned          boolean not null default false,
  author_id       uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index lead_notes_lead_idx on public.lead_notes (lead_id, created_at desc);
create trigger lead_notes_set_updated_at before update on public.lead_notes for each row execute function app.set_updated_at();

create table public.tasks (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid references public.leads (id) on delete cascade,
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  description     text check (char_length(description) <= 2000),
  task_type       text not null default 'follow_up' check (task_type in ('follow_up', 'call', 'meeting', 'email', 'other')),
  priority        text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  status          text not null default 'open' check (status in ('open', 'done', 'canceled')),
  due_at          timestamptz,
  assigned_to     uuid references public.profiles (id) on delete set null,
  completed_at    timestamptz,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index tasks_org_assignee_idx on public.tasks (organization_id, assigned_to, status, due_at);
create index tasks_lead_idx on public.tasks (lead_id);
create trigger tasks_set_updated_at before update on public.tasks for each row execute function app.set_updated_at();

-- Activity history (append-only, written by triggers).
create table public.activities (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid references public.leads (id) on delete cascade,
  contact_id      uuid references public.contacts (id) on delete cascade,
  actor_user_id   uuid,
  activity_type   text not null check (activity_type ~ '^[a-z_]+\.[a-z_]+$'),
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default clock_timestamp()
);
create index activities_lead_idx on public.activities (lead_id, created_at desc);
create index activities_org_created_idx on public.activities (organization_id, created_at desc);

create table public.lead_scoring_rules (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 80),
  criterion       text not null check (criterion in (
                    'stage_in', 'has_requirements', 'budget_at_least', 'has_location', 'location_in',
                    'timeline_in', 'engagement_at_least', 'call_outcome_in', 'appointment_interest',
                    'source_in', 'tag_in')),
  params          jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  points          integer not null check (points between -100 and 100),
  active          boolean not null default true,
  position        integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index lead_scoring_rules_org_idx on public.lead_scoring_rules (organization_id, position);
create trigger lead_scoring_rules_set_updated_at before update on public.lead_scoring_rules for each row execute function app.set_updated_at();

create table public.lead_imports (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  file_name       text check (char_length(file_name) <= 255),
  duplicate_mode  text not null check (duplicate_mode in ('skip', 'update', 'create_lead')),
  total_rows      integer not null default 0,
  created_count   integer not null default 0,
  updated_count   integer not null default 0,
  skipped_count   integer not null default 0,
  failed_count    integer not null default 0,
  errors          jsonb not null default '[]'::jsonb,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now()
);
create index lead_imports_org_idx on public.lead_imports (organization_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Scoring
-- -----------------------------------------------------------------------------
create or replace function app.compute_lead_score(p_lead public.leads)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  r          record;
  v_stage    text;
  v_source   text;
  v_tags     text[];
  v_hit      boolean;
  v_total    integer := 0;
  v_items    jsonb := '[]'::jsonb;
  v_values   text[];
begin
  select key into v_stage from public.lead_stages where id = p_lead.stage_id;
  select key into v_source from public.lead_sources where id = p_lead.source_id;
  select coalesce(array_agg(lower(t.name)), '{}') into v_tags
    from public.lead_tag_links tl join public.lead_tags t on t.id = tl.tag_id
   where tl.lead_id = p_lead.id;

  for r in
    select * from public.lead_scoring_rules
     where organization_id = p_lead.organization_id and active
     order by position, created_at
  loop
    v_values := coalesce(array(select lower(jsonb_array_elements_text(coalesce(r.params -> 'values', '[]'::jsonb)))), '{}');
    v_hit := case r.criterion
      when 'stage_in'             then v_stage = any (v_values)
      when 'has_requirements'     then coalesce(char_length(btrim(p_lead.requirements)), 0) > 0
      when 'budget_at_least'      then p_lead.budget_amount is not null
                                       and p_lead.budget_amount >= coalesce((r.params ->> 'amount')::numeric, 0)
      when 'has_location'         then coalesce(char_length(btrim(p_lead.location)), 0) > 0
      when 'location_in'          then exists (select 1 from unnest(v_values) v where lower(coalesce(p_lead.location, '')) like '%' || v || '%')
      when 'timeline_in'          then p_lead.purchase_timeline = any (v_values)
      when 'engagement_at_least'  then p_lead.engagement_count >= coalesce((r.params ->> 'count')::integer, 1)
      when 'call_outcome_in'      then p_lead.last_call_outcome = any (v_values)
      when 'appointment_interest' then p_lead.appointment_interest
      when 'source_in'            then v_source = any (v_values)
      when 'tag_in'               then v_tags && v_values
      else false
    end;
    if coalesce(v_hit, false) then
      v_total := v_total + r.points;
      v_items := v_items || jsonb_build_object('ruleId', r.id, 'name', r.name, 'points', r.points);
    end if;
  end loop;

  return jsonb_build_object('score', greatest(0, least(100, v_total)), 'breakdown', v_items);
end;
$$;

create or replace function app.leads_before_write()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_score   jsonb;
  v_contact public.contacts;
  v_kind    text;
begin
  -- Stage/source/contact must belong to the same organization.
  if not exists (select 1 from public.lead_stages s where s.id = new.stage_id and s.organization_id = new.organization_id) then
    raise exception 'INVALID_STAGE' using errcode = 'VX422';
  end if;
  if new.source_id is not null and not exists (select 1 from public.lead_sources s where s.id = new.source_id and s.organization_id = new.organization_id) then
    raise exception 'INVALID_SOURCE' using errcode = 'VX422';
  end if;
  select * into v_contact from public.contacts c where c.id = new.contact_id and c.organization_id = new.organization_id;
  if v_contact.id is null then
    raise exception 'INVALID_CONTACT' using errcode = 'VX422';
  end if;
  -- Assignee must be an active member.
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and not exists (select 1 from public.organization_members m
                      where m.organization_id = new.organization_id and m.user_id = new.assigned_to and m.status = 'active') then
    raise exception 'INVALID_ASSIGNEE' using errcode = 'VX422';
  end if;

  if auth.uid() is not null then
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
      -- Members who cannot assign get the lead assigned to themselves.
      if not app.has_org_permission(new.organization_id, 'leads.assign') then
        new.assigned_to := auth.uid();
      end if;
    else
      if new.organization_id <> old.organization_id then
        raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
      end if;
      if new.assigned_to is distinct from old.assigned_to and not app.has_org_permission(new.organization_id, 'leads.assign') then
        raise exception 'MISSING_PERMISSION' using errcode = 'VX403';
      end if;
      if new.deleted_at is distinct from old.deleted_at then
        if not app.has_org_permission(new.organization_id, 'leads.delete') then
          raise exception 'MISSING_PERMISSION' using errcode = 'VX403';
        end if;
        new.deleted_by := case when new.deleted_at is null then null else auth.uid() end;
      end if;
    end if;
  end if;

  select kind into v_kind from public.lead_stages where id = new.stage_id;
  if v_kind = 'won' and new.converted_at is null then new.converted_at := now(); end if;
  if v_kind <> 'won' then new.converted_at := null; end if;

  new.search_text := lower(concat_ws(' ', new.title, v_contact.first_name, v_contact.last_name, v_contact.email,
                                     v_contact.phone, v_contact.company, new.location, new.utm_campaign));
  v_score := app.compute_lead_score(new);
  new.score := (v_score ->> 'score')::integer;
  new.score_breakdown := v_score -> 'breakdown';
  return new;
end;
$$;

create trigger leads_before_write
  before insert or update on public.leads
  for each row execute function app.leads_before_write();

-- Recompute every lead of an organization (after rule or tag changes).
create or replace function app.rescore_leads(p_org uuid, p_lead uuid default null)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.leads l
     set score = (app.compute_lead_score(l) ->> 'score')::integer,
         score_breakdown = app.compute_lead_score(l) -> 'breakdown'
   where l.organization_id = p_org and (p_lead is null or l.id = p_lead);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Do Not Contact stage marks the contact as do-not-contact (blocks future outreach).
create or replace function app.leads_after_write()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  select kind into v_kind from public.lead_stages where id = new.stage_id;
  if v_kind = 'dnc' and (tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id) then
    update public.contacts set do_not_contact = true,
           do_not_contact_reason = coalesce(do_not_contact_reason, 'Lead moved to Do Not Contact')
     where id = new.contact_id and not do_not_contact;
  end if;

  if tg_op = 'INSERT' then
    insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata)
    values (new.organization_id, new.id, new.contact_id, auth.uid(),
            case when new.import_id is not null then 'lead.imported' else 'lead.created' end,
            jsonb_build_object('stage', (select key from public.lead_stages where id = new.stage_id),
                               'source', (select key from public.lead_sources where id = new.source_id)));
  else
    if new.stage_id is distinct from old.stage_id then
      insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata)
      values (new.organization_id, new.id, new.contact_id, auth.uid(), 'lead.stage_changed',
              jsonb_build_object('from', (select name from public.lead_stages where id = old.stage_id),
                                 'to', (select name from public.lead_stages where id = new.stage_id)));
    end if;
    if new.assigned_to is distinct from old.assigned_to then
      insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata)
      values (new.organization_id, new.id, new.contact_id, auth.uid(), 'lead.assigned',
              jsonb_build_object('from', old.assigned_to, 'to', new.assigned_to));
    end if;
    if new.deleted_at is distinct from old.deleted_at then
      insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type)
      values (new.organization_id, new.id, new.contact_id, auth.uid(),
              case when new.deleted_at is null then 'lead.restored' else 'lead.deleted' end);
    end if;
    if new.last_call_outcome is distinct from old.last_call_outcome and new.last_call_outcome is not null then
      insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata)
      values (new.organization_id, new.id, new.contact_id, auth.uid(), 'lead.call_outcome',
              jsonb_build_object('outcome', new.last_call_outcome));
    end if;
  end if;
  return null;
end;
$$;

create trigger leads_after_write
  after insert or update of stage_id, assigned_to, deleted_at, last_call_outcome on public.leads
  for each row execute function app.leads_after_write();

create or replace function app.contacts_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.email := lower(nullif(btrim(new.email), ''));
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
  elsif new.organization_id <> old.organization_id then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  return new;
end;
$$;
create trigger contacts_before_write before insert or update on public.contacts
  for each row execute function app.contacts_before_write();

-- Contact edits refresh the search text of their leads.
create or replace function app.contacts_after_update()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (new.first_name, new.last_name, new.email, new.phone, new.company)
     is distinct from (old.first_name, old.last_name, old.email, old.phone, old.company) then
    update public.leads set updated_at = updated_at where contact_id = new.id;
  end if;
  return null;
end;
$$;
create trigger contacts_after_update after update on public.contacts
  for each row execute function app.contacts_after_update();

-- Tag changes: activity + rescore.
create or replace function app.lead_tag_links_after()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.lead_tag_links;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  if not exists (select 1 from public.leads where id = v_row.lead_id) then return null; end if;
  insert into public.activities (organization_id, lead_id, actor_user_id, activity_type, metadata)
  values (v_row.organization_id, v_row.lead_id, auth.uid(),
          case when tg_op = 'DELETE' then 'lead.tag_removed' else 'lead.tag_added' end,
          jsonb_build_object('tag', (select name from public.lead_tags where id = v_row.tag_id)));
  perform app.rescore_leads(v_row.organization_id, v_row.lead_id);
  return null;
end;
$$;
create trigger lead_tag_links_after after insert or delete on public.lead_tag_links
  for each row execute function app.lead_tag_links_after();

create or replace function app.lead_tag_links_before()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.leads l join public.lead_tags t on t.organization_id = l.organization_id
                  where l.id = new.lead_id and t.id = new.tag_id and l.organization_id = new.organization_id) then
    raise exception 'INVALID_TAG' using errcode = 'VX422';
  end if;
  return new;
end;
$$;
create trigger lead_tag_links_before before insert on public.lead_tag_links
  for each row execute function app.lead_tag_links_before();

-- Custom values must reference an active field of the same organization, with a valid JSON type.
create or replace function app.lead_custom_values_before()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  f public.lead_custom_fields;
  t text := jsonb_typeof(new.value);
begin
  select * into f from public.lead_custom_fields where id = new.field_id;
  if f.id is null or f.organization_id <> new.organization_id or f.archived_at is not null
     or not exists (select 1 from public.leads l where l.id = new.lead_id and l.organization_id = new.organization_id) then
    raise exception 'INVALID_CUSTOM_FIELD' using errcode = 'VX422';
  end if;
  if not (
       (f.field_type in ('text', 'date', 'select', 'url', 'email', 'phone') and t = 'string')
    or (f.field_type = 'number' and t = 'number')
    or (f.field_type = 'boolean' and t = 'boolean')
    or (f.field_type = 'multiselect' and t = 'array')
  ) then
    raise exception 'INVALID_CUSTOM_VALUE' using errcode = 'VX422';
  end if;
  if f.field_type = 'select' and not (f.options ? (new.value #>> '{}')) then
    raise exception 'INVALID_CUSTOM_VALUE' using errcode = 'VX422';
  end if;
  if f.field_type = 'multiselect' and exists (
       select 1 from jsonb_array_elements_text(new.value) v where not (f.options ? v)) then
    raise exception 'INVALID_CUSTOM_VALUE' using errcode = 'VX422';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger lead_custom_values_before before insert or update on public.lead_custom_values
  for each row execute function app.lead_custom_values_before();

-- Notes: author + activity + engagement.
create or replace function app.lead_notes_before()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.author_id := coalesce(auth.uid(), new.author_id);
    if not exists (select 1 from public.leads where id = new.lead_id and organization_id = new.organization_id) then
      raise exception 'INVALID_REFERENCE' using errcode = 'VX422';
    end if;
  elsif new.lead_id <> old.lead_id or new.organization_id <> old.organization_id or new.author_id is distinct from old.author_id then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  return new;
end;
$$;
create trigger lead_notes_before before insert or update on public.lead_notes
  for each row execute function app.lead_notes_before();

create or replace function app.lead_notes_after()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.activities (organization_id, lead_id, actor_user_id, activity_type, metadata)
  values (new.organization_id, new.lead_id, auth.uid(), 'note.added', jsonb_build_object('note_id', new.id, 'preview', left(new.body, 140)));
  update public.leads set engagement_count = engagement_count + 1 where id = new.lead_id;
  return null;
end;
$$;
create trigger lead_notes_after after insert on public.lead_notes
  for each row execute function app.lead_notes_after();

-- Tasks: validation, completion timestamps, activity, lead.next_follow_up_at.
create or replace function app.tasks_before()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.lead_id is not null and not exists (select 1 from public.leads where id = new.lead_id and organization_id = new.organization_id) then
    raise exception 'INVALID_REFERENCE' using errcode = 'VX422';
  end if;
  if new.assigned_to is not null and not exists (select 1 from public.organization_members m
       where m.organization_id = new.organization_id and m.user_id = new.assigned_to and m.status = 'active') then
    raise exception 'INVALID_ASSIGNEE' using errcode = 'VX422';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.assigned_to := coalesce(new.assigned_to, auth.uid());
  elsif new.organization_id <> old.organization_id then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  new.completed_at := case when new.status = 'done' then coalesce(new.completed_at, now()) else null end;
  return new;
end;
$$;
create trigger tasks_before before insert or update on public.tasks
  for each row execute function app.tasks_before();

create or replace function app.refresh_follow_up(p_lead uuid)
returns void
language sql security definer
set search_path = ''
as $$
  update public.leads l
     set next_follow_up_at = (select min(t.due_at) from public.tasks t
                               where t.lead_id = l.id and t.status = 'open' and t.due_at is not null)
   where l.id = p_lead;
$$;

create or replace function app.tasks_after()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.tasks := case when tg_op = 'DELETE' then old else new end;
begin
  if v_row.lead_id is not null and exists (select 1 from public.leads where id = v_row.lead_id) then
    if tg_op = 'INSERT' then
      insert into public.activities (organization_id, lead_id, actor_user_id, activity_type, metadata)
      values (new.organization_id, new.lead_id, auth.uid(), 'task.created',
              jsonb_build_object('task_id', new.id, 'title', new.title, 'due_at', new.due_at));
    elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.status = 'done' then
      insert into public.activities (organization_id, lead_id, actor_user_id, activity_type, metadata)
      values (new.organization_id, new.lead_id, auth.uid(), 'task.completed', jsonb_build_object('task_id', new.id, 'title', new.title));
      update public.leads set engagement_count = engagement_count + 1 where id = new.lead_id;
    end if;
    perform app.refresh_follow_up(v_row.lead_id);
  end if;
  return null;
end;
$$;
create trigger tasks_after after insert or update or delete on public.tasks
  for each row execute function app.tasks_after();

-- Stage/source/field/tag configuration guards.
create or replace function app.lead_stages_guard()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.key <> old.key then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  if tg_op = 'UPDATE' and new.archived_at is not null and old.archived_at is null then
    if new.is_default then
      raise exception 'DEFAULT_STAGE_REQUIRED' using errcode = 'VX409';
    end if;
    if exists (select 1 from public.leads where stage_id = new.id and deleted_at is null) then
      raise exception 'STAGE_IN_USE' using errcode = 'VX409';
    end if;
  end if;
  return new;
end;
$$;
create trigger lead_stages_guard before update on public.lead_stages
  for each row execute function app.lead_stages_guard();

-- -----------------------------------------------------------------------------
-- Defaults per organization (new orgs via trigger; existing orgs backfilled below)
-- -----------------------------------------------------------------------------
create or replace function app.seed_crm_defaults(p_org uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.lead_stages (organization_id, key, name, color, kind, position, is_default) values
    (p_org, 'new',            'New',            '#64748b', 'open',  10, true),
    (p_org, 'contacted',      'Contacted',      '#0ea5e9', 'open',  20, false),
    (p_org, 'interested',     'Interested',     '#6366f1', 'open',  30, false),
    (p_org, 'qualified',      'Qualified',      '#8b5cf6', 'open',  40, false),
    (p_org, 'hot',            'Hot',            '#f97316', 'open',  50, false),
    (p_org, 'appointment',    'Appointment',    '#eab308', 'open',  60, false),
    (p_org, 'converted',      'Converted',      '#16a34a', 'won',   70, false),
    (p_org, 'lost',           'Lost',           '#94a3b8', 'lost',  80, false),
    (p_org, 'do_not_contact', 'Do Not Contact', '#dc2626', 'dnc',   90, false)
  on conflict do nothing;

  insert into public.lead_sources (organization_id, key, name) values
    (p_org, 'manual', 'Manual entry'), (p_org, 'import', 'CSV import'), (p_org, 'website', 'Website'),
    (p_org, 'meta_ads', 'Meta lead ads'), (p_org, 'google_ads', 'Google Ads'), (p_org, 'whatsapp', 'WhatsApp'),
    (p_org, 'inbound_call', 'Inbound call'), (p_org, 'referral', 'Referral'), (p_org, 'other', 'Other')
  on conflict do nothing;

  if not exists (select 1 from public.lead_scoring_rules where organization_id = p_org) then
    insert into public.lead_scoring_rules (organization_id, name, criterion, params, points, position) values
      (p_org, 'Interested on the call',          'call_outcome_in',      '{"values":["interested","callback_requested"]}', 20, 10),
      (p_org, 'Not interested / wrong number',   'call_outcome_in',      '{"values":["not_interested","wrong_number"]}',  -30, 20),
      (p_org, 'Wants an appointment',            'appointment_interest', '{}',                                             20, 30),
      (p_org, 'Buying within a month',           'timeline_in',          '{"values":["immediate","within_1_month"]}',      20, 40),
      (p_org, 'Buying within 3 months',          'timeline_in',          '{"values":["within_3_months"]}',                 10, 50),
      (p_org, 'Budget shared',                   'budget_at_least',      '{"amount":1}',                                   15, 60),
      (p_org, 'Requirements captured',           'has_requirements',     '{}',                                             10, 70),
      (p_org, 'Location known',                  'has_location',         '{}',                                              5, 80),
      (p_org, 'Engaged (3+ interactions)',       'engagement_at_least',  '{"count":3}',                                    10, 90),
      (p_org, 'Qualified / hot stage',           'stage_in',             '{"values":["qualified","hot","appointment"]}',   10, 100),
      (p_org, 'Lost or Do Not Contact',          'stage_in',             '{"values":["lost","do_not_contact"]}',         -100, 110);
  end if;
end;
$$;

create or replace function app.organizations_seed_crm()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_crm_defaults(new.id);
  return null;
end;
$$;
create trigger organizations_seed_crm after insert on public.organizations
  for each row execute function app.organizations_seed_crm();

select app.seed_crm_defaults(id) from public.organizations;

-- -----------------------------------------------------------------------------
-- Privileges + RLS
-- -----------------------------------------------------------------------------
revoke all on table
  public.contacts, public.lead_stages, public.lead_sources, public.leads, public.lead_tags, public.lead_tag_links,
  public.lead_custom_fields, public.lead_custom_values, public.lead_notes, public.tasks, public.activities,
  public.lead_scoring_rules, public.lead_imports
from anon, authenticated;

grant all on table
  public.contacts, public.lead_stages, public.lead_sources, public.leads, public.lead_tags, public.lead_tag_links,
  public.lead_custom_fields, public.lead_custom_values, public.lead_notes, public.tasks, public.activities,
  public.lead_scoring_rules, public.lead_imports
to service_role;

grant select on table
  public.contacts, public.lead_stages, public.lead_sources, public.leads, public.lead_tags, public.lead_tag_links,
  public.lead_custom_fields, public.lead_custom_values, public.lead_notes, public.tasks, public.activities,
  public.lead_scoring_rules, public.lead_imports
to authenticated;

grant insert (organization_id, first_name, last_name, email, phone, company, job_title, city, region, country_code,
              do_not_contact, do_not_contact_reason),
      update (first_name, last_name, email, phone, company, job_title, city, region, country_code,
              do_not_contact, do_not_contact_reason)
  on public.contacts to authenticated;
grant insert (organization_id, contact_id, title, stage_id, source_id, assigned_to, requirements, budget_amount,
              budget_currency, location, purchase_timeline, appointment_interest, last_call_outcome, utm_source,
              utm_medium, utm_campaign, utm_term, utm_content, referrer_url, landing_page_url, lost_reason, import_id),
      update (title, stage_id, source_id, assigned_to, requirements, budget_amount, budget_currency, location,
              purchase_timeline, appointment_interest, last_call_outcome, utm_source, utm_medium, utm_campaign,
              utm_term, utm_content, referrer_url, landing_page_url, lost_reason)
  on public.leads to authenticated;
grant insert, delete on public.lead_tag_links to authenticated;
grant insert, update (value), delete on public.lead_custom_values to authenticated;
grant insert (organization_id, lead_id, body, pinned), update (body, pinned), delete on public.lead_notes to authenticated;
grant insert (organization_id, lead_id, title, description, task_type, priority, status, due_at, assigned_to),
      update (title, description, task_type, priority, status, due_at, assigned_to), delete
  on public.tasks to authenticated;
grant insert (organization_id, key, name, color, kind, position, is_default),
      update (name, color, kind, position, is_default, archived_at)
  on public.lead_stages to authenticated;
grant insert (organization_id, key, name), update (name, archived_at) on public.lead_sources to authenticated;
grant insert (organization_id, name, color), update (name, color), delete on public.lead_tags to authenticated;
grant insert (organization_id, key, label, field_type, options, required, position),
      update (label, options, required, position, archived_at)
  on public.lead_custom_fields to authenticated;
grant insert (organization_id, name, criterion, params, points, active, position),
      update (name, criterion, params, points, active, position), delete
  on public.lead_scoring_rules to authenticated;
grant insert (id, organization_id, file_name, duplicate_mode, total_rows, created_count, updated_count, skipped_count,
              failed_count, errors)
  on public.lead_imports to authenticated;

alter table public.contacts            enable row level security;
alter table public.lead_stages         enable row level security;
alter table public.lead_sources        enable row level security;
alter table public.leads               enable row level security;
alter table public.lead_tags           enable row level security;
alter table public.lead_tag_links      enable row level security;
alter table public.lead_custom_fields  enable row level security;
alter table public.lead_custom_values  enable row level security;
alter table public.lead_notes          enable row level security;
alter table public.tasks               enable row level security;
alter table public.activities          enable row level security;
alter table public.lead_scoring_rules  enable row level security;
alter table public.lead_imports        enable row level security;

-- Configuration: readable by members with leads.read; editable with crm.configure.
create policy lead_stages_select on public.lead_stages for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.read') or app.is_superadmin());
create policy lead_stages_write on public.lead_stages for all to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'custom_pipelines'));

create policy lead_sources_select on public.lead_sources for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.read') or app.is_superadmin());
create policy lead_sources_write on public.lead_sources for all to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'crm_basic'));

create policy lead_tags_select on public.lead_tags for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.read') or app.is_superadmin());
-- Anyone who can write leads may create tags; renaming/deleting needs crm.configure.
create policy lead_tags_insert on public.lead_tags for insert to authenticated
  with check (app.can_write_crm(organization_id));
create policy lead_tags_update on public.lead_tags for update to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.can_write_crm(organization_id))
  with check (app.has_org_permission(organization_id, 'crm.configure') and app.can_write_crm(organization_id));
create policy lead_tags_delete on public.lead_tags for delete to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id));

create policy lead_custom_fields_select on public.lead_custom_fields for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.read') or app.is_superadmin());
create policy lead_custom_fields_write on public.lead_custom_fields for all to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'custom_fields'));

create policy lead_scoring_rules_select on public.lead_scoring_rules for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.read') or app.is_superadmin());
create policy lead_scoring_rules_write on public.lead_scoring_rules for all to authenticated
  using (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'crm.configure') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'crm_advanced'));

-- Contacts: visible to view_all, or if one of the contact's visible leads is yours, or you created it.
create policy contacts_select on public.contacts for select to authenticated
  using (deleted_at is null and (
         app.has_org_permission(organization_id, 'leads.view_all')
      or (app.has_org_permission(organization_id, 'leads.read') and (
            created_by = auth.uid()
         or exists (select 1 from public.leads l where l.contact_id = contacts.id and l.assigned_to = auth.uid() and l.deleted_at is null)))
      or app.is_superadmin()));
create policy contacts_insert on public.contacts for insert to authenticated
  with check (app.can_write_crm(organization_id));
create policy contacts_update on public.contacts for update to authenticated
  using (deleted_at is null and app.can_write_crm(organization_id))
  with check (app.can_write_crm(organization_id));

-- Leads.
create policy leads_select on public.leads for select to authenticated
  using (deleted_at is null and app.can_view_lead(organization_id, assigned_to));
create policy leads_insert on public.leads for insert to authenticated
  with check (app.can_write_crm(organization_id));
create policy leads_update on public.leads for update to authenticated
  using (deleted_at is null and app.can_view_lead(organization_id, assigned_to) and app.can_write_crm(organization_id))
  with check (app.can_write_crm(organization_id)
              and (app.has_org_permission(organization_id, 'leads.view_all') or assigned_to = auth.uid()));

-- Lead children follow the lead.
create policy lead_tag_links_select on public.lead_tag_links for select to authenticated using (app.can_view_lead_id(lead_id));
create policy lead_tag_links_write on public.lead_tag_links for all to authenticated
  using (app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id))
  with check (app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id));

create policy lead_custom_values_select on public.lead_custom_values for select to authenticated using (app.can_view_lead_id(lead_id));
create policy lead_custom_values_write on public.lead_custom_values for all to authenticated
  using (app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id))
  with check (app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id));

create policy lead_notes_select on public.lead_notes for select to authenticated using (app.can_view_lead_id(lead_id));
create policy lead_notes_insert on public.lead_notes for insert to authenticated
  with check (app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id));
-- Only the author edits a note; the author or leads.delete holders remove it.
create policy lead_notes_update on public.lead_notes for update to authenticated
  using (author_id = auth.uid() and app.can_view_lead_id(lead_id) and app.can_write_crm(organization_id))
  with check (author_id = auth.uid());
create policy lead_notes_delete on public.lead_notes for delete to authenticated
  using (app.can_view_lead_id(lead_id) and app.is_org_active(organization_id)
         and (author_id = auth.uid() or app.has_org_permission(organization_id, 'leads.delete')));

-- Tasks: visible if on a visible lead, or assigned to/created by you, or view_all.
create policy tasks_select on public.tasks for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.view_all')
      or (app.has_org_permission(organization_id, 'leads.read')
          and (assigned_to = auth.uid() or created_by = auth.uid() or (lead_id is not null and app.can_view_lead_id(lead_id))))
      or app.is_superadmin());
create policy tasks_insert on public.tasks for insert to authenticated
  with check (app.can_write_crm(organization_id) and (lead_id is null or app.can_view_lead_id(lead_id))
              and (assigned_to is null or assigned_to = auth.uid() or app.has_org_permission(organization_id, 'leads.assign')));
create policy tasks_update on public.tasks for update to authenticated
  using (app.can_write_crm(organization_id)
         and (app.has_org_permission(organization_id, 'leads.view_all') or assigned_to = auth.uid() or created_by = auth.uid()))
  with check (app.can_write_crm(organization_id)
              and (assigned_to = auth.uid() or created_by = auth.uid() or app.has_org_permission(organization_id, 'leads.assign')));
create policy tasks_delete on public.tasks for delete to authenticated
  using (app.is_org_active(organization_id)
         and (created_by = auth.uid() or app.has_org_permission(organization_id, 'leads.delete')));

-- Activities: read-only for customers (written by triggers).
create policy activities_select on public.activities for select to authenticated
  using ((lead_id is not null and app.can_view_lead_id(lead_id))
      or (lead_id is null and app.has_org_permission(organization_id, 'leads.view_all'))
      or app.is_superadmin());

create policy lead_imports_select on public.lead_imports for select to authenticated
  using (app.has_org_permission(organization_id, 'leads.import_export') or app.is_superadmin());
create policy lead_imports_insert on public.lead_imports for insert to authenticated
  with check (app.has_org_permission(organization_id, 'leads.import_export') and app.can_write_crm(organization_id));

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke execute on all functions in schema app from public;
grant execute on function
  app.org_feature_enabled(uuid, text),
  app.can_view_lead(uuid, uuid),
  app.can_view_lead_id(uuid),
  app.can_write_crm(uuid)
to authenticated, service_role;
grant execute on function
  app.compute_lead_score(public.leads),
  app.rescore_leads(uuid, uuid),
  app.refresh_follow_up(uuid),
  app.seed_crm_defaults(uuid)
to service_role;

-- Soft delete (leads.delete). Returns the number of leads deleted; invisible ids are ignored.
create or replace function public.delete_leads(p_org uuid, p_ids uuid[])
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not (app.has_org_permission(p_org, 'leads.delete') and app.is_org_active(p_org)) then
    raise exception 'MISSING_PERMISSION' using errcode = 'VX403';
  end if;
  update public.leads l set deleted_at = now()
   where l.organization_id = p_org and l.id = any (p_ids) and l.deleted_at is null
     and app.can_view_lead(l.organization_id, l.assigned_to);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Soft delete a contact and its leads (leads.delete).
create or replace function public.delete_contact(p_org uuid, p_contact uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not (app.has_org_permission(p_org, 'leads.delete') and app.has_org_permission(p_org, 'leads.view_all') and app.is_org_active(p_org)) then
    raise exception 'MISSING_PERMISSION' using errcode = 'VX403';
  end if;
  update public.leads set deleted_at = now() where organization_id = p_org and contact_id = p_contact and deleted_at is null;
  update public.contacts set deleted_at = now() where organization_id = p_org and id = p_contact and deleted_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'VX404';
  end if;
end;
$$;

revoke all on function public.delete_leads(uuid, uuid[]), public.delete_contact(uuid, uuid) from public, anon;
grant execute on function public.delete_leads(uuid, uuid[]), public.delete_contact(uuid, uuid) to authenticated, service_role;

-- Rescoring after rule changes is exposed as an RPC that checks crm.configure.
create or replace function public.rescore_organization_leads(p_org uuid)
returns integer
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.has_org_permission(p_org, 'crm.configure') then
    raise exception 'MISSING_PERMISSION' using errcode = 'VX403';
  end if;
  return app.rescore_leads(p_org);
end;
$$;
revoke all on function public.rescore_organization_leads(uuid) from public, anon;
grant execute on function public.rescore_organization_leads(uuid) to authenticated, service_role;
