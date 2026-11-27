import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  canAssignRole,
  canManageMember,
  ROLE_KEYS,
  ROLE_LABELS,
  type CreatedInvitationDTO,
  type InvitationDTO,
  type MemberDTO,
  type RoleKey,
} from '@voxlead/shared-types';
import { inviteMemberSchema, type InviteMemberInput } from '@voxlead/validation';
import { Copy, Mail, Trash2, UserPlus } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDate, initials } from '@/lib/utils';

function InviteDialog({ orgId, actorRole, open, onOpenChange }: { orgId: string; actorRole: RoleKey; open: boolean; onOpenChange: (o: boolean) => void }) {
  const queryClient = useQueryClient();
  const [created, setCreated] = React.useState<CreatedInvitationDTO | null>(null);
  const assignable = ROLE_KEYS.filter((r) => canAssignRole(actorRole, r));
  const form = useForm<InviteMemberInput>({
    resolver: zodResolver(inviteMemberSchema),
    defaultValues: { email: '', role: assignable.includes('sales_agent') ? 'sales_agent' : assignable[assignable.length - 1], expiresInDays: 7 },
  });
  const invite = useMutation({
    mutationFn: (v: InviteMemberInput) => api.post<CreatedInvitationDTO>(`/organizations/${orgId}/invitations`, v),
    onSuccess: (inv) => {
      setCreated(inv);
      queryClient.invalidateQueries({ queryKey: ['org', orgId, 'invitations'] });
    },
  });

  function close(o: boolean) {
    onOpenChange(o);
    if (!o) {
      setCreated(null);
      invite.reset();
      form.reset();
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>Invitation created</DialogTitle>
              <DialogDescription>
                Share this link with {created.email}. It works once, only for that email address, and expires on {formatDate(created.expiresAt)}.
              </DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input readOnly value={created.acceptUrl} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} />
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy link"
                onClick={() => navigator.clipboard.writeText(created.acceptUrl).then(() => toast.success('Link copied'))}
              >
                <Copy />
              </Button>
            </div>
            <Alert variant="info" title="This link is shown only once">
              Invitation emails are not sent automatically yet (email delivery arrives in Phase 8). Copy the link now.
            </Alert>
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={form.handleSubmit((v) => invite.mutate(v))} className="grid gap-4" noValidate>
            <DialogHeader>
              <DialogTitle>Invite a team member</DialogTitle>
              <DialogDescription>They&apos;ll join this organization with the role you choose.</DialogDescription>
            </DialogHeader>
            {invite.error && <Alert variant="destructive" title={errorMessage(invite.error)} />}
            <FormField id="invite-email" label="Email" error={form.formState.errors.email?.message}>
              <Input type="email" autoComplete="off" {...form.register('email')} />
            </FormField>
            <FormField id="invite-role" label="Role" error={form.formState.errors.role?.message}>
              <NativeSelect {...form.register('role')}>
                {assignable.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="invite-expiry" label="Expires after (days)" error={form.formState.errors.expiresInDays?.message}>
              <Input type="number" min={1} max={30} {...form.register('expiresInDays', { valueAsNumber: true })} />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={invite.isPending}>
                Create invitation
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MembersCard({ orgId, actorRole, actorMemberId }: { orgId: string; actorRole: RoleKey; actorMemberId: string }) {
  const { membership } = useCurrentMembership();
  const queryClient = useQueryClient();
  const [removing, setRemoving] = React.useState<MemberDTO | null>(null);
  const members = useQuery({
    queryKey: queryKeys.members(orgId),
    queryFn: ({ signal }) => api.get<MemberDTO[]>(`/organizations/${orgId}/members`, signal),
  });
  const canUpdate = can(membership, 'members.update_role') && membership?.organization.status === 'active';
  const canRemove = can(membership, 'members.remove') && membership?.organization.status === 'active';

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: RoleKey }) => api.patch<MemberDTO>(`/organizations/${orgId}/members/${id}`, { role }),
    onSuccess: (m) => {
      toast.success(`${m.fullName ?? m.email} is now ${ROLE_LABELS[m.role]}.`);
      queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/organizations/${orgId}/members/${id}`),
    onSuccess: () => {
      toast.success('Member removed.');
      setRemoving(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Members</CardTitle>
        <CardDescription>People with access to this organization.</CardDescription>
      </CardHeader>
      {members.isLoading ? (
        <TableSkeleton />
      ) : members.error ? (
        <CardContent>
          <ErrorState error={members.error} onRetry={() => members.refetch()} />
        </CardContent>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead className="hidden md:table-cell">Status</TableHead>
              <TableHead className="hidden md:table-cell">Joined</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.data?.map((m) => {
              const isSelf = m.id === actorMemberId;
              const manageable = !isSelf && canManageMember(actorRole, m.role);
              return (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold">
                        {initials(m.fullName ?? m.email)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-medium">
                          {m.fullName ?? m.email} {isSelf && <span className="text-xs font-normal text-muted-foreground">(you)</span>}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {canUpdate && manageable ? (
                      <NativeSelect
                        aria-label={`Role for ${m.email}`}
                        className="h-8 w-36"
                        value={m.role}
                        disabled={changeRole.isPending}
                        onChange={(e) => changeRole.mutate({ id: m.id, role: e.target.value as RoleKey })}
                      >
                        {ROLE_KEYS.filter((r) => r === m.role || canAssignRole(actorRole, r)).map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </NativeSelect>
                    ) : (
                      <Badge variant={m.role === 'owner' ? 'default' : 'secondary'}>{ROLE_LABELS[m.role]}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <Badge variant={m.status === 'active' ? 'success' : 'warning'}>{m.status}</Badge>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{formatDate(m.joinedAt)}</TableCell>
                  <TableCell>
                    {canRemove && manageable && (
                      <Button variant="ghost" size="icon" aria-label={`Remove ${m.email}`} onClick={() => setRemoving(m)}>
                        <Trash2 className="text-destructive" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove member?"
        description={`${removing?.fullName ?? removing?.email} will immediately lose access to this organization.`}
        confirmLabel="Remove"
        destructive
        loading={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing.id)}
      />
    </Card>
  );
}

function InvitationsCard({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const [revoking, setRevoking] = React.useState<InvitationDTO | null>(null);
  const invitations = useQuery({
    queryKey: queryKeys.invitations(orgId, 'pending'),
    queryFn: ({ signal }) => api.get<InvitationDTO[]>(`/organizations/${orgId}/invitations?status=pending`, signal),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/organizations/${orgId}/invitations/${id}`),
    onSuccess: () => {
      toast.success('Invitation revoked.');
      setRevoking(null);
      queryClient.invalidateQueries({ queryKey: ['org', orgId, 'invitations'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pending invitations</CardTitle>
        <CardDescription>Invitations that have not been accepted yet.</CardDescription>
      </CardHeader>
      {invitations.isLoading ? (
        <TableSkeleton rows={2} />
      ) : invitations.error ? (
        <CardContent>
          <ErrorState error={invitations.error} onRetry={() => invitations.refetch()} />
        </CardContent>
      ) : invitations.data?.length === 0 ? (
        <CardContent>
          <EmptyState icon={Mail} title="No pending invitations" />
        </CardContent>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead className="hidden sm:table-cell">Expires</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invitations.data?.map((i) => (
              <TableRow key={i.id}>
                <TableCell className="font-medium">{i.email}</TableCell>
                <TableCell>
                  <Badge variant="secondary">{ROLE_LABELS[i.role]}</Badge>
                </TableCell>
                <TableCell className="hidden text-muted-foreground sm:table-cell">{formatDate(i.expiresAt)}</TableCell>
                <TableCell>
                  <Button variant="ghost" size="icon" aria-label={`Revoke invitation for ${i.email}`} onClick={() => setRevoking(i)}>
                    <Trash2 className="text-destructive" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Revoke invitation?"
        description={`The invitation link for ${revoking?.email} will stop working.`}
        confirmLabel="Revoke"
        destructive
        loading={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
      />
    </Card>
  );
}

export function TeamPage() {
  const { membership, orgId } = useCurrentMembership();
  const [inviteOpen, setInviteOpen] = React.useState(false);
  if (!membership) return null;
  const canInvite = can(membership, 'members.invite') && membership.organization.status === 'active';

  return (
    <>
      <PageHeader
        title="Team"
        description="Manage who can access this organization and what they can do."
        actions={
          canInvite && (
            <Button onClick={() => setInviteOpen(true)}>
              <UserPlus aria-hidden /> Invite member
            </Button>
          )
        }
      />
      <div className="grid gap-6">
        <MembersCard orgId={orgId} actorRole={membership.role} actorMemberId={membership.memberId} />
        {can(membership, 'members.invite') && <InvitationsCard orgId={orgId} />}
      </div>
      {canInvite && <InviteDialog orgId={orgId} actorRole={membership.role} open={inviteOpen} onOpenChange={setInviteOpen} />}
    </>
  );
}
