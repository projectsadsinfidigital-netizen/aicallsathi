-- =============================================================================
-- VoxLead — Phase 1 — Audit logs
-- Append-only. Written exclusively by SECURITY DEFINER triggers/functions so the
-- application cannot forget (or skip) to log identity-sensitive changes.
-- The API attaches request metadata through transaction-local settings:
--   voxlead.request_id, voxlead.ip, voxlead.user_agent
-- =============================================================================

create table public.audit_logs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations (id) on delete cascade,
  -- No FK on purpose: audit history must survive user deletion.
  actor_user_id   uuid,
  actor_type      text not null check (actor_type in ('user', 'superadmin', 'system')),
  action          text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity_type     text not null,
  entity_id       uuid,
  metadata        jsonb not null default '{}'::jsonb,
  request_id      text check (request_id is null or char_length(request_id) <= 128),
  ip_address      inet,
  user_agent      text check (user_agent is null or char_length(user_agent) <= 512),
  created_at      timestamptz not null default now()
);
create index audit_logs_org_created_idx on public.audit_logs (organization_id, created_at desc);
create index audit_logs_actor_idx on public.audit_logs (actor_user_id, created_at desc);

revoke all on table public.audit_logs from anon, authenticated;
grant all on table public.audit_logs to service_role;
grant select on table public.audit_logs to authenticated;

alter table public.audit_logs enable row level security;

create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using (
    (organization_id is not null and app.has_org_permission(organization_id, 'audit.read'))
    or app.is_superadmin()
  );
-- No INSERT/UPDATE/DELETE policies or grants for authenticated: append-only via triggers.

create or replace function app.write_audit_log(
  p_org uuid,
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_ip    inet;
  v_type  text;
begin
  -- Skip when the organization no longer exists (e.g. hard-delete cascade).
  if p_org is not null and not exists (select 1 from public.organizations where id = p_org) then
    return;
  end if;

  begin
    v_ip := nullif(current_setting('voxlead.ip', true), '')::inet;
  exception when others then
    v_ip := null;
  end;

  v_type := case
    when v_actor is null then 'system'
    when app.is_superadmin() and (p_org is null or not exists (
      select 1 from public.organization_members m
      where m.organization_id = p_org and m.user_id = v_actor)) then 'superadmin'
    else 'user'
  end;

  insert into public.audit_logs (
    organization_id, actor_user_id, actor_type, action, entity_type, entity_id,
    metadata, request_id, ip_address, user_agent
  ) values (
    p_org, v_actor, v_type, p_action, p_entity_type, p_entity_id,
    coalesce(p_metadata, '{}'::jsonb),
    left(nullif(current_setting('voxlead.request_id', true), ''), 128),
    v_ip,
    left(nullif(current_setting('voxlead.user_agent', true), ''), 512)
  );
end;
$$;

revoke all on function app.write_audit_log(uuid, text, text, uuid, jsonb) from public;
grant execute on function app.write_audit_log(uuid, text, text, uuid, jsonb) to service_role;

-- organizations ---------------------------------------------------------------
create or replace function app.audit_organizations()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_changed text[];
begin
  if tg_op = 'INSERT' then
    perform app.write_audit_log(new.id, 'organization.created', 'organization', new.id,
      jsonb_build_object('name', new.name, 'slug', new.slug));
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      perform app.write_audit_log(new.id,
        case new.status when 'deleted' then 'organization.deleted'
                        when 'suspended' then 'organization.suspended'
                        else 'organization.reactivated' end,
        'organization', new.id,
        jsonb_build_object('from', old.status, 'to', new.status));
    end if;
    select array_agg(k) into v_changed
      from jsonb_each(to_jsonb(new)) n(k, v)
     where k not in ('updated_at', 'status', 'deleted_at', 'suspended_at', 'suspended_reason')
       and n.v is distinct from (to_jsonb(old) -> k);
    if v_changed is not null then
      perform app.write_audit_log(new.id, 'organization.updated', 'organization', new.id,
        jsonb_build_object('changed_fields', to_jsonb(v_changed)));
    end if;
  end if;
  return null;
end;
$$;

create trigger organizations_audit
  after insert or update on public.organizations
  for each row execute function app.audit_organizations();

-- organization_members --------------------------------------------------------
create or replace function app.audit_organization_members()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.write_audit_log(new.organization_id, 'member.added', 'organization_member', new.id,
      jsonb_build_object('user_id', new.user_id,
                         'role', (select key from public.roles where id = new.role_id)));
  elsif tg_op = 'UPDATE' then
    if new.role_id is distinct from old.role_id then
      perform app.write_audit_log(new.organization_id, 'member.role_changed', 'organization_member', new.id,
        jsonb_build_object('user_id', new.user_id,
                           'from', (select key from public.roles where id = old.role_id),
                           'to',   (select key from public.roles where id = new.role_id)));
    end if;
    if new.status is distinct from old.status then
      perform app.write_audit_log(new.organization_id, 'member.status_changed', 'organization_member', new.id,
        jsonb_build_object('user_id', new.user_id, 'from', old.status, 'to', new.status));
    end if;
  elsif tg_op = 'DELETE' then
    perform app.write_audit_log(old.organization_id,
      case when old.user_id = auth.uid() then 'member.left' else 'member.removed' end,
      'organization_member', old.id,
      jsonb_build_object('user_id', old.user_id,
                         'role', (select key from public.roles where id = old.role_id)));
  end if;
  return null;
end;
$$;

create trigger organization_members_audit
  after insert or update or delete on public.organization_members
  for each row execute function app.audit_organization_members();

-- invitations -----------------------------------------------------------------
create or replace function app.audit_invitations()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.write_audit_log(new.organization_id, 'invitation.created', 'invitation', new.id,
      jsonb_build_object('email', new.email,
                         'role', (select key from public.roles where id = new.role_id),
                         'expires_at', new.expires_at));
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    perform app.write_audit_log(new.organization_id, 'invitation.' || new.status, 'invitation', new.id,
      jsonb_build_object('email', new.email));
  end if;
  return null;
end;
$$;

create trigger invitations_audit
  after insert or update on public.invitations
  for each row execute function app.audit_invitations();

-- profiles (only changes made by the user themselves are interesting here) ----
create or replace function app.audit_profiles()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_changed text[];
begin
  select array_agg(k) into v_changed
    from jsonb_each(to_jsonb(new)) n(k, v)
   where k in ('full_name', 'avatar_url', 'locale', 'timezone', 'email')
     and n.v is distinct from (to_jsonb(old) -> k);
  if v_changed is not null then
    perform app.write_audit_log(null, 'profile.updated', 'profile', new.id,
      jsonb_build_object('changed_fields', to_jsonb(v_changed)));
  end if;
  return null;
end;
$$;

create trigger profiles_audit
  after update on public.profiles
  for each row execute function app.audit_profiles();

revoke execute on all functions in schema app from public;
