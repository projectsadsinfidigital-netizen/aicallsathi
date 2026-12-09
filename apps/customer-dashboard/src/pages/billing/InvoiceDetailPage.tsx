import { useQuery } from '@tanstack/react-query';
import { formatMoney, type InvoiceDTO } from '@voxlead/shared-types';
import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Logo } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardContent, Separator, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { useCurrentMembership } from '@/hooks/use-me';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDate } from '@/lib/utils';

/** Printable invoice (use the browser's "Save as PDF"). */
export function InvoiceDetailPage() {
  const { invoiceId = '' } = useParams();
  const { orgId } = useCurrentMembership();
  const invoice = useQuery({
    queryKey: queryKeys.billingInvoice(orgId, invoiceId),
    queryFn: ({ signal }) => api.get<InvoiceDTO>(`/organizations/${orgId}/billing/invoices/${invoiceId}`, signal),
  });

  if (invoice.error) return <ErrorState error={invoice.error} onRetry={() => invoice.refetch()} />;
  if (!invoice.data) return <Skeleton className="h-[32rem] w-full" />;
  const inv = invoice.data;
  const money = (v: number) => formatMoney(v, inv.currency);
  const isTest = inv.environment !== 'live';

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center justify-between print:hidden">
        <Button variant="ghost" size="sm" asChild>
          <Link to=".." relative="path">
            <ArrowLeft aria-hidden /> Invoices
          </Link>
        </Button>
        <Button variant="outline" size="sm" onClick={() => window.print()}>
          <Printer aria-hidden /> Print / save PDF
        </Button>
      </div>
      {isTest && (
        <Alert variant="warning" title={inv.environment === 'mock' ? 'Simulated invoice (mock mode)' : 'Test-mode invoice (sandbox)'}>
          Not a tax invoice. No real payment was taken.
        </Alert>
      )}
      <Card className="print:border-0 print:shadow-none">
        <CardContent className="space-y-8 p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <Logo />
              <p className="text-xs text-muted-foreground">Subscription invoice</p>
            </div>
            <div className="space-y-1 text-right text-sm">
              <h1 className="text-xl font-semibold">Invoice {inv.number}</h1>
              <p>Issued {formatDate(inv.issuedAt)}</p>
              {inv.paidAt && <p>Paid {formatDate(inv.paidAt)}</p>}
              <Badge variant={inv.status === 'paid' ? 'success' : 'warning'}>{inv.status.toUpperCase()}</Badge>
            </div>
          </div>

          <div className="text-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Billed to</p>
            <p className="font-medium">{inv.billingSnapshot.organizationName ?? '—'}</p>
            {inv.billingSnapshot.countryCode && <p className="text-muted-foreground">{inv.billingSnapshot.countryCode}</p>}
          </div>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 font-medium">Description</th>
                <th className="py-2 text-right font-medium">Qty</th>
                <th className="py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {inv.lineItems.map((line, i) => (
                <tr key={i} className="border-b">
                  <td className="py-3 pr-4">{line.description}</td>
                  <td className="py-3 text-right">{line.quantity}</td>
                  <td className="py-3 text-right tabular-nums">{money(line.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="ml-auto w-full max-w-xs space-y-2 text-sm">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="tabular-nums">{money(inv.subtotalMinor)}</span>
            </div>
            {inv.taxRateBps > 0 && (
              <div className="flex justify-between">
                <span>GST ({inv.taxRateBps / 100}%)</span>
                <span className="tabular-nums">{money(inv.taxMinor)}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between font-semibold">
              <span>Total</span>
              <span className="tabular-nums">{money(inv.totalMinor)}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>Amount paid</span>
              <span className="tabular-nums">{money(inv.amountPaidMinor)}</span>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            {inv.periodStart && inv.periodEnd ? `Service period ${formatDate(inv.periodStart)} – ${formatDate(inv.periodEnd)}. ` : ''}
            This invoice covers the AI Call Sathi software subscription only. Third-party provider usage is billed by those providers.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
