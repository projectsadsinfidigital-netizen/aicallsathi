import { Navigate } from 'react-router';
import { ErrorState, FullPageSpinner } from '@/components/ui/states';
import { pickOrganization, useMe } from '@/hooks/use-me';

/** `/` → the user's organization, or onboarding when they have none. */
export function RootRedirect() {
  const { data, isLoading, error, refetch } = useMe();
  if (isLoading) return <FullPageSpinner />;
  if (error || !data) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <ErrorState error={error} onRetry={() => refetch()} />
      </div>
    );
  }
  const org = pickOrganization(data);
  return <Navigate to={org ? `/o/${org.organization.id}/overview` : '/onboarding'} replace />;
}
