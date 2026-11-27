import { useMutation } from '@tanstack/react-query';
import type { AgentDTO, AgentSummaryDTO } from '@voxlead/shared-types';
import { Bot, Plus } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate } from 'react-router';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { agentsBase, useAgents, useAgentTemplates, useInvalidateAgents } from '@/hooks/use-agents';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';

export function AgentStatusBadge({ agent }: { agent: Pick<AgentSummaryDTO, 'status' | 'currentVersion' | 'hasUnpublishedChanges'> }) {
  if (agent.status === 'archived') return <Badge variant="secondary">Archived</Badge>;
  if (agent.status === 'draft') return <Badge variant="warning">Draft</Badge>;
  return (
    <span className="flex items-center gap-1">
      <Badge variant="success">Published v{agent.currentVersion}</Badge>
      {agent.hasUnpublishedChanges && <Badge variant="outline">Unpublished changes</Badge>}
    </span>
  );
}

function NewAgentDialog({ orgId, open, onOpenChange }: { orgId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const templates = useAgentTemplates(orgId);
  const navigate = useNavigate();
  const invalidate = useInvalidateAgents(orgId);
  const [templateKey, setTemplateKey] = React.useState<string>('');
  const [name, setName] = React.useState('');
  const create = useMutation({
    mutationFn: () => api.post<AgentDTO>(agentsBase(orgId), { name, templateKey: templateKey || undefined }),
    onSuccess: (a) => {
      invalidate();
      onOpenChange(false);
      navigate(`/o/${orgId}/agents/${a.id}`);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>New AI agent</DialogTitle>
          <DialogDescription>Start from a template or a blank agent. Templates contain no prices or policies — add your own approved knowledge before publishing.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Template">
          {[{ key: '', name: 'Blank agent', industry: 'Any', description: 'Configure everything yourself.' }, ...(templates.data ?? [])].map((t) => (
            <button
              key={t.key || 'blank'}
              type="button"
              role="radio"
              aria-checked={templateKey === t.key}
              onClick={() => {
                setTemplateKey(t.key);
                if (!name || templates.data?.some((x) => x.name === name)) setName(t.key ? t.name : '');
              }}
              className={cn('rounded-lg border p-3 text-left text-sm transition-colors', templateKey === t.key ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50')}
            >
              <p className="font-medium">{t.name}</p>
              <p className="text-xs text-muted-foreground">{t.industry}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t.description}</p>
            </button>
          ))}
          {templates.isLoading && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24" />)}
        </div>
        <FormField id="agent-name" label="Agent name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </FormField>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate()}>
            Create agent
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AgentsPage() {
  const { membership, orgId } = useCurrentMembership();
  const [showArchived, setShowArchived] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const agents = useAgents(orgId, showArchived ? 'archived' : 'active');
  const canManage = can(membership, 'agents.manage') && membership?.organization.status === 'active';

  return (
    <div className="space-y-4">
      <PageHeader
        title="AI Agent Studio"
        description="Build, test and publish AI voice agents. Testing uses a simulated conversation engine — no calls are made."
        actions={
          <>
            <Button variant="outline" onClick={() => setShowArchived((s) => !s)} aria-pressed={showArchived}>
              {showArchived ? 'Show active' : 'Show archived'}
            </Button>
            {canManage && (
              <Button onClick={() => setCreating(true)}>
                <Plus aria-hidden /> New agent
              </Button>
            )}
          </>
        }
      />
      {agents.error ? (
        <ErrorState error={agents.error} onRetry={() => agents.refetch()} />
      ) : !agents.data ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      ) : agents.data.length === 0 ? (
        <EmptyState
          icon={Bot}
          title={showArchived ? 'No archived agents' : 'No agents yet'}
          description={showArchived ? undefined : 'Create your first agent from an industry template.'}
          action={canManage && !showArchived ? <Button onClick={() => setCreating(true)}>New agent</Button> : undefined}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {agents.data.map((a) => (
            <Link key={a.id} to={a.id} className="group">
              <Card className="h-full transition-colors group-hover:border-primary/50">
                <CardHeader>
                  <CardTitle className="flex items-start justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Bot className="size-4 text-primary" aria-hidden /> {a.name}
                    </span>
                  </CardTitle>
                  <CardDescription>{a.industry ?? 'General'}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <AgentStatusBadge agent={a} />
                  {a.purpose && <p className="line-clamp-2 text-muted-foreground">{a.purpose}</p>}
                  <p className="text-xs text-muted-foreground">Updated {formatDate(a.updatedAt)}</p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <NewAgentDialog orgId={orgId} open={creating} onOpenChange={setCreating} />
      {!canManage && <p className="text-xs text-muted-foreground">Only owners, admins and managers can create or edit agents.</p>}
    </div>
  );
}
