-- =============================================================================
-- VoxLead - RLS performance for the largest CRM tables (Phase 10b load test)
--
-- leads_select / contacts_select called app.has_org_permission() (a membership +
-- role lookup) once PER ROW, so counts, list totals and reports slowed down
-- linearly with organization size (load test: 5,000 leads: count 25x slower
-- than without RLS). The policies below have the SAME meaning, but look up the
-- caller's organizations once per query: app.org_ids_with_permission() does not
-- depend on the row, and wrapping it in (select ...) makes Postgres evaluate it
-- once (an InitPlan) and then compare organization_id against the array.
-- =============================================================================

-- Organizations where the caller is an active member whose role has the permission
-- (same rules as app.has_org_permission: active membership, organization not deleted).
create or replace function app.org_ids_with_permission(p_permission text)
returns uuid[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.organization_id), '{}'::uuid[])
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    join public.role_permissions rp on rp.role_id = m.role_id
    join public.permissions p on p.id = rp.permission_id
   where m.user_id = auth.uid()
     and m.status = 'active'
     and o.status <> 'deleted'
     and p.key = p_permission;
$$;

grant execute on function app.org_ids_with_permission(text) to authenticated, service_role;

-- Same as: deleted_at is null and app.can_view_lead(organization_id, assigned_to)
drop policy leads_select on public.leads;
create policy leads_select on public.leads for select to authenticated
  using (deleted_at is null and (
         organization_id = any ((select app.org_ids_with_permission('leads.view_all'))::uuid[])
      or (assigned_to = (select auth.uid()) and organization_id = any ((select app.org_ids_with_permission('leads.read'))::uuid[]))
      or (select app.is_superadmin())));

-- Same as the original contacts_select (20261127000500_crm.sql).
drop policy contacts_select on public.contacts;
create policy contacts_select on public.contacts for select to authenticated
  using (deleted_at is null and (
         organization_id = any ((select app.org_ids_with_permission('leads.view_all'))::uuid[])
      or (organization_id = any ((select app.org_ids_with_permission('leads.read'))::uuid[]) and (
            created_by = (select auth.uid())
         or exists (select 1 from public.leads l where l.contact_id = contacts.id and l.assigned_to = (select auth.uid()) and l.deleted_at is null)))
      or (select app.is_superadmin())));

revoke execute on all functions in schema app from public;
