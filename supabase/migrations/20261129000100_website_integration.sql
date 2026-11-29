-- =============================================================================
-- VoxLead — Phase 9 — Website integration
--
-- * websites: a customer's existing website, identified by a PUBLIC site key that
--   goes into the embed snippet. The widget only works on the website's domain
--   once the customer has proved they control it (DNS TXT record or a file).
-- * website_forms / website_form_submissions: forms built in VoxLead and shown by
--   the widget. Each submission creates (or links) a CRM lead with source
--   "website". A consent record is created ONLY when the visitor ticks the form's
--   consent box. Website leads are never called or messaged automatically.
-- * website_chat_sessions: chatbot conversations (the agent engine, Phase 4).
-- * website_events: anonymous, cookieless analytics (no IP address, no user agent).
-- Plan features: website_integration (+ websites limit), website_form_builder,
-- website_chatbot, website_analytics.
-- =============================================================================

insert into public.permissions (key, description) values
  ('websites.read',   'View connected websites, form submissions, chats and website analytics'),
  ('websites.manage', 'Connect websites, verify domains, build forms and configure the chatbot');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('websites.read', 'websites.manage'))
  or (r.key = 'manager' and p.key = 'websites.read')
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- Websites
-- -----------------------------------------------------------------------------
create table public.websites (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  name                text not null check (char_length(btrim(name)) between 1 and 120),
  -- Lowercase host name without scheme, port, path or a leading "www.".
  domain              text not null check (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$' and char_length(domain) <= 253),
  allow_subdomains    boolean not null default false,
  -- Public identifier used by the embed snippet (not a secret).
  site_key            text not null unique check (site_key ~ '^vxs_[A-Za-z0-9_-]{16,64}$'),
  verification_token  text not null check (char_length(verification_token) between 16 and 100),
  verification_method text check (verification_method in ('dns_txt', 'html_file', 'simulated')),
  verified_at         timestamptz,
  last_check_at       timestamptz,
  last_check_error    text check (char_length(last_check_error) <= 500),
  status              text not null default 'active' check (status in ('active', 'disabled')),
  analytics_enabled   boolean not null default true,
  chatbot_enabled     boolean not null default false,
  chatbot_agent_id    uuid references public.agents (id) on delete set null,
  chatbot_title       text not null default 'Chat with us' check (char_length(btrim(chatbot_title)) between 1 and 60),
  chatbot_color       text not null default '#2563eb' check (chatbot_color ~ '^#[0-9a-fA-F]{6}$'),
  -- Optional consent box shown before the chatbot collects contact details.
  chatbot_consent     jsonb not null default '{"enabled": false, "channels": [], "text": ""}'::jsonb,
  created_by          uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index websites_org_domain_uidx on public.websites (organization_id, domain);
create index websites_org_idx on public.websites (organization_id, created_at);
create trigger websites_set_updated_at before update on public.websites for each row execute function app.set_updated_at();

-- Plan check (also for service-role writes): website_integration + the websites limit.
create or replace function app.websites_before_insert()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ent   jsonb;
  v_count integer;
  v_limit jsonb;
begin
  v_ent := app.organization_entitlements(new.organization_id);
  if not coalesce((v_ent -> 'features' ->> 'website_integration')::boolean, false) then
    raise exception 'FEATURE_NOT_IN_PLAN' using errcode = 'VX402';
  end if;
  -- Serialize concurrent inserts per organization so the limit cannot be exceeded.
  perform pg_advisory_xact_lock(hashtextextended('websites:' || new.organization_id::text, 0));
  select count(*) into v_count from public.websites where organization_id = new.organization_id;
  v_limit := v_ent -> 'limits' -> 'websites';
  if v_limit is not null and jsonb_typeof(v_limit) = 'number' and v_count >= (v_limit #>> '{}')::integer then
    raise exception 'PLAN_LIMIT_REACHED' using errcode = 'VX402';
  end if;
  return new;
end;
$$;
create trigger websites_before_insert before insert on public.websites
  for each row execute function app.websites_before_insert();

-- The domain cannot change after creation (a new domain needs a new verification).
create or replace function app.websites_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.organization_id <> old.organization_id or new.domain <> old.domain or new.site_key <> old.site_key then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  return new;
end;
$$;
create trigger websites_before_update before update on public.websites
  for each row execute function app.websites_before_update();

-- -----------------------------------------------------------------------------
-- Forms
-- -----------------------------------------------------------------------------
create table public.website_forms (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  website_id      uuid not null references public.websites (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 120),
  -- [{key, label, type, required, options[], maps}] (validated by the API).
  fields          jsonb not null check (jsonb_typeof(fields) = 'array'),
  submit_label    text not null default 'Submit' check (char_length(btrim(submit_label)) between 1 and 40),
  success_message text not null default 'Thank you! We will get back to you soon.' check (char_length(success_message) between 1 and 300),
  -- {enabled, channels[], text, policyVersion}
  consent         jsonb not null default '{"enabled": false, "channels": [], "text": ""}'::jsonb,
  status          text not null default 'active' check (status in ('active', 'archived')),
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index website_forms_website_idx on public.website_forms (website_id, created_at);
create trigger website_forms_set_updated_at before update on public.website_forms for each row execute function app.set_updated_at();

create table public.website_form_submissions (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  website_id           uuid not null references public.websites (id) on delete cascade,
  form_id              uuid not null references public.website_forms (id) on delete cascade,
  -- Generated by the widget; makes retries idempotent.
  client_submission_id text not null check (char_length(client_submission_id) between 8 and 64),
  status               text not null check (status in ('created', 'duplicate', 'failed', 'spam')),
  lead_id              uuid references public.leads (id) on delete set null,
  consent_given        boolean not null default false,
  -- The visitor's answers (shown to the customer; PII).
  data                 jsonb not null default '{}'::jsonb,
  page_url             text check (char_length(page_url) <= 2048),
  error                text check (char_length(error) <= 500),
  received_at          timestamptz not null default clock_timestamp()
);
create unique index website_form_submissions_uidx on public.website_form_submissions (form_id, client_submission_id);
create index website_form_submissions_website_idx on public.website_form_submissions (website_id, received_at desc);

-- -----------------------------------------------------------------------------
-- Chatbot sessions
-- -----------------------------------------------------------------------------
create table public.website_chat_sessions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  website_id      uuid not null references public.websites (id) on delete cascade,
  agent_id        uuid references public.agents (id) on delete set null,
  -- The published agent configuration the session started with.
  config          jsonb not null,
  -- SHA-256 of the session token held by the visitor's browser.
  token_hash      text not null,
  visitor_id      text check (char_length(visitor_id) <= 64),
  page_url        text check (char_length(page_url) <= 2048),
  transcript      jsonb not null default '[]'::jsonb,
  state           jsonb not null default '{}'::jsonb,
  extraction      jsonb,
  status          text not null default 'active' check (status in ('active', 'completed')),
  lead_id         uuid references public.leads (id) on delete set null,
  message_count   integer not null default 0,
  created_at      timestamptz not null default clock_timestamp(),
  updated_at      timestamptz not null default now(),
  ended_at        timestamptz
);
create index website_chat_sessions_website_idx on public.website_chat_sessions (website_id, created_at desc);
create trigger website_chat_sessions_set_updated_at before update on public.website_chat_sessions for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Analytics (anonymous: random visitor id from the browser, no IP / user agent)
-- -----------------------------------------------------------------------------
create table public.website_events (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  website_id      uuid not null references public.websites (id) on delete cascade,
  event_type      text not null check (event_type in ('page_view', 'form_view', 'form_submit', 'chat_open', 'chat_lead')),
  visitor_id      text not null check (char_length(visitor_id) between 8 and 64),
  path            text check (char_length(path) <= 500),
  referrer_host   text check (char_length(referrer_host) <= 253),
  utm_source      text check (char_length(utm_source) <= 200),
  utm_medium      text check (char_length(utm_medium) <= 200),
  utm_campaign    text check (char_length(utm_campaign) <= 200),
  form_id         uuid,
  occurred_at     timestamptz not null default clock_timestamp()
);
create index website_events_website_time_idx on public.website_events (website_id, occurred_at);

-- -----------------------------------------------------------------------------
-- Privileges + RLS: customers read through RLS; every write goes through the API
-- (service role) after permission, entitlement, domain and spam checks.
-- -----------------------------------------------------------------------------
revoke all on table public.websites, public.website_forms, public.website_form_submissions, public.website_chat_sessions, public.website_events from anon, authenticated;
grant all on table public.websites, public.website_forms, public.website_form_submissions, public.website_chat_sessions, public.website_events to service_role;
grant select on table public.websites, public.website_forms, public.website_form_submissions, public.website_chat_sessions, public.website_events to authenticated;

alter table public.websites                 enable row level security;
alter table public.website_forms            enable row level security;
alter table public.website_form_submissions enable row level security;
alter table public.website_chat_sessions    enable row level security;
alter table public.website_events           enable row level security;

create policy websites_select on public.websites for select to authenticated
  using (app.has_org_permission(organization_id, 'websites.read') or app.is_superadmin());
create policy website_forms_select on public.website_forms for select to authenticated
  using (app.has_org_permission(organization_id, 'websites.read') or app.is_superadmin());
create policy website_form_submissions_select on public.website_form_submissions for select to authenticated
  using (app.has_org_permission(organization_id, 'websites.read') or app.is_superadmin());
create policy website_chat_sessions_select on public.website_chat_sessions for select to authenticated
  using (app.has_org_permission(organization_id, 'websites.read') or app.is_superadmin());
create policy website_events_select on public.website_events for select to authenticated
  using (app.has_org_permission(organization_id, 'websites.read') or app.is_superadmin());

revoke execute on all functions in schema app from public;
