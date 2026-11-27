import { useMutation } from '@tanstack/react-query';
import { LEAD_SORTS, type LeadSort } from '@voxlead/shared-types';
import { Download, Plus, Search, Settings2, Upload, Users } from 'lucide-react';
import * as React from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Card, CardContent, Input, NativeSelect } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { crmBase, toQuery, useCrmConfig, useInvalidateCrm, useLeads, useMembers } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, apiDownload, errorMessage } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/utils';
import { NewLeadDialog, ScoreBadge, StageBadge } from './components';
import { ImportDialog } from './ImportDialog';

const SORT_LABELS: Record<LeadSort, string> = {
  created_desc: 'Newest',
  created_asc: 'Oldest',
  updated_desc: 'Recently updated',
  score_desc: 'Highest score',
  follow_up_asc: 'Next follow-up',
  name_asc: 'Name A–Z',
};

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function LeadsPage() {
  const { membership, orgId } = useCurrentMembership();
  const [params, setParams] = useSearchParams();
  const config = useCrmConfig(orgId);
  const members = useMembers(orgId);
  const invalidate = useInvalidateCrm(orgId);
  const [search, setSearch] = React.useState(params.get('q') ?? '');
  const q = useDebounced(search);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [creating, setCreating] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  const filters = {
    q: q || undefined,
    stageIds: params.get('stage') ?? undefined,
    assignedTo: params.get('assignee') ?? undefined,
    tagId: params.get('tag') ?? undefined,
    followUpDue: params.get('followUp') ?? undefined,
    sort: params.get('sort') ?? 'created_desc',
    page: Number(params.get('page') ?? 1),
    pageSize: 25,
  };
  const leads = useLeads(orgId, filters);
  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: true });
    setSelected(new Set());
  };
  React.useEffect(() => {
    if ((params.get('q') ?? '') !== q) setFilter('q', q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const canWrite = can(membership, 'leads.write');
  const canAssign = can(membership, 'leads.assign');
  const canDelete = can(membership, 'leads.delete');
  const canImportExport = can(membership, 'leads.import_export');
  const canConfigure = can(membership, 'crm.configure');

  const bulk = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<{ affected: number }>(`${crmBase(orgId)}/leads/bulk`, { ...body, leadIds: [...selected] }),
    onSuccess: (r) => {
      toast.success(`${r.affected} lead${r.affected === 1 ? '' : 's'} updated.`);
      setSelected(new Set());
      setConfirmDelete(false);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const exportCsv = useMutation({
    mutationFn: () => apiDownload(`${crmBase(orgId)}/leads/export?${toQuery({ ...filters, page: undefined, pageSize: undefined })}`, 'leads.csv'),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const data = leads.data;
  const pageIds = data?.items.map((l) => l.id) ?? [];
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const stages = config.data?.stages.filter((s) => !s.archived) ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Leads"
        description={data ? `${data.total.toLocaleString()} lead${data.total === 1 ? '' : 's'}` : 'Capture, qualify and follow up.'}
        actions={
          <>
            {canConfigure && (
              <Button variant="ghost" size="icon" asChild aria-label="CRM settings">
                <Link to="settings">
                  <Settings2 />
                </Link>
              </Button>
            )}
            {canImportExport && (
              <>
                <Button variant="outline" onClick={() => exportCsv.mutate()} loading={exportCsv.isPending}>
                  <Download aria-hidden /> Export
                </Button>
                {canWrite && (
                  <Button variant="outline" onClick={() => setImporting(true)} disabled={!config.data}>
                    <Upload aria-hidden /> Import
                  </Button>
                )}
              </>
            )}
            {canWrite && (
              <Button onClick={() => setCreating(true)} disabled={!config.data}>
                <Plus aria-hidden /> New lead
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-2 lg:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, phone, company…" className="pl-8" aria-label="Search leads" />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <NativeSelect aria-label="Stage" value={params.get('stage') ?? ''} onChange={(e) => setFilter('stage', e.target.value)}>
            <option value="">All stages</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Assignee" value={params.get('assignee') ?? ''} onChange={(e) => setFilter('assignee', e.target.value)}>
            <option value="">Everyone</option>
            <option value="me">Assigned to me</option>
            <option value="unassigned">Unassigned</option>
            {members.data?.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.fullName ?? m.email}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Tag" value={params.get('tag') ?? ''} onChange={(e) => setFilter('tag', e.target.value)}>
            <option value="">All tags</option>
            {config.data?.tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Follow-up" value={params.get('followUp') ?? ''} onChange={(e) => setFilter('followUp', e.target.value)}>
            <option value="">Any follow-up</option>
            <option value="overdue">Overdue</option>
            <option value="today">Due today</option>
            <option value="upcoming">Upcoming</option>
          </NativeSelect>
          <NativeSelect aria-label="Sort" value={filters.sort} onChange={(e) => setFilter('sort', e.target.value)}>
            {LEAD_SORTS.map((s) => (
              <option key={s} value={s}>
                {SORT_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      {selected.size > 0 && canWrite && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 p-2 text-sm" role="region" aria-label="Bulk actions">
          <span className="px-2 font-medium">{selected.size} selected</span>
          <NativeSelect aria-label="Move to stage" className="w-auto" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'set_stage', stageId: e.target.value })}>
            <option value="">Move to stage…</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label="Add tag" className="w-auto" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'add_tag', tagId: e.target.value })}>
            <option value="">Add tag…</option>
            {config.data?.tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
          {canAssign && (
            <NativeSelect
              aria-label="Assign to"
              className="w-auto"
              value=""
              onChange={(e) => e.target.value && bulk.mutate({ action: 'assign', assignedTo: e.target.value === 'none' ? null : e.target.value })}
            >
              <option value="">Assign to…</option>
              <option value="none">Unassigned</option>
              {members.data?.filter((m) => m.status === 'active').map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullName ?? m.email}
                </option>
              ))}
            </NativeSelect>
          )}
          {canDelete && (
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {leads.error ? (
            <div className="p-6">
              <ErrorState error={leads.error} onRetry={() => leads.refetch()} />
            </div>
          ) : !data ? (
            <TableSkeleton rows={8} />
          ) : data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={Users}
                title={filters.q || params.toString() ? 'No leads match these filters' : 'No leads yet'}
                description={canWrite ? 'Add a lead, or import a CSV.' : 'Leads assigned to you will appear here.'}
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  {canWrite && (
                    <TableHead className="w-8">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(pageIds))}
                      />
                    </TableHead>
                  )}
                  <TableHead>Lead</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead className="hidden md:table-cell">Assignee</TableHead>
                  <TableHead className="hidden lg:table-cell">Follow-up</TableHead>
                  <TableHead className="hidden lg:table-cell">Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((l) => (
                  <TableRow key={l.id} data-state={selected.has(l.id) ? 'selected' : undefined}>
                    {canWrite && (
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={`Select ${l.contact.name}`}
                          checked={selected.has(l.id)}
                          onChange={() =>
                            setSelected((s) => {
                              const n = new Set(s);
                              if (n.has(l.id)) n.delete(l.id);
                              else n.add(l.id);
                              return n;
                            })
                          }
                        />
                      </TableCell>
                    )}
                    <TableCell className="max-w-xs">
                      <Link to={l.id} className="font-medium hover:underline">
                        {l.contact.name}
                      </Link>
                      <p className="truncate text-xs text-muted-foreground">
                        {[l.title, l.contact.company, l.contact.phone ?? l.contact.email].filter(Boolean).join(' · ')}
                      </p>
                      {l.tags.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {l.tags.map((t) => (
                            <span key={t.id} className="rounded px-1.5 text-[10px] font-medium text-white" style={{ backgroundColor: t.color }}>
                              {t.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <StageBadge stage={l.stage} />
                    </TableCell>
                    <TableCell className="text-right">
                      <ScoreBadge score={l.score} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{l.assignee ? (l.assignee.name ?? l.assignee.email) : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className={`hidden lg:table-cell ${l.nextFollowUpAt && new Date(l.nextFollowUpAt) < new Date() ? 'font-medium text-destructive' : ''}`}>
                      {l.nextFollowUpAt ? formatDateTime(l.nextFollowUpAt) : '—'}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">{formatDate(l.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {data && totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground">
            Page {data.page} of {totalPages}
          </span>
          <Button size="sm" variant="outline" disabled={data.page <= 1} onClick={() => setFilter('page', String(data.page - 1))}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={data.page >= totalPages} onClick={() => setFilter('page', String(data.page + 1))}>
            Next
          </Button>
        </div>
      )}

      {config.data && <NewLeadDialog orgId={orgId} config={config.data} open={creating} onOpenChange={setCreating} />}
      {config.data && <ImportDialog orgId={orgId} config={config.data} open={importing} onOpenChange={setImporting} />}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${selected.size} lead${selected.size === 1 ? '' : 's'}?`}
        description="Deleted leads disappear from lists and reports. Their history is kept."
        confirmLabel="Delete"
        destructive
        loading={bulk.isPending}
        onConfirm={() => bulk.mutate({ action: 'delete' })}
      />
    </div>
  );
}
