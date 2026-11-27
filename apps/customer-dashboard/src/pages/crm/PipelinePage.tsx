import { useMutation } from '@tanstack/react-query';
import type { LeadListItemDTO } from '@voxlead/shared-types';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { NativeSelect, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { crmBase, useInvalidateCrm, usePipeline } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ScoreBadge } from './components';

/** Kanban board. Drag a card to another column (or use its stage menu) to move the lead. */
export function PipelinePage() {
  const { membership, orgId } = useCurrentMembership();
  const [mine, setMine] = React.useState(false);
  const pipeline = usePipeline(orgId, mine ? 'me' : undefined);
  const invalidate = useInvalidateCrm(orgId);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const canWrite = can(membership, 'leads.write') && membership?.organization.status === 'active';

  const move = useMutation({
    mutationFn: ({ lead, stageId }: { lead: LeadListItemDTO; stageId: string }) => api.patch(`${crmBase(orgId)}/leads/${lead.id}`, { stageId }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (pipeline.error) return <ErrorState error={pipeline.error} onRetry={() => pipeline.refetch()} />;
  const stages = pipeline.data?.stages ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Pipeline"
        description="Leads by stage, highest score first."
        actions={
          <>
            <Button variant={mine ? 'default' : 'outline'} size="sm" onClick={() => setMine((m) => !m)} aria-pressed={mine}>
              My leads
            </Button>
            {can(membership, 'crm.configure') && (
              <Button variant="outline" size="sm" asChild>
                <Link to="../leads/settings">Customize stages</Link>
              </Button>
            )}
          </>
        }
      />
      {!pipeline.data ? (
        <div className="flex gap-3 overflow-hidden">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-96 w-72 shrink-0" />
          ))}
        </div>
      ) : (
        <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8" role="list" aria-label="Pipeline stages">
          {stages.map((stage) => (
            <section
              key={stage.id}
              role="listitem"
              aria-label={`${stage.name}: ${stage.count} leads`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(stage.id);
              }}
              onDragLeave={() => setOver((o) => (o === stage.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                const lead = stages.flatMap((s) => s.leads).find((l) => l.id === dragging);
                setDragging(null);
                setOver(null);
                if (lead && lead.stage.id !== stage.id) move.mutate({ lead, stageId: stage.id });
              }}
              className={cn('flex w-72 shrink-0 flex-col rounded-xl border bg-muted/40', over === stage.id && 'ring-2 ring-primary')}
            >
              <header className="flex items-center gap-2 border-b px-3 py-2">
                <span className="size-2.5 rounded-full" style={{ backgroundColor: stage.color }} aria-hidden />
                <h2 className="flex-1 text-sm font-semibold">{stage.name}</h2>
                <span className="text-xs tabular-nums text-muted-foreground">{stage.count}</span>
              </header>
              <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto p-2">
                {stage.leads.map((lead) => (
                  <article
                    key={lead.id}
                    draggable={canWrite}
                    onDragStart={() => setDragging(lead.id)}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    className={cn('rounded-lg border bg-card p-3 text-sm shadow-xs', canWrite && 'cursor-grab', dragging === lead.id && 'opacity-50')}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <Link to={`../leads/${lead.id}`} className="font-medium hover:underline">
                        {lead.contact.name}
                      </Link>
                      <ScoreBadge score={lead.score} />
                    </div>
                    {lead.title && <p className="mt-0.5 truncate text-xs text-muted-foreground">{lead.title}</p>}
                    <p className="mt-1 text-xs text-muted-foreground">{lead.assignee?.name ?? lead.assignee?.email ?? 'Unassigned'}</p>
                    {canWrite && (
                      <NativeSelect
                        aria-label={`Move ${lead.contact.name} to stage`}
                        className="mt-2 h-7 text-xs"
                        value={lead.stage.id}
                        onChange={(e) => move.mutate({ lead, stageId: e.target.value })}
                      >
                        {stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </NativeSelect>
                    )}
                  </article>
                ))}
                {stage.count > stage.leads.length && (
                  <Link to={`../leads?stage=${stage.id}`} className="px-1 text-xs text-muted-foreground hover:underline">
                    +{stage.count - stage.leads.length} more
                  </Link>
                )}
                {stage.count === 0 && <p className="px-1 py-4 text-center text-xs text-muted-foreground">No leads</p>}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
