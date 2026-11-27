-- =============================================================================
-- VoxLead — Phase 1 — Identity core
-- Tables: profiles, organizations, roles, permissions, role_permissions,
--         organization_members, invitations, platform_admins
-- Plus: private `app` schema with helper functions used by RLS policies.
--
-- Custom SQLSTATE codes raised by VoxLead functions/triggers (mapped by the API):
--   VX401 not authenticated   VX403 forbidden        VX404 not found
--   VX409 conflict            VX410 gone/expired     VX422 validation
--   VX429 limit reached
-- The exception MESSAGE is always a machine-readable code, e.g. 'LAST_OWNER'.
-- =============================================================================

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;
-- Functions in `app` are private: every migration that adds functions there ends
-- with `revoke execute on all functions in schema app from public` and grants
-- explicitly. (A per-schema default-privilege revoke cannot remove PUBLIC.)

-- -----------------------------------------------------------------------------
-- Generic helpers
-- -----------------------------------------------------------------------------
create or replace function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
create table public.profiles (
  id                      uuid primary key references auth.users (id) on delete cascade,
  email                   text not null,
  full_name               text check (full_name is null or char_length(full_name) <= 120),
  avatar_url              text check (avatar_url is null or char_length(avatar_url) <= 2048),
  locale                  text not null default 'en' check (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  timezone                text not null default 'UTC' check (char_length(timezone) <= 64),
  default_organization_id uuid,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index profiles_email_lower_idx on public.profiles (lower(email));

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- organizations (tenants)
-- -----------------------------------------------------------------------------
create table public.organizations (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null check (char_length(btrim(name)) between 2 and 120),
  slug                   text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
  status                 text not null default 'active'
                           check (status in ('active', 'suspended', 'deleted')),
  -- Who owns third-party provider accounts. Default and only active mode in
  -- Phase 1 is customer_owned; platform_managed is reserved for the future.
  account_ownership_mode text not null default 'customer_owned'
                           check (account_ownership_mode in ('customer_owned', 'platform_managed')),
  country_code           text check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  default_timezone       text not null default 'UTC' check (char_length(default_timezone) <= 64),
  logo_url               text check (logo_url is null or char_length(logo_url) <= 2048),
  created_by             uuid references public.profiles (id) on delete set null,
  suspended_at           timestamptz,
  suspended_reason       text check (suspended_reason is null or char_length(suspended_reason) <= 500),
  deleted_at             timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint organizations_slug_key unique (slug)
);
create index organizations_created_by_idx on public.organizations (created_by);
create index organizations_status_idx on public.organizations (status);

create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function app.set_updated_at();

alter table public.profiles
  add constraint profiles_default_organization_fk
  foreign key (default_organization_id) references public.organizations (id) on delete set null;

-- Validate timezone names against the server's tz database.
create or replace function app.validate_organization()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.name := btrim(new.name);
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.default_timezone) then
    raise exception 'INVALID_TIMEZONE' using errcode = 'VX422';
  end if;
  return new;
end;
$$;

create trigger organizations_validate
  before insert or update of name, default_timezone on public.organizations
  for each row execute function app.validate_organization();

-- -----------------------------------------------------------------------------
-- roles / permissions
-- -----------------------------------------------------------------------------
create table public.roles (
  id              uuid primary key default gen_random_uuid(),
  -- NULL = built-in system role shared by all organizations.
  organization_id uuid references public.organizations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,49}$'),
  name            text not null check (char_length(name) between 1 and 80),
  description     text,
  -- Hierarchy rank used for "who may manage whom". owner = 100.
  rank            integer not null check (rank between 1 and 100),
  is_system       boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index roles_system_key_uidx on public.roles (key) where organization_id is null;
create unique index roles_org_key_uidx on public.roles (organization_id, key) where organization_id is not null;

create trigger roles_set_updated_at
  before update on public.roles
  for each row execute function app.set_updated_at();

create table public.permissions (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique check (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null,
  created_at  timestamptz not null default now()
);

create table public.role_permissions (
  role_id       uuid not null references public.roles (id) on delete cascade,
  permission_id uuid not null references public.permissions (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (role_id, permission_id)
);
create index role_permissions_permission_idx on public.role_permissions (permission_id);

-- System roles (Superadmin is a PLATFORM role, see platform_admins below).
insert into public.roles (key, name, description, rank, is_system) values
  ('owner',       'Owner',       'Full control of the organization, including deletion and ownership.', 100, true),
  ('admin',       'Admin',       'Manages the organization, team and settings. Cannot delete the organization.', 80, true),
  ('manager',     'Manager',     'Manages day-to-day sales operations.', 60, true),
  ('sales_agent', 'Sales agent', 'Works assigned leads and conversations.', 40, true),
  ('viewer',      'Viewer',      'Read-only access.', 20, true);

-- Phase 1 permissions. Later phases add permissions through new migrations.
insert into public.permissions (key, description) values
  ('org.read',            'View organization details'),
  ('org.update',          'Edit organization settings'),
  ('org.delete',          'Delete the organization'),
  ('members.read',        'View team members and roles'),
  ('members.invite',      'Invite members and revoke invitations'),
  ('members.update_role', 'Change member roles and status'),
  ('members.remove',      'Remove members from the organization'),
  ('audit.read',          'View the organization audit log');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     r.key = 'owner'
  or (r.key = 'admin' and p.key <> 'org.delete')
  or (r.key in ('manager', 'sales_agent', 'viewer') and p.key in ('org.read', 'members.read'))
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- organization_members
-- -----------------------------------------------------------------------------
create table public.organization_members (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  role_id         uuid not null references public.roles (id) on delete restrict,
  status          text not null default 'active' check (status in ('active', 'suspended')),
  invited_by      uuid references public.profiles (id) on delete set null,
  joined_at       timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint organization_members_org_user_key unique (organization_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id);
create index organization_members_org_role_idx on public.organization_members (organization_id, role_id);

create trigger organization_members_set_updated_at
  before update on public.organization_members
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- invitations
-- -----------------------------------------------------------------------------
create table public.invitations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  email           text not null check (char_length(email) <= 320 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role_id         uuid not null references public.roles (id) on delete restrict,
  -- SHA-256 (hex) of the invitation token. The raw token is never stored.
  token_hash      text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  status          text not null default 'pending'
                    check (status in ('pending', 'accepted', 'revoked', 'expired')),
  invited_by      uuid references public.profiles (id) on delete set null,
  expires_at      timestamptz not null default (now() + interval '7 days'),
  accepted_by     uuid references public.profiles (id) on delete set null,
  accepted_at     timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint invitations_token_hash_key unique (token_hash)
);
create unique index invitations_one_pending_per_email_uidx
  on public.invitations (organization_id, lower(email)) where status = 'pending';
create index invitations_org_status_idx on public.invitations (organization_id, status);

create trigger invitations_set_updated_at
  before update on public.invitations
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- platform_admins (VoxLead Superadmins — platform staff, not tenants)
-- -----------------------------------------------------------------------------
create table public.platform_admins (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- RLS helper functions (SECURITY DEFINER so they can read membership tables
-- without recursive RLS evaluation). All pin search_path to ''.
-- -----------------------------------------------------------------------------
create or replace function app.is_superadmin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.platform_admins pa where pa.user_id = auth.uid());
$$;

create or replace function app.is_org_member(p_org uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    where m.organization_id = p_org
      and m.user_id = auth.uid()
      and m.status = 'active'
      and o.status <> 'deleted'
  );
$$;

create or replace function app.has_org_permission(p_org uuid, p_permission text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    join public.role_permissions rp on rp.role_id = m.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.organization_id = p_org
      and m.user_id = auth.uid()
      and m.status = 'active'
      and o.status <> 'deleted'
      and p.key = p_permission
  );
$$;

create or replace function app.is_org_active(p_org uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o where o.id = p_org and o.status = 'active');
$$;

-- Does the current user share at least one live organization with p_user?
create or replace function app.shares_org_with(p_user uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members mine
    join public.organization_members theirs on theirs.organization_id = mine.organization_id
    join public.organizations o on o.id = mine.organization_id
    where mine.user_id = auth.uid()
      and mine.status = 'active'
      and theirs.user_id = p_user
      and o.status <> 'deleted'
  );
$$;

-- Rank of a user's active membership in an org (NULL when not a member).
-- Not granted to `authenticated`; used only inside SECURITY DEFINER code.
create or replace function app.member_rank(p_org uuid, p_user uuid)
returns integer
language sql stable security definer
set search_path = ''
as $$
  select r.rank
  from public.organization_members m
  join public.roles r on r.id = m.role_id
  where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
$$;

-- Role-hierarchy rules (documented in docs/security.md):
--  * Owners may assign any role (including owner) and manage any member.
--  * Others may assign roles up to their own rank, never 'owner'.
--  * Others may only manage members whose current rank is strictly lower.
create or replace function app.can_assign_role(p_actor_rank integer, p_target_rank integer)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_actor_rank = 100 or (p_target_rank < 100 and p_target_rank <= p_actor_rank), false);
$$;

create or replace function app.can_manage_member(p_actor_rank integer, p_member_rank integer)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_actor_rank = 100 or p_member_rank < p_actor_rank, false);
$$;

revoke all on all functions in schema app from public;
grant execute on function
  app.is_superadmin(),
  app.is_org_member(uuid),
  app.has_org_permission(uuid, text),
  app.is_org_active(uuid),
  app.shares_org_with(uuid),
  app.can_assign_role(integer, integer),
  app.can_manage_member(integer, integer)
to authenticated, service_role;
grant execute on function app.member_rank(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- auth.users -> profiles sync
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_auth_user()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    nullif(left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 120), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_auth_user();

create or replace function app.handle_auth_user_email_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.profiles set email = lower(coalesce(new.email, '')) where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email)
  execute function app.handle_auth_user_email_change();

-- Backfill profiles for users who signed up before this migration ran.
insert into public.profiles (id, email, full_name)
select
  u.id,
  lower(coalesce(u.email, '')),
  nullif(left(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), 120), '')
from auth.users u
on conflict (id) do nothing;

-- default_organization_id must point to an org the user actually belongs to.
create or replace function app.validate_profile_default_org()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.default_organization_id is not null
     and new.default_organization_id is distinct from old.default_organization_id
     and not exists (
       select 1 from public.organization_members m
       join public.organizations o on o.id = m.organization_id
       where m.organization_id = new.default_organization_id
         and m.user_id = new.id
         and m.status = 'active'
         and o.status <> 'deleted'
     ) then
    raise exception 'NOT_A_MEMBER' using errcode = 'VX403';
  end if;
  return new;
end;
$$;

create trigger profiles_validate_default_org
  before update of default_organization_id on public.profiles
  for each row execute function app.validate_profile_default_org();

revoke execute on all functions in schema app from public;
