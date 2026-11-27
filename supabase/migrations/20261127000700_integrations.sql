-- =============================================================================
-- VoxLead — Phase 5 — Customer-owned Integration Manager
-- Tables: provider_accounts, provider_credentials, phone_numbers, integration_events
--
-- * Customers connect THEIR OWN provider accounts (account_ownership_mode =
--   customer_owned). VoxLead never uses its own paid provider accounts for them.
-- * Secrets live only in provider_credentials, encrypted by the API with
--   AES-256-GCM (key from the server environment, never stored in the database).
--   Customers' database roles have NO access to that table at all.
-- * Environment (mock / sandbox / live) is chosen explicitly per account and is
--   never switched automatically. The API also caps it by VOXLEAD_INTEGRATION_MODE.
-- =============================================================================

insert into public.permissions (key, description) values
  ('integrations.read',   'View connected provider accounts, numbers and integration errors'),
  ('integrations.manage', 'Connect, test, rotate and disconnect provider accounts');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('integrations.read', 'integrations.manage'))
  or (r.key = 'manager' and p.key = 'integrations.read')
)
where r.organization_id is null;

create table public.provider_accounts (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  provider               text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  category               text not null check (category in ('ai_voice', 'telephony', 'messaging', 'lead_source', 'email', 'other')),
  display_name           text not null check (char_length(btrim(display_name)) between 1 and 80),
  environment            text not null check (environment in ('mock', 'sandbox', 'live')),
  account_ownership_mode text not null default 'customer_owned' check (account_ownership_mode in ('customer_owned', 'platform_managed')),
  status                 text not null default 'pending' check (status in ('pending', 'connected', 'error', 'disconnected')),
  -- Non-secret settings (region, account SID, default caller ID, …).
  config                 jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  -- Masked hints for display only (e.g. {"authToken": "••••9f2a"}). Never the secret.
  credential_hints       jsonb not null default '{}'::jsonb,
  credentials_updated_at timestamptz,
  -- Facts reported by the provider during the last successful test (account type, label…).
  provider_details       jsonb not null default '{}'::jsonb,
  capabilities           text[] not null default '{}',
  last_tested_at         timestamptz,
  last_test_ok           boolean,
  last_error             text check (char_length(last_error) <= 500),
  created_by             uuid references public.profiles (id) on delete set null,
  disconnected_at        timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  -- Platform-managed accounts are reserved for the future and not allowed yet.
  constraint provider_accounts_customer_owned check (account_ownership_mode = 'customer_owned')
);
create unique index provider_accounts_one_live_uidx
  on public.provider_accounts (organization_id, provider, environment) where status <> 'disconnected';
create index provider_accounts_org_idx on public.provider_accounts (organization_id, status);
create trigger provider_accounts_set_updated_at before update on public.provider_accounts for each row execute function app.set_updated_at();

-- Encrypted secrets. service_role only — no grants or policies for customers.
create table public.provider_credentials (
  provider_account_id uuid primary key references public.provider_accounts (id) on delete cascade,
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  -- base64 AES-256-GCM ciphertext, 12-byte IV and 16-byte auth tag. AAD binds the
  -- ciphertext to (organization_id, provider_account_id) so it cannot be moved.
  ciphertext          text not null,
  iv                  text not null,
  auth_tag            text not null,
  key_version         integer not null default 1,
  created_at          timestamptz not null default now(),
  rotated_at          timestamptz
);

create table public.phone_numbers (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  provider_account_id uuid not null references public.provider_accounts (id) on delete cascade,
  e164                text not null check (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  friendly_name       text check (char_length(friendly_name) <= 120),
  voice_enabled       boolean not null default true,
  sms_enabled         boolean not null default false,
  source              text not null check (source in ('synced', 'manual', 'mock')),
  provider_ref        text check (char_length(provider_ref) <= 255),
  status              text not null default 'active' check (status in ('active', 'removed')),
  synced_at           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index phone_numbers_account_e164_uidx on public.phone_numbers (provider_account_id, e164) where status = 'active';
create index phone_numbers_org_idx on public.phone_numbers (organization_id);
create trigger phone_numbers_set_updated_at before update on public.phone_numbers for each row execute function app.set_updated_at();

-- Connection history and errors (what customers see under "Integration errors").
create table public.integration_events (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  provider_account_id uuid references public.provider_accounts (id) on delete cascade,
  event_type          text not null check (event_type ~ '^[a-z_]{2,40}$'),
  ok                  boolean not null default true,
  message             text check (char_length(message) <= 500),
  actor_user_id       uuid,
  created_at          timestamptz not null default clock_timestamp()
);
create index integration_events_account_idx on public.integration_events (provider_account_id, created_at desc);

create or replace function app.audit_integration_events()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.event_type in ('connected', 'rotated', 'disconnected', 'reconnected', 'config_updated') then
    perform app.write_audit_log(new.organization_id, 'integration.' || new.event_type, 'provider_account', new.provider_account_id,
      jsonb_build_object('provider', (select provider from public.provider_accounts where id = new.provider_account_id),
                         'environment', (select environment from public.provider_accounts where id = new.provider_account_id)));
  end if;
  return null;
end;
$$;
create trigger integration_events_audit after insert on public.integration_events
  for each row execute function app.audit_integration_events();

-- -----------------------------------------------------------------------------
-- Privileges + RLS: customers READ through RLS; all writes go through the API
-- (service_role) after permission checks, because they involve encrypted secrets.
-- -----------------------------------------------------------------------------
revoke all on table public.provider_accounts, public.provider_credentials, public.phone_numbers, public.integration_events from anon, authenticated;
grant all on table public.provider_accounts, public.provider_credentials, public.phone_numbers, public.integration_events to service_role;
grant select on table public.provider_accounts, public.phone_numbers, public.integration_events to authenticated;

alter table public.provider_accounts    enable row level security;
alter table public.provider_credentials enable row level security;
alter table public.phone_numbers        enable row level security;
alter table public.integration_events   enable row level security;

create policy provider_accounts_select on public.provider_accounts for select to authenticated
  using (app.has_org_permission(organization_id, 'integrations.read') or app.is_superadmin());
create policy phone_numbers_select on public.phone_numbers for select to authenticated
  using (app.has_org_permission(organization_id, 'integrations.read') or app.is_superadmin());
create policy integration_events_select on public.integration_events for select to authenticated
  using (app.has_org_permission(organization_id, 'integrations.read') or app.is_superadmin());
-- provider_credentials: RLS on, no policies, no grants → unreachable for customers (even Superadmins).

revoke execute on all functions in schema app from public;
