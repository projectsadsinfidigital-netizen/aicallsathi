import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InvitationPreviewDTO, MembershipDTO } from '@voxlead/shared-types';
import { invitationTokenSchema } from '@voxlead/validation';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/primitives';
import { FullPageSpinner } from '@/components/ui/states';
import { rememberOrganization, useMe } from '@/hooks/use-me';
import { api, ApiError, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDate } from '@/lib/utils';
import { AuthLayout } from './auth/AuthLayout';

export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const validToken = invitationTokenSchema.safeParse(token).success;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { signOut } = useAuth();
  const me = useMe();

  const preview = useQuery({
    queryKey: queryKeys.invitationPreview(token),
    queryFn: ({ signal }) => api.get<InvitationPreviewDTO>(`/invitations/preview?token=${encodeURIComponent(token)}`, signal),
    enabled: validToken,
  });

  const accept = useMutation({
    mutationFn: () => api.post<MembershipDTO>('/invitations/accept', { token }),
    onSuccess: async (m) => {
      rememberOrganization(m.organization.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      toast.success(`You joined ${m.organization.name}.`);
      navigate(`/o/${m.organization.id}/overview`, { replace: true });
    },
  });

  if (!validToken) {
    return (
      <AuthLayout title="Invalid invitation link">
        <Alert variant="destructive" title="This link is malformed. Ask for a new invitation." />
      </AuthLayout>
    );
  }
  if (preview.isLoading || me.isLoading) return <FullPageSpinner />;

  if (preview.error) {
    const notFound = preview.error instanceof ApiError && preview.error.status === 404;
    return (
      <AuthLayout title="Invitation not found">
        <Alert variant="destructive" title={notFound ? 'This invitation does not exist or is no longer available.' : errorMessage(preview.error)} />
      </AuthLayout>
    );
  }

  const inv = preview.data!;
  const signedInAs = me.data?.profile.email;
  const emailMismatch = signedInAs && signedInAs.toLowerCase() !== inv.email.toLowerCase();

  return (
    <AuthLayout title={`Join ${inv.organizationName}`} description={`You've been invited as ${inv.roleName}.`}>
      <div className="grid gap-4">
        {inv.status !== 'pending' && (
          <Alert variant="warning" title={`This invitation is ${inv.status}.`}>Ask an admin of {inv.organizationName} to send a new one.</Alert>
        )}
        {inv.status === 'pending' && emailMismatch && (
          <Alert variant="warning" title="Different account">
            This invitation is for <strong>{inv.email}</strong>, but you&apos;re signed in as <strong>{signedInAs}</strong>.{' '}
            <button
              className="font-medium underline"
              onClick={() =>
                signOut('local').then(() => navigate(`/login?next=${encodeURIComponent(`/invitations/accept?token=${token}`)}`))
              }
            >
              Switch account
            </button>
          </Alert>
        )}
        {accept.error && <Alert variant="destructive" title={errorMessage(accept.error)} />}
        <p className="text-sm text-muted-foreground">Invitation for {inv.email} · expires {formatDate(inv.expiresAt)}</p>
        <div className="flex gap-2">
          <Button
            className="flex-1"
            onClick={() => accept.mutate()}
            loading={accept.isPending}
            disabled={inv.status !== 'pending' || !!emailMismatch}
          >
            Accept invitation
          </Button>
          <Button variant="outline" asChild>
            <Link to="/">Not now</Link>
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
