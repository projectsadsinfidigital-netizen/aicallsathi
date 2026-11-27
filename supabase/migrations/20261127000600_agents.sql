-- =============================================================================
-- VoxLead — Phase 4 — AI Agent Studio
-- Tables: agents, agent_versions, agent_knowledge_documents, agent_test_runs
--
-- * An agent has an editable DRAFT config (jsonb, validated by the API) and
--   immutable published VERSIONS. Publishing snapshots the draft; rollback
--   publishes a new version from an old one (history stays linear).
-- * Templates live in code (packages/agent-engine) and are copied into the draft.
-- * Test runs use the MOCK conversation engine only — no AI provider is called
--   in this phase, and nothing is sent to customers.
-- * Plan features: ai_agent_basic to create; ai_agent_multiple + the ai_agents
--   limit for more than one agent (enforced here and in the API).
-- =============================================================================

insert into public.permissions (key, description) values
  ('agents.read',    'View AI agents, versions and test runs'),
  ('agents.manage',  'Create, edit, clone, test and archive AI agents and their knowledge'),
  ('agents.publish', 'Publish AI agents and roll back versions');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin') and p.key in ('agents.read', 'agents.manage', 'agents.publish'))
  or (r.key = 'manager' and p.key in ('agents.read', 'agents.manage'))
  or (r.key in ('sales_agent', 'viewer') and p.key = 'agents.read')
)
where r.organization_id is null;

create table public.agents (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  name               text not null check (char_length(btrim(name)) between 1 and 80),
  description        text check (char_length(description) <= 500),
  industry           text check (char_length(industry) <= 60),
  purpose            text check (char_length(purpose) <= 500),
  status             text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  template_key       text check (char_length(template_key) <= 60),
  draft_config       jsonb not null default '{}'::jsonb check (jsonb_typeof(draft_config) = 'object'),
  current_version_id uuid,
  created_by         uuid references public.profiles (id) on delete set null,
  updated_by         uuid references public.profiles (id) on delete set null,
  archived_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index agents_org_idx on public.agents (organization_id, status, updated_at desc);
create trigger agents_set_updated_at before update on public.agents for each row execute function app.set_updated_at();

create table public.agent_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  agent_id        uuid not null references public.agents (id) on delete cascade,
  version         integer not null check (version > 0),
  config          jsonb not null check (jsonb_typeof(config) = 'object'),
  -- Name/description/etc. at publish time.
  agent_snapshot  jsonb not null default '{}'::jsonb,
  change_note     text check (char_length(change_note) <= 500),
  rolled_back_from integer,
  published_by    uuid references public.profiles (id) on delete set null,
  published_at    timestamptz not null default now(),
  constraint agent_versions_agent_version_key unique (agent_id, version)
);
create index agent_versions_agent_idx on public.agent_versions (agent_id, version desc);

alter table public.agents
  add constraint agents_current_version_fk foreign key (current_version_id) references public.agent_versions (id) on delete set null;

create table public.agent_knowledge_documents (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  agent_id        uuid not null references public.agents (id) on delete cascade,
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  -- Approved business knowledge (plain text). The agent may only state facts found here or in FAQs.
  content         text not null check (char_length(content) between 1 and 50000),
  archived_at     timestamptz,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index agent_knowledge_agent_idx on public.agent_knowledge_documents (agent_id);
create trigger agent_knowledge_set_updated_at before update on public.agent_knowledge_documents for each row execute function app.set_updated_at();

create table public.agent_test_runs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  agent_id        uuid not null references public.agents (id) on delete cascade,
  -- NULL = tested against the draft.
  version_id      uuid references public.agent_versions (id) on delete set null,
  engine          text not null default 'mock' check (engine in ('mock')),
  status          text not null default 'active' check (status in ('active', 'completed')),
  config          jsonb not null,
  transcript      jsonb not null default '[]'::jsonb,
  state           jsonb not null default '{}'::jsonb,
  extraction      jsonb not null default '{}'::jsonb,
  applied_lead_id uuid references public.leads (id) on delete set null,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  ended_at        timestamptz
);
create index agent_test_runs_agent_idx on public.agent_test_runs (agent_id, created_at desc);
create trigger agent_test_runs_set_updated_at before update on public.agent_test_runs for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Guards
-- -----------------------------------------------------------------------------
-- Plan check: creating an agent needs ai_agent_basic; a second one needs
-- ai_agent_multiple; the total (non-archived) is capped by the ai_agents limit.
create or replace function app.agents_before_insert()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ent   jsonb;
  v_count integer;
  v_limit jsonb;
begin
  new.created_by := coalesce(auth.uid(), new.created_by);
  new.updated_by := new.created_by;
  new.status := 'draft';
  new.current_version_id := null;
  if auth.uid() is null then return new; end if;
  v_ent := app.organization_entitlements(new.organization_id);
  if not coalesce((v_ent -> 'features' ->> 'ai_agent_basic')::boolean, false) then
    raise exception 'FEATURE_NOT_IN_PLAN' using errcode = 'VX402';
  end if;
  select count(*) into v_count from public.agents where organization_id = new.organization_id and status <> 'archived';
  if v_count >= 1 and not coalesce((v_ent -> 'features' ->> 'ai_agent_multiple')::boolean, false) then
    raise exception 'PLAN_LIMIT_REACHED' using errcode = 'VX402';
  end if;
  v_limit := v_ent -> 'limits' -> 'ai_agents';
  if v_limit is not null and jsonb_typeof(v_limit) = 'number' and v_count >= (v_limit #>> '{}')::integer then
    raise exception 'PLAN_LIMIT_REACHED' using errcode = 'VX402';
  end if;
  return new;
end;
$$;
create trigger agents_before_insert before insert on public.agents
  for each row execute function app.agents_before_insert();

create or replace function app.agents_before_update()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.organization_id <> old.organization_id or new.created_by is distinct from old.created_by then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  if auth.uid() is not null and current_setting('voxlead.publishing', true) is distinct from 'on' then
    new.updated_by := auth.uid();
    -- Publishing state is changed only through publish_agent_version / archive.
    if new.current_version_id is distinct from old.current_version_id then
      raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
    end if;
    if new.status is distinct from old.status then
      if new.status = 'published' then
        raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
      end if;
      -- Un-archiving counts against the plan limit like creating.
      if old.status = 'archived' then
        if (select count(*) from public.agents where organization_id = new.organization_id and status <> 'archived')
           >= coalesce((app.organization_entitlements(new.organization_id) -> 'limits' ->> 'ai_agents')::integer, 2147483647) then
          raise exception 'PLAN_LIMIT_REACHED' using errcode = 'VX402';
        end if;
        new.status := case when new.current_version_id is null then 'draft' else 'published' end;
        new.archived_at := null;
      elsif new.status = 'archived' then
        new.archived_at := now();
      end if;
    end if;
  end if;
  return new;
end;
$$;
create trigger agents_before_update before update on public.agents
  for each row execute function app.agents_before_update();

-- Publish: snapshot a config as the next version and make it current.
create or replace function public.publish_agent_version(p_agent uuid, p_config jsonb, p_change_note text, p_rolled_back_from integer default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_agent   public.agents;
  v_version integer;
  v_id      uuid;
begin
  select * into v_agent from public.agents where id = p_agent for update;
  if v_agent.id is null or not app.has_org_permission(v_agent.organization_id, 'agents.publish') then
    raise exception 'AGENT_NOT_FOUND' using errcode = 'VX404';
  end if;
  if not app.is_org_active(v_agent.organization_id) then
    raise exception 'ORGANIZATION_SUSPENDED' using errcode = 'VX403';
  end if;
  if not app.org_feature_enabled(v_agent.organization_id, 'ai_agent_basic') then
    raise exception 'FEATURE_NOT_IN_PLAN' using errcode = 'VX402';
  end if;
  if v_agent.status = 'archived' then
    raise exception 'AGENT_ARCHIVED' using errcode = 'VX409';
  end if;
  select coalesce(max(version), 0) + 1 into v_version from public.agent_versions where agent_id = p_agent;
  insert into public.agent_versions (organization_id, agent_id, version, config, agent_snapshot, change_note, rolled_back_from, published_by)
  values (v_agent.organization_id, p_agent, v_version, p_config,
          jsonb_build_object('name', v_agent.name, 'description', v_agent.description, 'industry', v_agent.industry, 'purpose', v_agent.purpose),
          nullif(btrim(p_change_note), ''), p_rolled_back_from, auth.uid())
  returning id into v_id;
  -- This function is the only path that sets the current version (the update guard checks this flag).
  perform set_config('voxlead.publishing', 'on', true);
  update public.agents set current_version_id = v_id, status = 'published', draft_config = p_config, updated_by = auth.uid()
   where id = p_agent;
  perform set_config('voxlead.publishing', 'off', true);
  perform app.write_audit_log(v_agent.organization_id, 'agent.published', 'agent', p_agent,
    jsonb_build_object('version', v_version, 'rolled_back_from', p_rolled_back_from));
  return v_id;
end;
$$;

create or replace function app.agents_audit()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.write_audit_log(new.organization_id, 'agent.created', 'agent', new.id, jsonb_build_object('name', new.name, 'template', new.template_key));
  elsif new.status is distinct from old.status and new.status = 'archived' then
    perform app.write_audit_log(new.organization_id, 'agent.archived', 'agent', new.id, '{}'::jsonb);
  elsif new.status is distinct from old.status and old.status = 'archived' then
    perform app.write_audit_log(new.organization_id, 'agent.restored', 'agent', new.id, '{}'::jsonb);
  end if;
  return null;
end;
$$;
create trigger agents_audit after insert or update of status on public.agents
  for each row execute function app.agents_audit();

create or replace function app.agent_children_before()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.agents a where a.id = new.agent_id and a.organization_id = new.organization_id) then
    raise exception 'AGENT_NOT_FOUND' using errcode = 'VX404';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
  elsif new.agent_id <> old.agent_id or new.organization_id <> old.organization_id then
    raise exception 'IMMUTABLE_FIELD' using errcode = 'VX422';
  end if;
  return new;
end;
$$;
create trigger agent_knowledge_before before insert or update on public.agent_knowledge_documents
  for each row execute function app.agent_children_before();
create trigger agent_test_runs_before before insert or update on public.agent_test_runs
  for each row execute function app.agent_children_before();

-- -----------------------------------------------------------------------------
-- Privileges + RLS
-- -----------------------------------------------------------------------------
revoke all on table public.agents, public.agent_versions, public.agent_knowledge_documents, public.agent_test_runs from anon, authenticated;
grant all on table public.agents, public.agent_versions, public.agent_knowledge_documents, public.agent_test_runs to service_role;
grant select on table public.agents, public.agent_versions, public.agent_knowledge_documents, public.agent_test_runs to authenticated;
grant insert (organization_id, name, description, industry, purpose, template_key, draft_config),
      update (name, description, industry, purpose, draft_config, status)
  on public.agents to authenticated;
grant insert (organization_id, agent_id, title, content), update (title, content, archived_at), delete
  on public.agent_knowledge_documents to authenticated;
grant insert (organization_id, agent_id, version_id, config, transcript, state, extraction),
      update (status, transcript, state, extraction, applied_lead_id, ended_at)
  on public.agent_test_runs to authenticated;

alter table public.agents                    enable row level security;
alter table public.agent_versions            enable row level security;
alter table public.agent_knowledge_documents enable row level security;
alter table public.agent_test_runs           enable row level security;

create policy agents_select on public.agents for select to authenticated
  using (app.has_org_permission(organization_id, 'agents.read') or app.is_superadmin());
create policy agents_insert on public.agents for insert to authenticated
  with check (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id));
-- Editing needs the plan feature; archiving does not (customers can always tidy up).
create policy agents_update on public.agents for update to authenticated
  using (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id)
              and (status = 'archived' or app.org_feature_enabled(organization_id, 'ai_agent_basic')));

create policy agent_versions_select on public.agent_versions for select to authenticated
  using (app.has_org_permission(organization_id, 'agents.read') or app.is_superadmin());
-- No insert/update/delete: versions are immutable and created only by publish_agent_version.

create policy agent_knowledge_select on public.agent_knowledge_documents for select to authenticated
  using (app.has_org_permission(organization_id, 'agents.read') or app.is_superadmin());
create policy agent_knowledge_write on public.agent_knowledge_documents for all to authenticated
  using (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id))
  with check (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'ai_agent_basic'));

-- Test runs are private to the member who ran them (plus anyone with agents.publish).
create policy agent_test_runs_select on public.agent_test_runs for select to authenticated
  using ((app.has_org_permission(organization_id, 'agents.manage') and created_by = auth.uid())
      or app.has_org_permission(organization_id, 'agents.publish') or app.is_superadmin());
create policy agent_test_runs_insert on public.agent_test_runs for insert to authenticated
  with check (app.has_org_permission(organization_id, 'agents.manage') and app.is_org_active(organization_id)
              and app.org_feature_enabled(organization_id, 'ai_agent_basic'));
create policy agent_test_runs_update on public.agent_test_runs for update to authenticated
  using (created_by = auth.uid() and app.has_org_permission(organization_id, 'agents.manage'))
  with check (created_by = auth.uid() and app.has_org_permission(organization_id, 'agents.manage'));

revoke execute on all functions in schema app from public;
revoke all on function public.publish_agent_version(uuid, jsonb, text, integer) from public, anon;
grant execute on function public.publish_agent_version(uuid, jsonb, text, integer) to authenticated, service_role;
