-- =============================================================================
-- VoxLead — Phase 1 — Row Level Security, privileges, guard triggers and RPCs
--
-- Principles:
--  * Every tenant-owned table has RLS enabled.
--  * `anon` gets NO table privileges. `authenticated` gets the minimum
--    (column-level where updates are allowed).
--  * Sensitive multi-row operations (create org, accept invitation, revoke
--    invitation, delete org) go through SECURITY DEFINER functions that perform
--    their own authorization checks.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Privileges: start from zero, then grant precisely.
-- (Supabase grants ALL to anon/authenticated by default on new public tables.)
-- -----------------------------------------------------------------------------
revoke all on table
  public.profiles, public.organizations, public.roles, public.permissions,
  public.role_permissions, public.organization_members, public.invitations,
  public.platform_admins
from anon, authenticated;

grant all on table
  public.profiles, public.organizations, public.roles, public.permissions,
  public.role_permissions, public.organization_members, public.invitations,
  public.platform_admins
to service_role;

grant select on table public.roles, public.permissions, public.role_permissions to authenticated;
grant select on table public.profiles to authenticated;
grant update (full_name, avatar_url, locale, timezone, default_organization_id) on table public.profiles to authenticated;
grant select on table public.organizations to authenticated;
grant update (name, country_code, default_timezone, logo_url) on table public.organizations to authenticated;
grant select, delete on table public.organization_members to authenticated;
grant update (role_id, status) on table public.organization_members to authenticated;
grant select on table public.invitations to authenticated;
grant insert (organization_id, email, role_id, token_hash, expires_at) on table public.invitations to authenticated;
grant select on table public.platform_admins to authenticated;

-- -----------------------------------------------------------------------------
-- Enable RLS
-- -----------------------------------------------------------------------------
alter table public.profiles             enable row level security;
alter table public.organizations        enable row level security;
alter table public.roles                enable row level security;
alter table public.permissions          enable row level security;
alter table public.role_permissions     enable row level security;
alter table public.organization_members enable row level security;
alter table public.invitations          enable row level security;
alter table public.platform_admins      enable row level security;

-- profiles --------------------------------------------------------------------
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or app.shares_org_with(id) or app.is_superadmin());

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- organizations ---------------------------------------------------------------
create policy organizations_select on public.organizations
  for select to authenticated
  using (app.is_org_member(id) or app.is_superadmin());

create policy organizations_update on public.organizations
  for update to authenticated
  using (status = 'active' and app.has_org_permission(id, 'org.update'))
  with check (status = 'active' and app.has_org_permission(id, 'org.update'));
-- No INSERT/DELETE policies: use public.create_organization / public.delete_organization.

-- roles / permissions ---------------------------------------------------------
create policy roles_select on public.roles
  for select to authenticated
  using (organization_id is null or app.is_org_member(organization_id));

create policy permissions_select on public.permissions
  for select to authenticated using (true);

create policy role_permissions_select on public.role_permissions
  for select to authenticated using (true);

-- organization_members --------------------------------------------------------
create policy organization_members_select on public.organization_members
  for select to authenticated
  using (app.is_org_member(organization_id) or app.is_superadmin());

create policy organization_members_update on public.organization_members
  for update to authenticated
  using (app.is_org_active(organization_id) and app.has_org_permission(organization_id, 'members.update_role'))
  with check (app.is_org_active(organization_id) and app.has_org_permission(organization_id, 'members.update_role'));

create policy organization_members_delete on public.organization_members
  for delete to authenticated
  using (
    user_id = auth.uid()  -- leaving an organization
    or (app.is_org_active(organization_id) and app.has_org_permission(organization_id, 'members.remove'))
  );
-- No INSERT policy: memberships are created only by create_organization / accept_invitation.

-- invitations -----------------------------------------------------------------
create policy invitations_select on public.invitations
  for select to authenticated
  using (app.has_org_permission(organization_id, 'members.invite'));

create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (app.is_org_active(organization_id) and app.has_org_permission(organization_id, 'members.invite'));

-- platform_admins -------------------------------------------------------------
create policy platform_admins_select_own on public.platform_admins
  for select to authenticated using (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- Guard: organization_members role hierarchy + last-owner protection
-- -----------------------------------------------------------------------------
create or replace function app.guard_organization_member_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor        uuid := auth.uid();
  v_actor_rank   integer;
  v_old_rank     integer;
  v_new_rank     integer;
  v_new_role_org uuid;
  v_removing_owner boolean;
begin
  -- Cascade from a hard-deleted organization: nothing to protect.
  if not exists (select 1 from public.organizations where id = old.organization_id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'UPDATE' then
    if new.organization_id <> old.organization_id or new.user_id <> old.user_id then
      raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
    end if;
    select r.rank, r.organization_id into v_new_rank, v_new_role_org
      from public.roles r where r.id = new.role_id;
    if v_new_rank is null or (v_new_role_org is not null and v_new_role_org <> new.organization_id) then
      raise exception 'INVALID_ROLE' using errcode = 'VX422';
    end if;
  end if;

  select r.rank into v_old_rank from public.roles r where r.id = old.role_id;

  -- Authorization by hierarchy (skipped for system/service context and superadmins).
  if v_actor is not null and not app.is_superadmin() then
    v_actor_rank := app.member_rank(old.organization_id, v_actor);
    if tg_op = 'DELETE' and old.user_id = v_actor then
      null; -- a member may always leave (subject to the last-owner rule below)
    else
      if old.user_id = v_actor then
        raise exception 'CANNOT_MODIFY_SELF' using errcode = 'VX403';
      end if;
      if not app.can_manage_member(v_actor_rank, v_old_rank) then
        raise exception 'ROLE_HIERARCHY_VIOLATION' using errcode = 'VX403';
      end if;
      if tg_op = 'UPDATE' and new.role_id <> old.role_id
         and not app.can_assign_role(v_actor_rank, v_new_rank) then
        raise exception 'ROLE_NOT_ASSIGNABLE' using errcode = 'VX403';
      end if;
    end if;
  end if;

  -- An organization must always keep at least one active owner.
  v_removing_owner := v_old_rank = 100 and old.status = 'active' and (
    tg_op = 'DELETE' or v_new_rank < 100 or new.status <> 'active'
  );
  if v_removing_owner and not exists (
    select 1 from public.organization_members m
    join public.roles r on r.id = m.role_id
    where m.organization_id = old.organization_id
      and m.id <> old.id
      and m.status = 'active'
      and r.rank = 100
  ) then
    raise exception 'LAST_OWNER' using errcode = 'VX409';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger organization_members_guard
  before update or delete on public.organization_members
  for each row execute function app.guard_organization_member_change();

-- Clear default_organization_id when a member leaves / is removed.
create or replace function app.clear_default_org_on_member_delete()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.profiles
     set default_organization_id = null
   where id = old.user_id and default_organization_id = old.organization_id;
  return old;
end;
$$;

create trigger organization_members_clear_default_org
  after delete on public.organization_members
  for each row execute function app.clear_default_org_on_member_delete();

-- -----------------------------------------------------------------------------
-- Guard: invitations
-- -----------------------------------------------------------------------------
create or replace function app.guard_invitation_insert()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor      uuid := auth.uid();
  v_role_rank  integer;
  v_role_org   uuid;
  v_actor_rank integer;
begin
  -- BEFORE triggers run before RLS WITH CHECK. Authorize first so this
  -- SECURITY DEFINER code can never leak information (e.g. membership of an
  -- email) to someone who is not allowed to invite into this organization.
  if v_actor is not null and not app.is_superadmin()
     and not app.has_org_permission(new.organization_id, 'members.invite') then
    raise exception 'new row violates row-level security policy for table "invitations"'
      using errcode = '42501';
  end if;

  new.email := lower(btrim(new.email));
  new.status := 'pending';
  new.invited_by := v_actor;
  new.accepted_by := null;
  new.accepted_at := null;
  new.revoked_at := null;

  if new.expires_at <= now() or new.expires_at > now() + interval '30 days' then
    raise exception 'INVALID_EXPIRY' using errcode = 'VX422';
  end if;

  select r.rank, r.organization_id into v_role_rank, v_role_org
    from public.roles r where r.id = new.role_id;
  if v_role_rank is null or (v_role_org is not null and v_role_org <> new.organization_id) then
    raise exception 'INVALID_ROLE' using errcode = 'VX422';
  end if;

  if v_actor is not null and not app.is_superadmin() then
    v_actor_rank := app.member_rank(new.organization_id, v_actor);
    if not app.can_assign_role(v_actor_rank, v_role_rank) then
      raise exception 'ROLE_NOT_ASSIGNABLE' using errcode = 'VX403';
    end if;
  end if;

  if exists (
    select 1 from public.organization_members m
    join public.profiles p on p.id = m.user_id
    where m.organization_id = new.organization_id and lower(p.email) = new.email
  ) then
    raise exception 'ALREADY_MEMBER' using errcode = 'VX409';
  end if;

  -- Lazily expire stale pending invitations for this email.
  update public.invitations
     set status = 'expired'
   where organization_id = new.organization_id
     and lower(email) = new.email
     and status = 'pending'
     and expires_at <= now();

  if exists (
    select 1 from public.invitations
    where organization_id = new.organization_id and lower(email) = new.email and status = 'pending'
  ) then
    raise exception 'INVITATION_PENDING' using errcode = 'VX409';
  end if;

  return new;
end;
$$;

create trigger invitations_guard_insert
  before insert on public.invitations
  for each row execute function app.guard_invitation_insert();

-- -----------------------------------------------------------------------------
-- RPC: create_organization — creates the org and makes the caller its owner.
-- -----------------------------------------------------------------------------
create or replace function public.create_organization(
  p_name text,
  p_slug text,
  p_country_code text default null,
  p_default_timezone text default 'UTC'
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_org_id     uuid;
  v_owner_role uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'VX404';
  end if;
  -- Abuse guard: cap live organizations created per user.
  if (select count(*) from public.organizations
       where created_by = v_uid and status <> 'deleted') >= 25 then
    raise exception 'ORGANIZATION_LIMIT_REACHED' using errcode = 'VX429';
  end if;

  insert into public.organizations (name, slug, country_code, default_timezone, created_by)
  values (p_name, lower(p_slug), upper(p_country_code), coalesce(p_default_timezone, 'UTC'), v_uid)
  returning id into v_org_id;

  select id into v_owner_role from public.roles where key = 'owner' and organization_id is null;

  insert into public.organization_members (organization_id, user_id, role_id)
  values (v_org_id, v_uid, v_owner_role);

  update public.profiles
     set default_organization_id = coalesce(default_organization_id, v_org_id)
   where id = v_uid;

  return v_org_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: delete_organization — soft delete, owner only, slug confirmation.
-- -----------------------------------------------------------------------------
create or replace function public.delete_organization(p_org uuid, p_confirm_slug text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_slug text;
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  if not app.has_org_permission(p_org, 'org.delete') then
    raise exception 'ORGANIZATION_NOT_FOUND' using errcode = 'VX404';
  end if;
  select slug into v_slug from public.organizations where id = p_org for update;
  if v_slug is distinct from lower(btrim(p_confirm_slug)) then
    raise exception 'SLUG_CONFIRMATION_MISMATCH' using errcode = 'VX422';
  end if;

  update public.organizations
     set status = 'deleted', deleted_at = now()
   where id = p_org;

  update public.profiles set default_organization_id = null where default_organization_id = p_org;

  update public.invitations set status = 'revoked', revoked_at = now()
   where organization_id = p_org and status = 'pending';
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: revoke_invitation
-- -----------------------------------------------------------------------------
create or replace function public.revoke_invitation(p_invitation_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_inv public.invitations;
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  select * into v_inv from public.invitations where id = p_invitation_id for update;
  if not found or not app.has_org_permission(v_inv.organization_id, 'members.invite') then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'VX404';
  end if;
  if not app.is_org_active(v_inv.organization_id) then
    raise exception 'ORGANIZATION_NOT_ACTIVE' using errcode = 'VX403';
  end if;
  if v_inv.status <> 'pending' then
    raise exception 'INVITATION_NOT_PENDING' using errcode = 'VX409';
  end if;
  update public.invitations set status = 'revoked', revoked_at = now() where id = p_invitation_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: get_invitation_preview — what an invitee sees before accepting.
-- -----------------------------------------------------------------------------
create or replace function public.get_invitation_preview(p_token text)
returns table (
  invitation_id     uuid,
  organization_id   uuid,
  organization_name text,
  role_key          text,
  role_name         text,
  email             text,
  status            text,
  expires_at        timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  return query
    select i.id, o.id, o.name, r.key, r.name, i.email,
           case when i.status = 'pending' and i.expires_at <= now() then 'expired' else i.status end,
           i.expires_at
    from public.invitations i
    join public.organizations o on o.id = i.organization_id
    join public.roles r on r.id = i.role_id
    where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
      and o.status = 'active';
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: accept_invitation — invitee joins the organization.
-- Requires the caller's CONFIRMED account email to match the invitation.
-- Idempotent for an invitation already accepted by the same user.
-- -----------------------------------------------------------------------------
create or replace function public.accept_invitation(p_token text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_inv       public.invitations;
  v_email     text;
  v_confirmed timestamptz;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;

  select * into v_inv from public.invitations
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   for update;
  if not found then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'VX404';
  end if;

  if v_inv.status = 'accepted' and v_inv.accepted_by = v_uid then
    return v_inv.organization_id;
  end if;
  if v_inv.status <> 'pending' then
    raise exception 'INVITATION_%', upper(v_inv.status) using errcode = 'VX410';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'INVITATION_EXPIRED' using errcode = 'VX410';
  end if;
  if not app.is_org_active(v_inv.organization_id) then
    raise exception 'ORGANIZATION_NOT_ACTIVE' using errcode = 'VX403';
  end if;

  select lower(u.email), u.email_confirmed_at into v_email, v_confirmed
    from auth.users u where u.id = v_uid;
  if v_confirmed is null then
    raise exception 'EMAIL_NOT_CONFIRMED' using errcode = 'VX403';
  end if;
  if v_email is distinct from lower(v_inv.email) then
    raise exception 'INVITATION_EMAIL_MISMATCH' using errcode = 'VX403';
  end if;

  insert into public.organization_members (organization_id, user_id, role_id, invited_by)
  values (v_inv.organization_id, v_uid, v_inv.role_id, v_inv.invited_by)
  on conflict (organization_id, user_id) do nothing;

  update public.invitations
     set status = 'accepted', accepted_by = v_uid, accepted_at = now()
   where id = v_inv.id;

  update public.profiles
     set default_organization_id = coalesce(default_organization_id, v_inv.organization_id)
   where id = v_uid;

  return v_inv.organization_id;
end;
$$;

-- Function privileges: authenticated only, never anon/public.
revoke all on function
  public.create_organization(text, text, text, text),
  public.delete_organization(uuid, text),
  public.revoke_invitation(uuid),
  public.get_invitation_preview(text),
  public.accept_invitation(text)
from public, anon;

grant execute on function
  public.create_organization(text, text, text, text),
  public.delete_organization(uuid, text),
  public.revoke_invitation(uuid),
  public.get_invitation_preview(text),
  public.accept_invitation(text)
to authenticated, service_role;

revoke execute on all functions in schema app from public;
