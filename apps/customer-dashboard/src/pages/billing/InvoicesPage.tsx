import { formatMoney, type InvoiceDTO, type PaymentDTO } from '@voxlead/shared-types';
import { FileText, Receipt } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useInvoices, usePayments } from '@/hooks/use-billing';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { formatDate, formatDateTime } from '@/lib/utils';

const INVOICE_STATUS: Record<InvoiceDTO['status'], { label: string; variant: 'success' | 'warning' | 'secondary' | 'destructive' }> = {
  paid: { label: 'Paid', variant: 'success' },
  open: { label: 'Open', variant: 'warning' },
  void: { label: 'Void', variant: 'secondary' },
  uncollectible: { label: 'Uncollectible', variant: 'destructive' },
};

const PAYMENT_STATUS: Record<PaymentDTO['status'], { label: string; variant: 'success' | 'warning' | 'secondary' | 'destructive' }> = {
  succeeded: { label: 'Succeeded', variant: 'success' },
  pending: { label: 'Pending', variant: 'warning' },
  failed: { label: 'Failed', variant: 'destructive' },
  refunded: { label: 'Refunded', variant: 'secondary' },
  partially_refunded: { label: 'Partly refunded', variant: 'secondary' },
};

const providerLabel = (p: string, env: string | null) => (p === 'mock' ? 'Simulated' : `${p[0]!.toUpperCase()}${p.slice(1)}${env === 'sandbox' ? ' (test)' : ''}`);

export function InvoicesPage() {
  const { membership, orgId } = useCurrentMembership();
  const canRead = can(membership, 'billing.read');
  const invoices = useInvoices(orgId, canRead);
  const payments = usePayments(orgId, canRead);

  if (!canRead) {
    return (
      <>
        <PageHeader title="Invoices" />
        <EmptyState icon={Receipt} title="Billing is restricted" description="Only owners and admins can view invoices and payment history." />
      </>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Invoices" description="AI Call Sathi subscription invoices and payment history. Provider usage (calls, AI, messaging) is billed by your providers, not here." />

      <Card>
        <CardHeader>
          <CardTitle>Invoices</CardTitle>
          <CardDescription>Amounts include tax where shown.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {invoices.error ? (
            <div className="p-6">
              <ErrorState error={invoices.error} onRetry={() => invoices.refetch()} />
            </div>
          ) : !invoices.data ? (
            <TableSkeleton />
          ) : invoices.data.length === 0 ? (
            <div className="p-6">
              <EmptyState icon={FileText} title="No invoices yet" description="Invoices appear here after your first payment." />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="hidden md:table-cell">Description</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.data.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono text-xs">{inv.number}</TableCell>
                    <TableCell>{formatDate(inv.issuedAt)}</TableCell>
                    <TableCell className="hidden max-w-xs truncate md:table-cell">{inv.description}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(inv.totalMinor, inv.currency)}</TableCell>
                    <TableCell>
                      <Badge variant={INVOICE_STATUS[inv.status].variant}>{INVOICE_STATUS[inv.status].label}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" asChild>
                        <Link to={inv.id}>View</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Payment history</CardTitle>
          <CardDescription>Including failed attempts and refunds.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {payments.error ? (
            <div className="p-6">
              <ErrorState error={payments.error} onRetry={() => payments.refetch()} />
            </div>
          ) : !payments.data ? (
            <TableSkeleton rows={3} />
          ) : payments.data.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No payments yet" />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.data.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>{formatDateTime(p.paidAt ?? p.createdAt)}</TableCell>
                    <TableCell>{providerLabel(p.provider, p.environment)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(p.amountMinor, p.currency)}</TableCell>
                    <TableCell>
                      <Badge variant={PAYMENT_STATUS[p.status].variant}>{PAYMENT_STATUS[p.status].label}</Badge>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      {p.failureMessage ??
                        (p.amountRefundedMinor > 0 ? `${formatMoney(p.amountRefundedMinor, p.currency)} refunded` : (p.method ?? ''))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
