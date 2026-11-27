import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BillingStateDTO,
  InvoiceDTO,
  PaymentDTO,
  PlanCatalogDTO,
  SubscriptionDTO,
  SubscriptionEventDTO,
} from '@voxlead/shared-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';

export function useBillingState(orgId: string, opts: { refetchInterval?: number | false } = {}) {
  return useQuery({
    queryKey: queryKeys.billingState(orgId),
    queryFn: ({ signal }) => api.get<BillingStateDTO>(`/organizations/${orgId}/billing/state`, signal),
    enabled: !!orgId,
    refetchInterval: opts.refetchInterval,
  });
}

export function usePlanCatalog(orgId: string) {
  return useQuery({
    queryKey: queryKeys.billingPlans(orgId),
    queryFn: ({ signal }) => api.get<PlanCatalogDTO>(`/organizations/${orgId}/billing/plans`, signal),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
  });
}

export function useSubscriptionDetails(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.billingSubscription(orgId),
    queryFn: ({ signal }) =>
      api.get<{ subscription: SubscriptionDTO | null; events: SubscriptionEventDTO[] }>(`/organizations/${orgId}/billing/subscription`, signal),
    enabled: !!orgId && enabled,
  });
}

export function useInvoices(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.billingInvoices(orgId),
    queryFn: ({ signal }) => api.get<InvoiceDTO[]>(`/organizations/${orgId}/billing/invoices`, signal),
    enabled: !!orgId && enabled,
  });
}

export function usePayments(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.billingPayments(orgId),
    queryFn: ({ signal }) => api.get<PaymentDTO[]>(`/organizations/${orgId}/billing/payments`, signal),
    enabled: !!orgId && enabled,
  });
}

/** Refreshes every billing query for the organization (after any billing action). */
export function useInvalidateBilling(orgId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.billing(orgId) });
}

export const ACCESS_STATE_LABELS: Record<BillingStateDTO['state'], string> = {
  none: 'No plan',
  trialing: 'Free trial',
  active: 'Active',
  renewal_pending: 'Renewal pending',
  grace: 'Payment failed',
  paused: 'Paused',
  expired: 'Expired',
};

export function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));
}
