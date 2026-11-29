-- =============================================================================
-- VoxLead — Phase 10a — Reports, support tickets, developer console
--
-- * reports.read: organization reports (queries run through RLS, so people only
--   see the leads and calls they can already see).
-- * support_tickets / support_ticket_messages: customers open tickets; VoxLead
--   staff (Superadmins) answer them. Staff can add internal notes that customers
--   never see. Priority-support plans are flagged on the ticket.
-- * api_request_logs: one row per authenticated public API request, shown in the
--   developer console. No request bodies, no IP addresses.
-- Every write goes through the API (service role).
-- =============================================================================

insert into public.permissions (key, description) values
  ('reports.read',   'View organization reports'),
  ('support.manage', 'Open and reply to VoxLead support tickets');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on (
     (r.key in ('owner', 'admin', 'manager') and p.key in ('reports.read', 'support.manage'))
  or (r.key = 'viewer' and p.key = 'reports.read')
)
where r.organization_id is null;

-- -----------------------------------------------------------------------------
-- Support tickets
-- -----------------------------------------------------------------------------
create table public.support_tickets (
  id               uuid primary key default gen_random_uuid(),
  number           bigint generated always as identity unique,
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  subject          text not null check (char_length(btrim(subject)) between 3 and 200),
  category         text not null default 'question' check (category in ('question', 'bug', 'billing', 'integration', 'feature_request', 'account')),
  priority         text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  -- open = waiting for VoxLead, pending = waiting for the customer.
  status           text not null default 'open' check (status in ('open', 'pending', 'resolved', 'closed')),
  -- Snapshot of the plan's priority_support feature when the ticket was opened.
  priority_support boolean not null default false,
  created_by       uuid references public.profiles (id) on delete set null,
  assigned_to      uuid references public.profiles (id) on delete set null,
  last_message_at  timestamptz not null default clock_timestamp(),
  resolved_at      timestamptz,
  created_at       timestamptz not null default clock_timestamp(),
  updated_at       timestamptz not null default now()
);
create index support_tickets_org_idx on public.support_tickets (organization_id, last_message_at desc);
create index support_tickets_status_idx on public.support_tickets (status, priority_support desc, last_message_at);
create trigger support_tickets_set_updated_at before update on public.support_tickets for each row execute function app.set_updated_at();

create table public.support_ticket_messages (
  id              uuid primary key default gen_random_uuid(),
  ticket_id       uuid not null references public.support_tickets (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  author_id       uuid references public.profiles (id) on delete set null,
  author_type     text not null check (author_type in ('customer', 'staff')),
  body            text not null check (char_length(btrim(body)) between 1 and 10000),
  -- Staff-only notes; never returned to customers.
  internal        boolean not null default false check (not internal or author_type = 'staff'),
  created_at      timestamptz not null default clock_timestamp()
);
create index support_ticket_messages_ticket_idx on public.support_ticket_messages (ticket_id, created_at);

-- -----------------------------------------------------------------------------
-- Public API request log (developer console)
-- -----------------------------------------------------------------------------
create table public.api_request_logs (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  api_key_id      uuid references public.api_keys (id) on delete set null,
  request_id      text check (char_length(request_id) <= 100),
  method          text not null check (method in ('GET', 'POST', 'PATCH', 'PUT', 'DELETE')),
  path            text not null check (char_length(path) <= 300),
  status          integer not null check (status between 100 and 599),
  duration_ms     integer not null check (duration_ms >= 0),
  created_at      timestamptz not null default clock_timestamp()
);
create index api_request_logs_org_idx on public.api_request_logs (organization_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Privileges + RLS
-- -----------------------------------------------------------------------------
revoke all on table public.support_tickets, public.support_ticket_messages, public.api_request_logs from anon, authenticated;
grant all on table public.support_tickets, public.support_ticket_messages, public.api_request_logs to service_role;
grant select on table public.support_tickets, public.support_ticket_messages, public.api_request_logs to authenticated;

alter table public.support_tickets         enable row level security;
alter table public.support_ticket_messages enable row level security;
alter table public.api_request_logs        enable row level security;

create policy support_tickets_select on public.support_tickets for select to authenticated
  using (app.has_org_permission(organization_id, 'support.manage') or app.is_superadmin());
create policy support_ticket_messages_select on public.support_ticket_messages for select to authenticated
  using ((not internal and app.has_org_permission(organization_id, 'support.manage')) or app.is_superadmin());
create policy api_request_logs_select on public.api_request_logs for select to authenticated
  using (app.has_org_permission(organization_id, 'api_keys.manage') or app.is_superadmin());

revoke execute on all functions in schema app from public;
