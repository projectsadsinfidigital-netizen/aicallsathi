import { useMutation } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { useBillingState, useInvalidateBilling } from '@/hooks/use-billing';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';

/**
 * MOCK MODE ONLY. Stands in for the payment provider's checkout page. The
 * chosen outcome is sent to the API, which generates the provider event
 * server-side and processes it exactly like a verified webhook.
 */
export function MockCheckoutPage() {
  const { subscriptionId = '' } = useParams();
  const { membership, orgId } = useCurrentMembership();
  const navigate = useNavigate();
  const state = useBillingState(orgId);
  const invalidate = useInvalidateBilling(orgId);
  const complete = useMutation({
    mutationFn: (outcome: 'success' | 'failure') =>
      api.post(`/organizations/${orgId}/billing/mock/checkouts/${subscriptionId}/complete`, { outcome }),
    onSuccess: (_d, outcome) => {
      invalidate();
      if (outcome === 'success') toast.success('Simulated payment succeeded. Your plan is active.');
      else toast.error('Simulated payment failed. You have not been charged.');
      navigate(`/o/${orgId}/subscription`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (state.data && state.data.billingMode !== 'mock') {
    return <EmptyState title="Not available" description="Simulated checkout only exists in mock billing mode." />;
  }
  if (!can(membership, 'billing.manage')) {
    return <EmptyState title="Not allowed" description="Only owners and admins can manage billing." />;
  }

  return (
    <div className="mx-auto max-w-lg space-y-6">
      <PageHeader title="Simulated checkout" description="Mock billing mode" />
      <Alert variant="warning" title="SIMULATED — no real payment">
        This page stands in for Razorpay or Stripe while AI Call Sathi runs in mock billing mode. No money moves and no provider is contacted.
      </Alert>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FlaskConical className="size-4" aria-hidden /> Choose the payment result
          </CardTitle>
          <CardDescription>The API processes your choice through the same pipeline as a verified provider webhook.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">Checkout reference: {subscriptionId}</CardContent>
        <CardFooter className="justify-between">
          <Button variant="ghost" asChild>
            <Link to={`/o/${orgId}/subscription`}>
              Cancel
            </Link>
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => complete.mutate('failure')} loading={complete.isPending && complete.variables === 'failure'}>
              Simulate failure
            </Button>
            <Button onClick={() => complete.mutate('success')} loading={complete.isPending && complete.variables === 'success'}>
              Simulate successful payment
            </Button>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}
