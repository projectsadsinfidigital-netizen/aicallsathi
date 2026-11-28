-- =============================================================================
-- VoxLead — Phase 8 — Messaging, lead sources and the public API
--
-- * conversations / messages: WhatsApp, SMS and email threads per contact, sent
--   through the CUSTOMER's own provider accounts. Every outbound message passes
--   the channel-specific compliance check at send time; nothing is sent
--   automatically without consent (or, for replies, an inbound message inside
--   the provider's customer-service window).
-- * message_templates: reusable texts; WhatsApp templates mirror the templates
--   the customer had approved in their own WhatsApp Business Account.
-- * lead_form_submissions: idempotency + audit for Meta / Google lead forms.
--   Form leads are NEVER called or messaged automatically.
-- * api_keys: hashed (SHA-256) keys for the public API; the key is shown once.
-- =============================================================================

insert into public.permissions (key, description) values
  ('messages.read',   'View WhatsApp, SMS and email conversations'),
  ('messages.send',   'Send WhatsApp, SMS and email messages (compliance checks apply)'),
  ('api_keys.manage', 'Create and revoke public API keys');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('messages.read', 'messages.send', 'api_keys.manage'))
  or (r.key in ('manager', 'sales_agent') and p.key in ('messages.read', 'messages.send'))
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- Conversations and messages
-- -----------------------------------------------------------------------------
create table public.conversations (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  channel             text not null check (channel in ('whatsapp', 'sms', 'email')),
  provider_account_id uuid not null references public.provider_accounts (id) on delete restrict,
  contact_id          uuid not null references public.contacts (id) on delete cascade,
  lead_id             uuid references public.leads (id) on delete set null,
  -- The contact's address on this channel (E.164 phone or lowercase email).
  address             text not null check (char_length(address) between 3 and 320),
  last_message_at     timestamptz,
  -- Last message FROM the contact (WhatsApp 24-hour customer-service window).
  last_inbound_at     timestamptz,
  unread_count        integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index conversations_thread_uidx on public.conversations (provider_account_id, channel, lower(address));
create index conversations_org_recent_idx on public.conversations (organization_id, last_message_at desc nulls last);
create index conversations_contact_idx on public.conversations (contact_id);
create trigger conversations_set_updated_at before update on public.conversations for each row execute function app.set_updated_at();

create table public.messages (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  conversation_id     uuid not null references public.conversations (id) on delete cascade,
  provider_account_id uuid not null references public.provider_accounts (id) on delete restrict,
  direction           text not null check (direction in ('inbound', 'outbound')),
  channel             text not null check (channel in ('whatsapp', 'sms', 'email')),
  -- queued → sent → delivered → read (or failed). Inbound messages are 'received'.
  status              text not null check (status in ('queued', 'sent', 'delivered', 'read', 'failed', 'received')),
  body                text check (char_length(body) <= 10000),
  subject             text check (char_length(subject) <= 300),
  template_id         uuid,
  template_name       text check (char_length(template_name) <= 512),
  from_address        text,
  to_address          text,
  provider_message_id text check (char_length(provider_message_id) <= 255),
  error               text check (char_length(error) <= 500),
  -- Email unsubscribe link token (SHA-256 hex). The token itself is only in the email.
  unsubscribe_hash    text,
  sent_by             uuid references public.profiles (id) on delete set null,
  workflow_execution_id uuid references public.workflow_executions (id) on delete set null,
  sent_at             timestamptz,
  delivered_at        timestamptz,
  read_at             timestamptz,
  created_at          timestamptz not null default clock_timestamp(),
  updated_at          timestamptz not null default now()
);
create unique index messages_provider_uidx on public.messages (provider_account_id, provider_message_id) where provider_message_id is not null;
create index messages_conversation_idx on public.messages (conversation_id, created_at);
create trigger messages_set_updated_at before update on public.messages for each row execute function app.set_updated_at();

create table public.message_templates (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  channel             text not null check (channel in ('whatsapp', 'sms', 'email')),
  name                text not null check (char_length(btrim(name)) between 1 and 512),
  -- WhatsApp: the template language code (e.g. en, en_US, hi).
  language            text check (char_length(language) <= 15),
  category            text check (char_length(category) <= 30),
  subject             text check (char_length(subject) <= 300),
  -- Texts may use {{first_name}}, {{last_name}}, {{name}}, {{company}}.
  body                text not null check (char_length(body) between 1 and 5000),
  -- WhatsApp: number of {{n}} body parameters and how to fill each one.
  variables           text[] not null default '{}',
  -- local = created in VoxLead; synced = copied from the customer's WhatsApp Business Account.
  origin              text not null default 'local' check (origin in ('local', 'synced')),
  provider_account_id uuid references public.provider_accounts (id) on delete cascade,
  status              text not null default 'active' check (status in ('active', 'archived')),
  created_by          uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index message_templates_name_uidx on public.message_templates (organization_id, channel, name, coalesce(language, '')) where status = 'active';
create trigger message_templates_set_updated_at before update on public.message_templates for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Lead forms (Meta lead ads, Google Ads lead forms)
-- -----------------------------------------------------------------------------
create table public.lead_form_submissions (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  provider_account_id uuid not null references public.provider_accounts (id) on delete cascade,
  provider            text not null,
  external_id         text not null check (char_length(external_id) <= 255),
  form_id             text check (char_length(form_id) <= 255),
  campaign_ref        text check (char_length(campaign_ref) <= 255),
  is_test             boolean not null default false,
  status              text not null check (status in ('created', 'duplicate', 'failed')),
  lead_id             uuid references public.leads (id) on delete set null,
  error               text check (char_length(error) <= 500),
  received_at         timestamptz not null default clock_timestamp()
);
create unique index lead_form_submissions_uidx on public.lead_form_submissions (provider_account_id, external_id);
create index lead_form_submissions_account_idx on public.lead_form_submissions (provider_account_id, received_at desc);

-- -----------------------------------------------------------------------------
-- Public API keys
-- -----------------------------------------------------------------------------
create table public.api_keys (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 80),
  prefix          text not null check (char_length(prefix) between 8 and 20),
  key_hash        text not null unique,
  scopes          text[] not null check (scopes <@ '{leads:read,leads:write}'::text[] and cardinality(scopes) > 0),
  created_by      uuid references public.profiles (id) on delete set null,
  last_used_at    timestamptz,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz not null default now()
);
create index api_keys_org_idx on public.api_keys (organization_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Automation: inbound messages can trigger workflows.
-- -----------------------------------------------------------------------------
create or replace function app.messages_automation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_lead uuid;
begin
  if new.direction = 'inbound' and new.channel in ('whatsapp', 'sms') then
    select lead_id into v_lead from public.conversations where id = new.conversation_id;
    perform app.emit_automation_event(new.organization_id, new.channel || '.received', v_lead, new.id,
      jsonb_build_object('conversation_id', new.conversation_id, 'text', left(coalesce(new.body, ''), 1000)));
  end if;
  return null;
end;
$$;
create trigger messages_automation after insert on public.messages for each row execute function app.messages_automation();

-- -----------------------------------------------------------------------------
-- Privileges + RLS: customers read through RLS; writes go through the API
-- (service role) after permission, entitlement and compliance checks.
-- -----------------------------------------------------------------------------
revoke all on table public.conversations, public.messages, public.message_templates, public.lead_form_submissions, public.api_keys from anon, authenticated;
grant all on table public.conversations, public.messages, public.message_templates, public.lead_form_submissions, public.api_keys to service_role;
grant select on table public.conversations, public.messages, public.message_templates, public.lead_form_submissions to authenticated;
-- api_keys: customers never read key hashes directly (listed through the API without the hash).

alter table public.conversations         enable row level security;
alter table public.messages              enable row level security;
alter table public.message_templates     enable row level security;
alter table public.lead_form_submissions enable row level security;
alter table public.api_keys              enable row level security;

create policy conversations_select on public.conversations for select to authenticated
  using ((app.has_org_permission(organization_id, 'messages.read')
          and (app.has_org_permission(organization_id, 'leads.view_all') or (lead_id is not null and app.can_view_lead_id(lead_id))))
         or app.is_superadmin());
create policy messages_select on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id) or app.is_superadmin());
create policy message_templates_select on public.message_templates for select to authenticated
  using (app.has_org_permission(organization_id, 'messages.read') or app.is_superadmin());
create policy lead_form_submissions_select on public.lead_form_submissions for select to authenticated
  using (app.has_org_permission(organization_id, 'integrations.read') or app.is_superadmin());
-- api_keys: no policies → service role only.

revoke execute on all functions in schema app from public;
