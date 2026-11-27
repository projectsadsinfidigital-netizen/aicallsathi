import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { MembershipDTO } from '@voxlead/shared-types';
import { createOrganizationSchema, type CreateOrganizationInput } from '@voxlead/validation';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Input } from '@/components/ui/primitives';
import { FullPageSpinner } from '@/components/ui/states';
import { rememberOrganization, useMe } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { AuthLayout } from './auth/AuthLayout';

const browserTimezone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

export function OnboardingPage() {
  const me = useMe();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const creatingAnother = params.get('new') === '1';

  const form = useForm<CreateOrganizationInput>({
    resolver: zodResolver(createOrganizationSchema),
    defaultValues: { name: '', defaultTimezone: browserTimezone },
  });
  const { errors } = form.formState;

  const create = useMutation({
    mutationFn: (values: CreateOrganizationInput) => api.post<MembershipDTO>('/organizations', values),
    onSuccess: async (m) => {
      rememberOrganization(m.organization.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      toast.success(`${m.organization.name} is ready.`);
      navigate(`/o/${m.organization.id}/overview`, { replace: true });
    },
  });

  if (me.isLoading) return <FullPageSpinner />;
  if (!creatingAnother && me.data && me.data.memberships.length > 0) return <Navigate to="/" replace />;

  return (
    <AuthLayout
      title={creatingAnother ? 'Create another organization' : 'Set up your organization'}
      description="An organization is your company's private workspace. You'll be its owner and can invite your team next."
      footer={
        creatingAnother ? (
          <Link to="/" className="text-primary hover:underline">
            Cancel
          </Link>
        ) : (
          <button className="text-primary hover:underline" onClick={() => signOut('local').then(() => navigate('/login'))}>
            Sign out
          </button>
        )
      }
    >
      <form onSubmit={form.handleSubmit((v) => create.mutate(v))} className="grid gap-4" noValidate>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <FormField id="name" label="Organization name" error={errors.name?.message}>
          <Input placeholder="Acme Realty" autoFocus {...form.register('name')} />
        </FormField>
        <FormField id="countryCode" label="Country (optional)" error={errors.countryCode?.message} description="2-letter ISO code, e.g. IN, US, GB.">
          <Input maxLength={2} className="uppercase" {...form.register('countryCode', { setValueAs: (v: string) => (v ? v : undefined) })} />
        </FormField>
        <FormField id="defaultTimezone" label="Default timezone" error={errors.defaultTimezone?.message} description="Used for calling windows and reports.">
          <Input {...form.register('defaultTimezone')} />
        </FormField>
        <Button type="submit" loading={create.isPending} className="w-full">
          Create organization
        </Button>
      </form>
    </AuthLayout>
  );
}
