import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_KEY_SCOPES, type ApiKeyDTO, type ApiKeyScope, type CreatedApiKeyDTO } from '@voxlead/shared-types';
import { Copy, KeyRound } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { env } from '@/lib/env';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const SCOPE_LABELS: Record<ApiKeyScope, string> = { 'leads:read': 'Read leads', 'leads:write': 'Create leads' };

/** Public API keys: shown once, stored only as a hash, revocable. */
export function ApiKeysTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const key = ['org', orgId, 'api-keys'];
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => api.get<ApiKeyDTO[]>(`/organizations/${orgId}/api-keys`, signal) });
  const [name, setName] = React.useState('');
  const [scopes, setScopes] = React.useState<ApiKeyScope[]>(['leads:write']);
  const [created, setCreated] = React.useState<CreatedApiKeyDTO | null>(null);
  const [revoking, setRevoking] = React.useState<ApiKeyDTO | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<CreatedApiKeyDTO>(`/organizations/${orgId}/api-keys`, { name, scopes }),
    onSuccess: (k) => (setCreated(k), setName(''), qc.invalidateQueries({ queryKey: key })),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/organizations/${orgId}/api-keys/${id}/revoke`),
    onSuccess: () => (toast.success('Key revoked.'), setRevoking(null), qc.invalidateQueries({ queryKey: key })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Create an API key</CardTitle>
          <CardDescription>
            For your own servers (never put a key in website code). Send it as <code>Authorization: Bearer vxk_…</code> to <code>{env.VITE_API_URL}/api/v1/public/leads</code>. Leads created through the API are never called or messaged automatically.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
          {created && (
            <Alert variant="warning" title="Copy this key now — it will not be shown again.">
              <div className="mt-2 flex items-center gap-2">
                <code className="break-all rounded bg-muted px-2 py-1 text-xs">{created.key}</code>
                <Button size="icon" variant="ghost" aria-label="Copy key" onClick={() => navigator.clipboard?.writeText(created.key).then(() => toast.success('Copied.'))}>
                  <Copy aria-hidden />
                </Button>
              </div>
            </Alert>
          )}
          <FormField id="key-name" label="Name">
            <Input value={name} maxLength={80} placeholder="Website backend" onChange={(e) => setName(e.target.value)} />
          </FormField>
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1 text-sm font-medium">Scopes</legend>
            {API_KEY_SCOPES.map((s) => (
              <label key={s} className="flex items-center gap-2">
                <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />
                {SCOPE_LABELS[s]}
              </label>
            ))}
          </fieldset>
          <Button className="justify-self-start" disabled={!name.trim() || !scopes.length} loading={create.isPending} onClick={() => create.mutate()}>
            Create key
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Keys</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {list.error ? (
            <div className="p-6"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
          ) : !list.data ? (
            <TableSkeleton />
          ) : list.data.length === 0 ? (
            <div className="p-6"><EmptyState icon={KeyRound} title="No API keys" description="Create one to send leads from your own systems." /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.map((k) => (
                  <TableRow key={k.id}>
                    <TableCell className="font-medium">{k.name}</TableCell>
                    <TableCell className="font-mono text-xs">{k.prefix}…</TableCell>
                    <TableCell className="space-x-1">{k.scopes.map((s) => <Badge key={s} variant="outline">{s}</Badge>)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : 'Never'}</TableCell>
                    <TableCell className="text-right">
                      {k.revokedAt ? (
                        <Badge variant="secondary">revoked</Badge>
                      ) : (
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRevoking(k)}>
                          Revoke
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Revoke “${revoking?.name ?? ''}”?`}
        description="Requests using this key stop working immediately. This cannot be undone."
        confirmLabel="Revoke"
        destructive
        loading={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
      />
    </div>
  );
}
