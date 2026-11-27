-- =============================================================================
-- VoxLead — Phase 2 — Subscription billing
--
-- VoxLead sells SOFTWARE SUBSCRIPTIONS. This schema covers only VoxLead's own
-- subscription revenue (Razorpay for India, Stripe internationally). Customers'
-- third-party usage (telephony, AI, WhatsApp, …) is paid by the customer directly
-- to those providers and is never billed or stored here.
--
-- Tables: plans, plan_prices, plan_price_provider_refs, plan_features,
--         plan_entitlements, subscriptions, subscription_items, invoices,
--         subscription_payments, refunds, payment_events, subscription_events
--
-- Security model:
--  * Customers can READ their own organization's billing records (billing.read).
--  * Customers can NEVER write billing records directly. Every state change is
--    made by the API as service_role after verifying a provider webhook signature
--    (or an authorized user action), or by SECURITY DEFINER RPCs that perform
--    their own checks. Frontend "payment succeeded" messages are never trusted.
--  * The plan catalog is editable only by platform Superadmins.
--
-- New SQLSTATE: VX402 = payment/subscription required (HTTP 402).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('billing.read',   'View the subscription, invoices and payment history'),
  ('billing.manage', 'Choose plans, pay, change, cancel or pause the subscription');

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key in ('billing.read', 'billing.manage')
where r.organization_id is null and r.key in ('owner', 'admin');

-- -----------------------------------------------------------------------------
-- Plan catalog
-- -----------------------------------------------------------------------------
create table public.plans (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (description is null or char_length(description) <= 500),
  status      text not null default 'active' check (status in ('active', 'archived')),
  is_public   boolean not null default true,
  -- Custom plans (e.g. Enterprise) are sold by the sales team, not self-serve checkout.
  is_custom   boolean not null default false,
  -- 0 disables the free trial for this plan.
  trial_days  integer not null default 0 check (trial_days between 0 and 90),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger plans_set_updated_at
  before update on public.plans
  for each row execute function app.set_updated_at();

-- A price is immutable once created (amount/currency/interval); to change a
-- price, archive it and create a new one. Existing subscribers keep the price
-- they signed up with until they change plan.
create table public.plan_prices (
  id               uuid primary key default gen_random_uuid(),
  plan_id          uuid not null references public.plans (id) on delete restrict,
  billing_interval text not null check (billing_interval in ('month', 'year')),
  currency         text not null check (currency ~ '^[A-Z]{3}$'),
  amount_minor     bigint not null check (amount_minor > 0 and amount_minor < 100000000000),
  -- Tax is included in amount_minor; tax_rate_bps is used to show the breakdown
  -- on invoices (e.g. 1800 = 18% GST).
  tax_rate_bps     integer not null default 0 check (tax_rate_bps between 0 and 5000),
  status           text not null default 'active' check (status in ('active', 'archived')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index plan_prices_one_active_uidx
  on public.plan_prices (plan_id, billing_interval, currency) where status = 'active';
create index plan_prices_plan_idx on public.plan_prices (plan_id);

create trigger plan_prices_set_updated_at
  before update on public.plan_prices
  for each row execute function app.set_updated_at();

create or replace function app.guard_plan_price_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.plan_id <> old.plan_id or new.billing_interval <> old.billing_interval
     or new.currency <> old.currency or new.amount_minor <> old.amount_minor then
    raise exception 'PRICE_IMMUTABLE' using errcode = 'VX422';
  end if;
  return new;
end;
$$;

create trigger plan_prices_guard_update
  before update on public.plan_prices
  for each row execute function app.guard_plan_price_update();

-- Provider-side catalog objects (e.g. Razorpay plan ids) per environment, created
-- on demand by the API. Sandbox and live ids are never mixed.
create table public.plan_price_provider_refs (
  plan_price_id uuid not null references public.plan_prices (id) on delete cascade,
  provider      text not null check (provider in ('razorpay', 'stripe')),
  environment   text not null check (environment in ('sandbox', 'live')),
  provider_ref  text not null check (char_length(provider_ref) <= 255),
  created_at    timestamptz not null default now(),
  primary key (plan_price_id, provider, environment)
);

create table public.plan_features (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,49}$'),
  name        text not null,
  description text,
  -- boolean = on/off feature; limit = numeric cap (NULL limit_value = unlimited)
  kind        text not null check (kind in ('boolean', 'limit')),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

create table public.plan_entitlements (
  plan_id     uuid not null references public.plans (id) on delete cascade,
  feature_key text not null references public.plan_features (key) on delete cascade,
  enabled     boolean not null default true,
  limit_value integer check (limit_value is null or limit_value >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (plan_id, feature_key)
);

create trigger plan_entitlements_set_updated_at
  before update on public.plan_entitlements
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Subscriptions
-- -----------------------------------------------------------------------------
create table public.subscriptions (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations (id) on delete cascade,
  plan_id                  uuid not null references public.plans (id) on delete restrict,
  -- NULL while on a free trial (no price chosen yet).
  plan_price_id            uuid references public.plan_prices (id) on delete restrict,
  status                   text not null check (status in
                             ('incomplete', 'trialing', 'active', 'past_due', 'paused', 'canceled', 'expired')),
  -- NULL for trials. 'mock' only exists while BILLING_MODE=mock.
  provider                 text check (provider in ('mock', 'razorpay', 'stripe', 'manual')),
  environment              text check (environment in ('mock', 'sandbox', 'live')),
  provider_customer_id     text check (char_length(provider_customer_id) <= 255),
  provider_subscription_id text check (char_length(provider_subscription_id) <= 255),
  provider_checkout_id     text check (char_length(provider_checkout_id) <= 255),
  trial_started_at         timestamptz,
  trial_ends_at            timestamptz,
  current_period_start     timestamptz,
  current_period_end       timestamptz,
  cancel_at_period_end     boolean not null default false,
  canceled_at              timestamptz,
  ended_at                 timestamptz,
  grace_ends_at            timestamptz,
  paused_at                timestamptz,
  -- Scheduled downgrade, applied at the next renewal.
  pending_plan_price_id    uuid references public.plan_prices (id) on delete set null,
  created_by               uuid references public.profiles (id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint subscriptions_trial_dates check (status <> 'trialing' or trial_ends_at is not null),
  constraint subscriptions_paid_has_price check (status in ('trialing', 'expired', 'canceled') or plan_price_id is not null)
);
-- At most one live subscription per organization.
create unique index subscriptions_one_live_per_org_uidx
  on public.subscriptions (organization_id)
  where status in ('trialing', 'active', 'past_due', 'paused');
create unique index subscriptions_provider_sub_uidx
  on public.subscriptions (provider, provider_subscription_id) where provider_subscription_id is not null;
create unique index subscriptions_provider_checkout_uidx
  on public.subscriptions (provider, provider_checkout_id) where provider_checkout_id is not null;
create index subscriptions_org_created_idx on public.subscriptions (organization_id, created_at desc);
create index subscriptions_status_idx on public.subscriptions (status);

create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row execute function app.set_updated_at();

create table public.subscription_items (
  id                uuid primary key default gen_random_uuid(),
  subscription_id   uuid not null references public.subscriptions (id) on delete cascade,
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  plan_price_id     uuid not null references public.plan_prices (id) on delete restrict,
  quantity          integer not null default 1 check (quantity between 1 and 10000),
  unit_amount_minor bigint not null check (unit_amount_minor >= 0),
  currency          text not null check (currency ~ '^[A-Z]{3}$'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint subscription_items_sub_price_key unique (subscription_id, plan_price_id)
);
create index subscription_items_org_idx on public.subscription_items (organization_id);

create trigger subscription_items_set_updated_at
  before update on public.subscription_items
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Invoices, payments, refunds
-- -----------------------------------------------------------------------------
create sequence public.invoice_number_seq as bigint start 1;
create sequence public.test_invoice_number_seq as bigint start 1;

create table public.invoices (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  subscription_id     uuid references public.subscriptions (id) on delete set null,
  -- 'VL-2026-000001' for live invoices; 'TEST-2026-000001' for mock/sandbox.
  number              text not null unique,
  status              text not null check (status in ('open', 'paid', 'void', 'uncollectible')),
  currency            text not null check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor      bigint not null check (subtotal_minor >= 0),
  tax_minor           bigint not null default 0 check (tax_minor >= 0),
  total_minor         bigint not null check (total_minor >= 0),
  amount_paid_minor   bigint not null default 0 check (amount_paid_minor >= 0),
  tax_rate_bps        integer not null default 0,
  description         text,
  line_items          jsonb not null default '[]'::jsonb,
  -- Customer details at time of issue (organization name, country, …).
  billing_snapshot    jsonb not null default '{}'::jsonb,
  period_start        timestamptz,
  period_end          timestamptz,
  issued_at           timestamptz not null default now(),
  due_at              timestamptz,
  paid_at             timestamptz,
  provider            text check (provider in ('mock', 'razorpay', 'stripe', 'manual')),
  environment         text check (environment in ('mock', 'sandbox', 'live')),
  provider_invoice_id text check (char_length(provider_invoice_id) <= 255),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint invoices_total_check check (total_minor = subtotal_minor + tax_minor)
);
create index invoices_org_issued_idx on public.invoices (organization_id, issued_at desc);
create unique index invoices_provider_invoice_uidx
  on public.invoices (provider, provider_invoice_id) where provider_invoice_id is not null;

create trigger invoices_set_updated_at
  before update on public.invoices
  for each row execute function app.set_updated_at();

create or replace function app.next_invoice_number(p_environment text)
returns text
language sql volatile security definer
set search_path = ''
as $$
  select case when p_environment = 'live'
    then 'VL-'   || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.invoice_number_seq')::text, 6, '0')
    else 'TEST-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.test_invoice_number_seq')::text, 6, '0')
  end;
$$;

create table public.subscription_payments (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations (id) on delete cascade,
  subscription_id       uuid references public.subscriptions (id) on delete set null,
  invoice_id            uuid references public.invoices (id) on delete set null,
  provider              text not null check (provider in ('mock', 'razorpay', 'stripe', 'manual')),
  environment           text not null check (environment in ('mock', 'sandbox', 'live')),
  provider_payment_id   text not null check (char_length(provider_payment_id) <= 255),
  amount_minor          bigint not null check (amount_minor >= 0),
  amount_refunded_minor bigint not null default 0 check (amount_refunded_minor >= 0),
  currency              text not null check (currency ~ '^[A-Z]{3}$'),
  status                text not null check (status in
                          ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded')),
  -- Payment method summary from the provider (e.g. 'card', 'upi'). Never card numbers.
  method                text check (char_length(method) <= 50),
  failure_code          text check (char_length(failure_code) <= 100),
  failure_message       text check (char_length(failure_message) <= 500),
  paid_at               timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint subscription_payments_provider_payment_key unique (provider, provider_payment_id),
  constraint subscription_payments_refund_check check (amount_refunded_minor <= amount_minor)
);
create index subscription_payments_org_created_idx on public.subscription_payments (organization_id, created_at desc);

create trigger subscription_payments_set_updated_at
  before update on public.subscription_payments
  for each row execute function app.set_updated_at();

create table public.refunds (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  payment_id         uuid not null references public.subscription_payments (id) on delete restrict,
  provider           text not null check (provider in ('mock', 'razorpay', 'stripe', 'manual')),
  provider_refund_id text check (char_length(provider_refund_id) <= 255),
  amount_minor       bigint not null check (amount_minor > 0),
  currency           text not null check (currency ~ '^[A-Z]{3}$'),
  status             text not null check (status in ('pending', 'processed', 'failed')),
  reason             text check (char_length(reason) <= 500),
  requested_by       uuid references public.profiles (id) on delete set null,
  processed_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index refunds_provider_refund_uidx
  on public.refunds (provider, provider_refund_id) where provider_refund_id is not null;
create index refunds_payment_idx on public.refunds (payment_id);
create index refunds_org_idx on public.refunds (organization_id, created_at desc);

create trigger refunds_set_updated_at
  before update on public.refunds
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Provider webhook events (idempotency + forensic record)
-- -----------------------------------------------------------------------------
create table public.payment_events (
  id                 uuid primary key default gen_random_uuid(),
  provider           text not null check (provider in ('mock', 'razorpay', 'stripe')),
  environment        text not null check (environment in ('mock', 'sandbox', 'live')),
  -- Provider's unique event id; (provider, event_id) makes processing idempotent.
  event_id           text not null check (char_length(event_id) between 1 and 255),
  event_type         text not null check (char_length(event_type) <= 100),
  organization_id    uuid references public.organizations (id) on delete set null,
  signature_verified boolean not null,
  payload            jsonb not null,
  status             text not null default 'received'
                       check (status in ('received', 'processed', 'ignored', 'failed')),
  error              text check (char_length(error) <= 1000),
  received_at        timestamptz not null default now(),
  processed_at       timestamptz,
  constraint payment_events_provider_event_key unique (provider, event_id)
);
create index payment_events_received_idx on public.payment_events (received_at desc);

-- -----------------------------------------------------------------------------
-- Subscription lifecycle history (also mirrored into audit_logs)
-- -----------------------------------------------------------------------------
create table public.subscription_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  subscription_id uuid references public.subscriptions (id) on delete set null,
  event_type      text not null check (event_type ~ '^[a-z_]{2,50}$'),
  from_status     text,
  to_status       text,
  source          text not null check (source in ('user', 'provider', 'system', 'superadmin')),
  actor_user_id   uuid,
  metadata        jsonb not null default '{}'::jsonb,
  -- clock_timestamp(): several events written in one transaction keep their order.
  created_at      timestamptz not null default clock_timestamp()
);
create index subscription_events_org_created_idx on public.subscription_events (organization_id, created_at desc);

create or replace function app.audit_subscription_events()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.write_audit_log(new.organization_id, 'subscription.' || new.event_type, 'subscription',
    new.subscription_id,
    jsonb_build_object('from', new.from_status, 'to', new.to_status, 'source', new.source) || new.metadata);
  return null;
end;
$$;

create trigger subscription_events_audit
  after insert on public.subscription_events
  for each row execute function app.audit_subscription_events();

-- Plan catalog changes are platform-level audit events (organization_id NULL).
create or replace function app.audit_plan_catalog()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  perform app.write_audit_log(null,
    case tg_table_name when 'plans' then 'plan.' when 'plan_prices' then 'plan_price.' else 'plan_entitlement.' end
      || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end,
    tg_table_name,
    case when tg_table_name = 'plan_entitlements' then (v_row ->> 'plan_id')::uuid else (v_row ->> 'id')::uuid end,
    v_row);
  return null;
end;
$$;

create trigger plans_audit after insert or update on public.plans
  for each row execute function app.audit_plan_catalog();
create trigger plan_prices_audit after insert or update on public.plan_prices
  for each row execute function app.audit_plan_catalog();
create trigger plan_entitlements_audit after insert or update or delete on public.plan_entitlements
  for each row execute function app.audit_plan_catalog();

-- -----------------------------------------------------------------------------
-- Access + entitlement evaluation (single source of truth, used by API and RLS)
-- -----------------------------------------------------------------------------

-- The subscription that currently governs access: the live one if any, else the
-- most recent ended one (for "expired" messaging). Checkout drafts are ignored.
create or replace function app.governing_subscription(p_org uuid)
returns public.subscriptions
language sql stable security definer
set search_path = ''
as $$
  select s.*
  from public.subscriptions s
  where s.organization_id = p_org and s.status <> 'incomplete'
  order by (s.status in ('trialing', 'active', 'past_due', 'paused')) desc, s.created_at desc
  limit 1;
$$;

-- Access state, computed from timestamps so it is correct even if a background
-- sweep has not yet materialized the status change:
--   none | trialing | active | renewal_pending | grace | paused | expired
-- 'renewal_pending' tolerates up to 2 days of provider webhook latency at renewal.
create or replace function app.subscription_access_state(s public.subscriptions)
returns text
language sql stable
set search_path = ''
as $$
  select case
    when s.id is null then 'none'
    when s.status = 'trialing' and s.trial_ends_at > now() then 'trialing'
    when s.status = 'active' and s.current_period_end > now() then 'active'
    when s.status = 'active' and not s.cancel_at_period_end
         and s.current_period_end + interval '2 days' > now() then 'renewal_pending'
    when s.status = 'past_due' and s.grace_ends_at > now() then 'grace'
    when s.status = 'paused' then 'paused'
    else 'expired'
  end;
$$;

create or replace function app.access_state_grants_features(p_state text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select p_state in ('trialing', 'active', 'renewal_pending', 'grace');
$$;

-- Entitlements for an organization. Features are off and limits are 0 when the
-- subscription does not grant access. NULL limit = unlimited.
create or replace function app.organization_entitlements(p_org uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub    public.subscriptions;
  v_state  text;
  v_full   boolean;
  v_features jsonb;
  v_limits jsonb;
begin
  v_sub := app.governing_subscription(p_org);
  v_state := app.subscription_access_state(v_sub);
  v_full := app.access_state_grants_features(v_state);

  select coalesce(jsonb_object_agg(f.key, coalesce(e.enabled, false) and v_full), '{}'::jsonb)
    into v_features
    from public.plan_features f
    left join public.plan_entitlements e on e.feature_key = f.key and e.plan_id = v_sub.plan_id
   where f.kind = 'boolean';

  select coalesce(jsonb_object_agg(f.key,
           case when not v_full or e.plan_id is null or not e.enabled then to_jsonb(0)
                else coalesce(to_jsonb(e.limit_value), 'null'::jsonb) end), '{}'::jsonb)
    into v_limits
    from public.plan_features f
    left join public.plan_entitlements e on e.feature_key = f.key and e.plan_id = v_sub.plan_id
   where f.kind = 'limit';

  return jsonb_build_object(
    'state', v_state,
    'hasAccess', v_full,
    'subscriptionId', v_sub.id,
    'features', v_features,
    'limits', v_limits
  );
end;
$$;

-- RPC: any active member may read their organization's access state and
-- entitlements (needed to render the UI). Billing details stay behind billing.read.
create or replace function public.get_billing_state(p_org uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub   public.subscriptions;
  v_ent   jsonb;
  v_plan  public.plans;
  v_seats integer;
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  if not (app.is_org_member(p_org) or app.is_superadmin()) then
    raise exception 'ORGANIZATION_NOT_FOUND' using errcode = 'VX404';
  end if;

  v_sub := app.governing_subscription(p_org);
  v_ent := app.organization_entitlements(p_org);
  select * into v_plan from public.plans where id = v_sub.plan_id;
  select app.seats_in_use(p_org) into v_seats;

  return v_ent || jsonb_build_object(
    'plan', case when v_plan.id is null then null else
      jsonb_build_object('key', v_plan.key, 'name', v_plan.name) end,
    'subscription', case when v_sub.id is null then null else jsonb_build_object(
      'status', v_sub.status,
      'trialEndsAt', v_sub.trial_ends_at,
      'currentPeriodEnd', v_sub.current_period_end,
      'cancelAtPeriodEnd', v_sub.cancel_at_period_end,
      'graceEndsAt', v_sub.grace_ends_at) end,
    'usage', jsonb_build_object('team_members', v_seats),
    'trialEligible', app.trial_eligible(p_org, auth.uid())
  );
end;
$$;

-- Seats = active members + pending (unexpired) invitations.
create or replace function app.seats_in_use(p_org uuid)
returns integer
language sql stable security definer
set search_path = ''
as $$
  select (select count(*) from public.organization_members m where m.organization_id = p_org and m.status = 'active')::integer
       + (select count(*) from public.invitations i
           where i.organization_id = p_org and i.status = 'pending' and i.expires_at > now())::integer;
$$;

-- Trials: one per organization, ever, and one per user across all organizations.
create or replace function app.trial_eligible(p_org uuid, p_user uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not exists (select 1 from public.subscriptions s
                      where s.organization_id = p_org and s.status <> 'incomplete')
     and not exists (select 1 from public.subscriptions s
                      where s.trial_started_at is not null and s.created_by = p_user);
$$;

-- -----------------------------------------------------------------------------
-- RPC: start_trial — the only self-serve way to create a subscription without
-- a verified payment. Requires billing.manage and an eligible organization.
-- -----------------------------------------------------------------------------
create or replace function public.start_trial(p_org uuid, p_plan_key text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_plan public.plans;
  v_sub  uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'VX401';
  end if;
  if not app.has_org_permission(p_org, 'billing.manage') then
    raise exception 'ORGANIZATION_NOT_FOUND' using errcode = 'VX404';
  end if;
  if not app.is_org_active(p_org) then
    raise exception 'ORGANIZATION_SUSPENDED' using errcode = 'VX403';
  end if;

  select * into v_plan from public.plans
   where key = p_plan_key and status = 'active' and is_public and not is_custom;
  if v_plan.id is null then
    raise exception 'PLAN_NOT_FOUND' using errcode = 'VX404';
  end if;
  if v_plan.trial_days = 0 then
    raise exception 'TRIAL_NOT_AVAILABLE' using errcode = 'VX422';
  end if;

  -- Serialize concurrent attempts for the same organization.
  perform 1 from public.organizations where id = p_org for update;
  if not app.trial_eligible(p_org, v_uid) then
    raise exception 'TRIAL_ALREADY_USED' using errcode = 'VX409';
  end if;

  insert into public.subscriptions (organization_id, plan_id, status, trial_started_at, trial_ends_at, created_by)
  values (p_org, v_plan.id, 'trialing', now(), now() + make_interval(days => v_plan.trial_days), v_uid)
  returning id into v_sub;

  insert into public.subscription_events (organization_id, subscription_id, event_type, from_status, to_status, source, actor_user_id, metadata)
  values (p_org, v_sub, 'trial_started', null, 'trialing', 'user', v_uid,
          jsonb_build_object('plan', v_plan.key, 'trial_days', v_plan.trial_days));

  return v_sub;
end;
$$;

-- -----------------------------------------------------------------------------
-- Enforcement in the database (defence in depth; the API checks first):
-- inviting members needs an active subscription and a free seat.
-- -----------------------------------------------------------------------------
create or replace function app.enforce_invitation_entitlements()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ent   jsonb;
  v_limit jsonb;
begin
  -- Only enforce for customer requests; trusted service code may bypass.
  if auth.uid() is null then
    return new;
  end if;
  v_ent := app.organization_entitlements(new.organization_id);
  if not (v_ent ->> 'hasAccess')::boolean then
    raise exception 'SUBSCRIPTION_REQUIRED' using errcode = 'VX402';
  end if;
  v_limit := v_ent -> 'limits' -> 'team_members';
  if v_limit is not null and jsonb_typeof(v_limit) = 'number'
     and app.seats_in_use(new.organization_id) >= (v_limit #>> '{}')::integer then
    raise exception 'PLAN_LIMIT_REACHED' using errcode = 'VX402';
  end if;
  return new;
end;
$$;

-- Runs after the Phase 1 guard trigger ("invitations_guard_insert" sorts before it).
create trigger invitations_zz_enforce_entitlements
  before insert on public.invitations
  for each row execute function app.enforce_invitation_entitlements();

-- -----------------------------------------------------------------------------
-- Sweep: materialize time-based status changes (called by the worker).
-- Access is already computed from timestamps; this keeps statuses, history and
-- reports accurate. Idempotent.
-- -----------------------------------------------------------------------------
create or replace function app.billing_sweep()
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  r       record;
  v_count integer := 0;
begin
  for r in
    select s.id, s.organization_id, s.status,
           case
             when s.status = 'trialing' and s.trial_ends_at <= now() then 'trial_ended'
             when s.status = 'past_due' and s.grace_ends_at <= now() then 'grace_expired'
             when s.status = 'active' and s.cancel_at_period_end and s.current_period_end <= now() then 'canceled'
             when s.status = 'active' and s.current_period_end + interval '2 days' <= now() then 'renewal_missed'
           end as reason
      from public.subscriptions s
     where (s.status = 'trialing' and s.trial_ends_at <= now())
        or (s.status = 'past_due' and s.grace_ends_at <= now())
        or (s.status = 'active' and s.cancel_at_period_end and s.current_period_end <= now())
        or (s.status = 'active' and s.current_period_end + interval '2 days' <= now())
     for update skip locked
  loop
    update public.subscriptions
       set status = case when r.reason = 'canceled' then 'canceled' else 'expired' end,
           ended_at = now()
     where id = r.id;
    insert into public.subscription_events (organization_id, subscription_id, event_type, from_status, to_status, source)
    values (r.organization_id, r.id, case when r.reason = 'canceled' then 'ended' else 'expired' end,
            r.status, case when r.reason = 'canceled' then 'canceled' else 'expired' end, 'system');
    v_count := v_count + 1;
  end loop;

  -- Abandoned checkouts.
  update public.subscriptions set status = 'expired', ended_at = now()
   where status = 'incomplete' and created_at < now() - interval '24 hours';

  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges + RLS
-- -----------------------------------------------------------------------------
revoke all on table
  public.plans, public.plan_prices, public.plan_price_provider_refs, public.plan_features,
  public.plan_entitlements, public.subscriptions, public.subscription_items, public.invoices,
  public.subscription_payments, public.refunds, public.payment_events, public.subscription_events
from anon, authenticated;

grant all on table
  public.plans, public.plan_prices, public.plan_price_provider_refs, public.plan_features,
  public.plan_entitlements, public.subscriptions, public.subscription_items, public.invoices,
  public.subscription_payments, public.refunds, public.payment_events, public.subscription_events
to service_role;
revoke all on sequence public.invoice_number_seq, public.test_invoice_number_seq from anon, authenticated;
grant usage on sequence public.invoice_number_seq, public.test_invoice_number_seq to service_role;

-- Catalog: readable by signed-in users; writable by Superadmins only (RLS below).
grant select on table public.plans, public.plan_prices, public.plan_features, public.plan_entitlements to authenticated;
grant insert (key, name, description, status, is_public, is_custom, trial_days, sort_order),
      update (name, description, status, is_public, is_custom, trial_days, sort_order)
  on table public.plans to authenticated;
grant insert (plan_id, billing_interval, currency, amount_minor, tax_rate_bps, status),
      update (status, tax_rate_bps)
  on table public.plan_prices to authenticated;
grant insert, update, delete on table public.plan_entitlements to authenticated;

-- Tenant billing records: read-only for customers.
grant select on table
  public.subscriptions, public.subscription_items, public.invoices,
  public.subscription_payments, public.refunds, public.subscription_events
to authenticated;
-- payment_events: Superadmin read only.
grant select on table public.payment_events to authenticated;

alter table public.plans                    enable row level security;
alter table public.plan_prices              enable row level security;
alter table public.plan_price_provider_refs enable row level security;
alter table public.plan_features            enable row level security;
alter table public.plan_entitlements        enable row level security;
alter table public.subscriptions            enable row level security;
alter table public.subscription_items       enable row level security;
alter table public.invoices                 enable row level security;
alter table public.subscription_payments    enable row level security;
alter table public.refunds                  enable row level security;
alter table public.payment_events           enable row level security;
alter table public.subscription_events      enable row level security;

create policy plans_select on public.plans for select to authenticated
  using ((status = 'active' and is_public) or app.is_superadmin()
         or exists (select 1 from public.subscriptions s
                     where s.plan_id = plans.id and app.is_org_member(s.organization_id)));
create policy plans_insert on public.plans for insert to authenticated with check (app.is_superadmin());
create policy plans_update on public.plans for update to authenticated
  using (app.is_superadmin()) with check (app.is_superadmin());

create policy plan_prices_select on public.plan_prices for select to authenticated
  using (status = 'active' or app.is_superadmin()
         or exists (select 1 from public.subscriptions s
                     where (s.plan_price_id = plan_prices.id or s.pending_plan_price_id = plan_prices.id)
                       and app.is_org_member(s.organization_id)));
create policy plan_prices_insert on public.plan_prices for insert to authenticated with check (app.is_superadmin());
create policy plan_prices_update on public.plan_prices for update to authenticated
  using (app.is_superadmin()) with check (app.is_superadmin());

create policy plan_features_select on public.plan_features for select to authenticated using (true);

create policy plan_entitlements_select on public.plan_entitlements for select to authenticated using (true);
create policy plan_entitlements_insert on public.plan_entitlements for insert to authenticated with check (app.is_superadmin());
create policy plan_entitlements_update on public.plan_entitlements for update to authenticated
  using (app.is_superadmin()) with check (app.is_superadmin());
create policy plan_entitlements_delete on public.plan_entitlements for delete to authenticated
  using (app.is_superadmin());

-- plan_price_provider_refs: no policies → service_role only.

create policy subscriptions_select on public.subscriptions for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy subscription_items_select on public.subscription_items for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy invoices_select on public.invoices for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy subscription_payments_select on public.subscription_payments for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy refunds_select on public.refunds for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy subscription_events_select on public.subscription_events for select to authenticated
  using (app.has_org_permission(organization_id, 'billing.read') or app.is_superadmin());
create policy payment_events_select on public.payment_events for select to authenticated
  using (app.is_superadmin());

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke all on function public.get_billing_state(uuid), public.start_trial(uuid, text) from public, anon;
grant execute on function public.get_billing_state(uuid), public.start_trial(uuid, text) to authenticated, service_role;

revoke execute on all functions in schema app from public;
grant execute on function
  app.governing_subscription(uuid),
  app.subscription_access_state(public.subscriptions),
  app.access_state_grants_features(text),
  app.organization_entitlements(uuid),
  app.seats_in_use(uuid),
  app.trial_eligible(uuid, uuid),
  app.next_invoice_number(text),
  app.billing_sweep()
to service_role;

-- -----------------------------------------------------------------------------
-- Seed: features and the proposed initial plans (all editable by Superadmin).
-- Prices are tax-inclusive. INR prices include 18% GST.
-- -----------------------------------------------------------------------------
insert into public.plan_features (key, name, kind, sort_order, description) values
  ('crm_basic',            'CRM — leads, contacts, pipeline',   'boolean',  10, null),
  ('crm_advanced',         'CRM — advanced',                    'boolean',  20, 'Lead scoring, bulk actions and advanced filters'),
  ('ai_agent_basic',       'AI voice agent',                    'boolean',  30, null),
  ('ai_agent_multiple',    'Multiple AI agents',                'boolean',  40, null),
  ('campaign_management',  'Calling campaigns',                 'boolean',  50, null),
  ('workflow_basic',       'Workflows',                         'boolean',  60, null),
  ('workflow_advanced',    'Advanced workflows',                'boolean',  70, null),
  ('whatsapp_integration', 'WhatsApp integration',              'boolean',  80, null),
  ('meta_integration',     'Meta lead ads integration',         'boolean',  90, null),
  ('google_integration',   'Google integration',                'boolean', 100, null),
  ('website_integration',  'Website integration',               'boolean', 110, null),
  ('website_chatbot',      'Website chatbot',                   'boolean', 120, null),
  ('website_form_builder', 'Website form builder',              'boolean', 130, null),
  ('website_analytics',    'Website analytics',                 'boolean', 140, null),
  ('custom_fields',        'Custom fields',                     'boolean', 150, null),
  ('custom_pipelines',     'Custom pipelines',                  'boolean', 160, null),
  ('advanced_analytics',   'Advanced analytics',                'boolean', 170, null),
  ('custom_dashboards',    'Custom dashboards',                 'boolean', 180, null),
  ('api_access',           'API access',                        'boolean', 190, null),
  ('white_label',          'White label',                       'boolean', 200, null),
  ('priority_support',     'Priority support',                  'boolean', 210, null),
  ('websites',             'Connected websites',                'limit',   300, null),
  ('team_members',         'Team members (incl. pending invitations)', 'limit', 310, null),
  ('ai_agents',            'AI agents',                         'limit',   320, null);

insert into public.plans (key, name, description, is_custom, trial_days, sort_order) values
  ('starter',    'Starter',    'For small teams getting started with AI calling and a CRM.',      false, 14, 10),
  ('growth',     'Growth',     'For growing sales teams running multiple agents and campaigns.', false, 14, 20),
  ('business',   'Business',   'Advanced automation, analytics and API access.',                  false, 14, 30),
  ('enterprise', 'Enterprise', 'Custom pricing, limits and white label. Contact sales.',          true,   0, 40);

-- INR (Razorpay): monthly per the proposed price list; annual = 10 × monthly.
-- USD (Stripe): PLACEHOLDER prices — confirm before going live.
insert into public.plan_prices (plan_id, billing_interval, currency, amount_minor, tax_rate_bps)
select p.id, v.billing_interval, v.currency, v.amount_minor, v.tax_rate_bps
from (values
  ('starter',  'month', 'INR',   249900, 1800), ('starter',  'year', 'INR',  2499000, 1800),
  ('growth',   'month', 'INR',   699900, 1800), ('growth',   'year', 'INR',  6999000, 1800),
  ('business', 'month', 'INR',  1499900, 1800), ('business', 'year', 'INR', 14999000, 1800),
  ('starter',  'month', 'USD',     2900,    0), ('starter',  'year', 'USD',    29000,    0),
  ('growth',   'month', 'USD',     7900,    0), ('growth',   'year', 'USD',    79000,    0),
  ('business', 'month', 'USD',    17900,    0), ('business', 'year', 'USD',   179000,    0)
) as v(plan_key, billing_interval, currency, amount_minor, tax_rate_bps)
join public.plans p on p.key = v.plan_key;

-- Suggested entitlements (configurable; not hardcoded in application code).
insert into public.plan_entitlements (plan_id, feature_key, enabled, limit_value)
select p.id, f.key, true,
  case f.key
    when 'websites'     then case p.key when 'starter' then 1 when 'growth' then 5 when 'business' then 20 end
    when 'team_members' then case p.key when 'starter' then 3 when 'growth' then 10 when 'business' then 25 end
    when 'ai_agents'    then case p.key when 'starter' then 1 when 'growth' then 5 when 'business' then 20 end
  end
from public.plans p
join public.plan_features f on
     f.kind = 'limit'
  or f.key in ('crm_basic', 'ai_agent_basic', 'campaign_management', 'workflow_basic',
               'whatsapp_integration', 'website_integration', 'website_form_builder')
  or (p.key in ('growth', 'business', 'enterprise') and f.key in
        ('crm_advanced', 'ai_agent_multiple', 'meta_integration', 'google_integration',
         'website_chatbot', 'website_analytics', 'custom_fields'))
  or (p.key in ('business', 'enterprise') and f.key in
        ('workflow_advanced', 'custom_pipelines', 'advanced_analytics', 'custom_dashboards',
         'api_access', 'priority_support'))
  or (p.key = 'enterprise' and f.key = 'white_label');
