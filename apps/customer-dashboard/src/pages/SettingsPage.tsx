import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { AuditLogDTO, MembershipDTO, Paginated, ProfileDTO } from '@voxlead/shared-types';
import { resetPasswordSchema, type ResetPasswordInput } from '@voxlead/validation';
import { History } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { PageHeader } from '@/app/AppShell';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { supabase } from '@/lib/supabase';
import { cn, formatDateTime } from '@/lib/utils';
import { countryCodeSchema, organizationNameSchema, timezoneSchema } from '@voxlead/validation';
import { ApiKeysTab } from './settings/ApiKeysTab';
import { DeveloperPanel } from './settings/DeveloperPanel';

const TABS = [
  { key: 'organization', label: 'Organization' },
  { key: 'profile', label: 'Profile' },
  { key: 'security', label: 'Security' },
  { key: 'audit', label: 'Audit log' },
  { key: 'api', label: 'Developer' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

// Form-level schemas (empty strings → null for optional fields).
const orgFormSchema = z.object({
  name: organizationNameSchema,
  countryCode: z.union([countryCodeSchema, z.literal('')]),
  defaultTimezone: timezoneSchema,
  logoUrl: z.union([z.url({ protocol: /^https$/, message: 'Use an https:// URL' }), z.literal('')]),
});
type OrgForm = z.infer<typeof orgFormSchema>;

function OrganizationTab({ membership }: { membership: MembershipDTO }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const org = membership.organization;
  const editable = can(membership, 'org.update') && org.status === 'active';
  const [confirmLeave, setConfirmLeave] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [slugConfirm, setSlugConfirm] = React.useState('');

  const form = useForm<OrgForm>({
    resolver: zodResolver(orgFormSchema),
    values: { name: org.name, countryCode: org.countryCode ?? '', defaultTimezone: org.defaultTimezone, logoUrl: org.logoUrl ?? '' },
  });

  const save = useMutation({
    mutationFn: (v: OrgForm) =>
      api.patch<MembershipDTO>(`/organizations/${org.id}`, {
        name: v.name,
        countryCode: v.countryCode || null,
        defaultTimezone: v.defaultTimezone,
        logoUrl: v.logoUrl || null,
      }),
    onSuccess: () => {
      toast.success('Organization updated.');
      queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  const leave = useMutation({
    mutationFn: () => api.post(`/organizations/${org.id}/leave`),
    onSuccess: async () => {
      toast.success(`You left ${org.name}.`);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      navigate('/', { replace: true });
    },
    onError: (e) => {
      setConfirmLeave(false);
      toast.error(errorMessage(e));
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/organizations/${org.id}`, { confirmSlug: slugConfirm }),
    onSuccess: async () => {
      toast.success(`${org.name} was deleted.`);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      navigate('/', { replace: true });
    },
  });

  const { errors } = form.formState;
  return (
    <div className="grid gap-6">
      <Card>
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <CardHeader>
            <CardTitle>Organization details</CardTitle>
            <CardDescription>
              {editable ? 'Visible to everyone in your organization.' : 'Only owners and admins can change these settings.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {save.error && <Alert variant="destructive" title={errorMessage(save.error)} className="sm:col-span-2" />}
            <FormField id="org-name" label="Name" error={errors.name?.message}>
              <Input disabled={!editable} {...form.register('name')} />
            </FormField>
            <FormField id="org-slug" label="Slug" description="Used to confirm destructive actions. Cannot be changed.">
              <Input disabled value={org.slug} readOnly />
            </FormField>
            <FormField id="org-country" label="Country code" error={errors.countryCode?.message}>
              <Input disabled={!editable} maxLength={2} className="uppercase" {...form.register('countryCode')} />
            </FormField>
            <FormField id="org-tz" label="Default timezone" error={errors.defaultTimezone?.message}>
              <Input disabled={!editable} {...form.register('defaultTimezone')} />
            </FormField>
            <FormField id="org-logo" label="Logo URL" error={errors.logoUrl?.message} className="sm:col-span-2">
              <Input disabled={!editable} placeholder="https://…" {...form.register('logoUrl')} />
            </FormField>
            <div className="flex items-center gap-2 text-sm text-muted-foreground sm:col-span-2">
              Provider account ownership: <Badge variant="secondary">Customer-owned</Badge>
              <span className="text-xs">You connect and pay your own AI, telephony and messaging providers.</span>
            </div>
          </CardContent>
          {editable && (
            <CardFooter className="justify-end">
              <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>
                Save changes
              </Button>
            </CardFooter>
          )}
        </form>
      </Card>

      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle>Danger zone</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">Leave organization</p>
              <p className="text-sm text-muted-foreground">You will lose access until someone invites you again.</p>
            </div>
            <Button variant="outline" onClick={() => setConfirmLeave(true)}>
              Leave
            </Button>
          </div>
          {can(membership, 'org.delete') && (
            <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">Delete organization</p>
                <p className="text-sm text-muted-foreground">
                  Removes access for all members. Data is retained according to the data retention policy, not erased immediately.
                </p>
              </div>
              <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title={`Leave ${org.name}?`}
        confirmLabel="Leave organization"
        destructive
        loading={leave.isPending}
        onConfirm={() => leave.mutate()}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(o) => {
          setConfirmDelete(o);
          if (!o) {
            setSlugConfirm('');
            remove.reset();
          }
        }}
        title={`Delete ${org.name}?`}
        description="All members lose access immediately. This cannot be undone from the dashboard."
        confirmLabel="Delete organization"
        destructive
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
      >
        <div className="grid gap-3">
          {remove.error && <Alert variant="destructive" title={errorMessage(remove.error)} />}
          <FormField id="confirm-slug" label={<>Type <code className="rounded bg-muted px-1">{org.slug}</code> to confirm</>}>
            <Input value={slugConfirm} onChange={(e) => setSlugConfirm(e.target.value)} autoComplete="off" />
          </FormField>
        </div>
      </ConfirmDialog>
    </div>
  );
}

const profileFormSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter your name').max(120),
  timezone: timezoneSchema,
});
type ProfileForm = z.infer<typeof profileFormSchema>;

function ProfileTab({ profile }: { profile: ProfileDTO }) {
  const queryClient = useQueryClient();
  const form = useForm<ProfileForm>({
    resolver: zodResolver(profileFormSchema),
    values: { fullName: profile.fullName ?? '', timezone: profile.timezone },
  });
  const save = useMutation({
    mutationFn: (v: ProfileForm) => api.patch<ProfileDTO>('/me', v),
    onSuccess: () => {
      toast.success('Profile updated.');
      queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  return (
    <Card>
      <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
        <CardHeader>
          <CardTitle>Your profile</CardTitle>
          <CardDescription>Shared with members of your organizations.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {save.error && <Alert variant="destructive" title={errorMessage(save.error)} className="sm:col-span-2" />}
          <FormField id="profile-name" label="Full name" error={form.formState.errors.fullName?.message}>
            <Input autoComplete="name" {...form.register('fullName')} />
          </FormField>
          <FormField id="profile-email" label="Email" description="Managed by your sign-in account.">
            <Input value={profile.email} readOnly disabled />
          </FormField>
          <FormField id="profile-tz" label="Timezone" error={form.formState.errors.timezone?.message}>
            <Input {...form.register('timezone')} />
          </FormField>
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>
            Save profile
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function SecurityTab() {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOutAll, setSigningOutAll] = React.useState(false);
  const form = useForm<ResetPasswordInput>({ resolver: zodResolver(resetPasswordSchema), defaultValues: { password: '', confirmPassword: '' } });
  const change = useMutation({
    mutationFn: async ({ password }: ResetPasswordInput) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Password changed.');
      form.reset();
    },
  });
  return (
    <div className="grid gap-6">
      <Card>
        <form onSubmit={form.handleSubmit((v) => change.mutate(v))} noValidate>
          <CardHeader>
            <CardTitle>Change password</CardTitle>
            <CardDescription>You may be asked to confirm via email, depending on security settings.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {change.error && <Alert variant="destructive" title={errorMessage(change.error)} className="sm:col-span-2" />}
            <FormField id="new-password" label="New password" error={form.formState.errors.password?.message}>
              <Input type="password" autoComplete="new-password" {...form.register('password')} />
            </FormField>
            <FormField id="confirm-new-password" label="Confirm new password" error={form.formState.errors.confirmPassword?.message}>
              <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
            </FormField>
          </CardContent>
          <CardFooter className="justify-end">
            <Button type="submit" loading={change.isPending}>
              Update password
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Sessions</CardTitle>
          <CardDescription>Sign out everywhere if you think someone else has access to your account.</CardDescription>
        </CardHeader>
        <CardFooter className="justify-end">
          <Button
            variant="outline"
            loading={signingOutAll}
            onClick={async () => {
              setSigningOutAll(true);
              await signOut('global');
              navigate('/login', { replace: true });
            }}
          >
            Sign out of all devices
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function AuditTab({ orgId }: { orgId: string }) {
  const logs = useInfiniteQuery({
    queryKey: queryKeys.auditLogs(orgId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<Paginated<AuditLogDTO>>(`/organizations/${orgId}/audit-logs?limit=25${pageParam ? `&cursor=${pageParam}` : ''}`, signal),
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = logs.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
        <CardDescription>Identity and access changes in this organization. Entries cannot be edited or deleted.</CardDescription>
      </CardHeader>
      {logs.isLoading ? (
        <TableSkeleton />
      ) : logs.error ? (
        <CardContent>
          <ErrorState error={logs.error} onRetry={() => logs.refetch()} />
        </CardContent>
      ) : items.length === 0 ? (
        <CardContent>
          <EmptyState icon={History} title="No events yet" />
        </CardContent>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Event</TableHead>
                <TableHead className="hidden md:table-cell">Actor</TableHead>
                <TableHead className="hidden lg:table-cell">Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(e.createdAt)}</TableCell>
                  <TableCell>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{e.action}</code>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{e.actorEmail ?? (e.actorType === 'system' ? 'System' : 'Former member')}</TableCell>
                  <TableCell className="hidden max-w-xs truncate font-mono text-xs text-muted-foreground lg:table-cell" title={JSON.stringify(e.metadata)}>
                    {JSON.stringify(e.metadata)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {logs.hasNextPage && (
            <CardFooter className="justify-center">
              <Button variant="outline" onClick={() => logs.fetchNextPage()} loading={logs.isFetchingNextPage}>
                Load more
              </Button>
            </CardFooter>
          )}
        </>
      )}
    </Card>
  );
}

export function SettingsPage() {
  const { membership, data, orgId } = useCurrentMembership();
  const [params] = useSearchParams();
  if (!membership || !data) return null;
  const canAudit = can(membership, 'audit.read');
  const canKeys = can(membership, 'api_keys.manage');
  const tabs = TABS.filter((t) => (t.key !== 'audit' || canAudit) && (t.key !== 'api' || canKeys));
  const requested = params.get('tab') as TabKey | null;
  const tab: TabKey = tabs.some((t) => t.key === requested) ? requested! : 'organization';

  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings sections" className="mb-6 flex gap-1 overflow-x-auto border-b">
        {tabs.map((t) => (
          <Link
            key={t.key}
            to={`?tab=${t.key}`}
            aria-current={tab === t.key ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors',
              tab === t.key ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === 'organization' && <OrganizationTab membership={membership} />}
      {tab === 'profile' && <ProfileTab profile={data.profile} />}
      {tab === 'security' && <SecurityTab />}
      {tab === 'audit' && canAudit && <AuditTab orgId={orgId} />}
      {tab === 'api' && canKeys && (
        <div className="space-y-4">
          <ApiKeysTab orgId={orgId} />
          <DeveloperPanel orgId={orgId} />
        </div>
      )}
    </>
  );
}
