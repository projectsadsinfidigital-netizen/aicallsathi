import { useMutation } from '@tanstack/react-query';
import type { ContactDTO } from '@voxlead/shared-types';
import { ArrowLeft, Contact, Search } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { crmBase, useContact, useContacts, useInvalidateCrm } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { ConsentPanel } from './compliance';
import { ScoreBadge, StageBadge } from './components';

export function ContactsPage() {
  const { orgId } = useCurrentMembership();
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [debounced, setDebounced] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const contacts = useContacts(orgId, { q: debounced || undefined, page, pageSize: 25 });
  const data = contacts.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-4">
      <PageHeader title="Contacts" description="One record per person, shared by all of their leads. Duplicates are prevented by email and phone." />
      <div className="relative max-w-md">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
        <Input className="pl-8" placeholder="Search contacts…" aria-label="Search contacts" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Card>
        <CardContent className="p-0">
          {contacts.error ? (
            <div className="p-6">
              <ErrorState error={contacts.error} onRetry={() => contacts.refetch()} />
            </div>
          ) : !data ? (
            <TableSkeleton />
          ) : data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState icon={Contact} title="No contacts" description="Contacts are created when you add or import leads." />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden md:table-cell">Email</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead className="hidden lg:table-cell">Company</TableHead>
                  <TableHead className="text-right">Leads</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link to={c.id} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                      {c.doNotContact && (
                        <Badge variant="destructive" className="ml-2">
                          Do not contact
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{c.email ?? '—'}</TableCell>
                    <TableCell className="tabular-nums">{c.phone ?? '—'}</TableCell>
                    <TableCell className="hidden lg:table-cell">{c.company ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.leadCount}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {data && pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

const CONTACT_FIELDS: Array<[keyof ContactDTO, string, string?]> = [
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['email', 'Email', 'email'],
  ['phone', 'Phone', 'tel'],
  ['company', 'Company'],
  ['jobTitle', 'Job title'],
  ['city', 'City'],
  ['region', 'State / region'],
];

export function ContactDetailPage() {
  const { contactId = '' } = useParams();
  const { membership, orgId } = useCurrentMembership();
  const navigate = useNavigate();
  const contact = useContact(orgId, contactId);
  const invalidate = useInvalidateCrm(orgId);
  const [draft, setDraft] = React.useState<Record<string, unknown>>({});
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const canWrite = can(membership, 'leads.write') && membership?.organization.status === 'active';

  const save = useMutation({
    mutationFn: () => api.patch(`${crmBase(orgId)}/contacts/${contactId}`, draft),
    onSuccess: () => {
      toast.success('Contact saved.');
      setDraft({});
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: () => api.delete(`${crmBase(orgId)}/contacts/${contactId}`),
    onSuccess: () => {
      toast.success('Contact and its leads deleted.');
      invalidate();
      navigate(`/o/${orgId}/contacts`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (contact.error) return <ErrorState error={contact.error} onRetry={() => contact.refetch()} />;
  if (!contact.data) return <Skeleton className="h-96 w-full" />;
  const c = contact.data.contact;
  const value = (k: keyof ContactDTO) => (k in draft ? draft[k] : c[k]);

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/contacts`}>
          <ArrowLeft aria-hidden /> Contacts
        </Link>
      </Button>
      <PageHeader
        title={c.name}
        description={`Added ${formatDate(c.createdAt)}`}
        actions={
          can(membership, 'leads.delete') && can(membership, 'leads.view_all') ? (
            <Button variant="outline" className="text-destructive" onClick={() => setConfirmDelete(true)}>
              Delete contact
            </Button>
          ) : undefined
        }
      />
      {c.doNotContact && <Alert variant="destructive" title="Do not contact">{c.doNotContactReason ?? 'This contact must not be called or messaged.'}</Alert>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Details</CardTitle>
            {canWrite && (
              <Button size="sm" disabled={!Object.keys(draft).length} loading={save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            )}
          </CardHeader>
          <CardContent>
            <fieldset disabled={!canWrite} className="grid gap-4 sm:grid-cols-2">
              {CONTACT_FIELDS.map(([key, label, type]) => (
                <FormField key={key} id={`ct-${key}`} label={label}>
                  <Input type={type ?? 'text'} value={(value(key) as string | null) ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} />
                </FormField>
              ))}
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={!!value('doNotContact')} onChange={(e) => setDraft((d) => ({ ...d, doNotContact: e.target.checked }))} />
                Do not contact (blocks all calls and messages)
              </label>
            </fieldset>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Leads</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {contact.data.leads.length === 0 && <p className="text-sm text-muted-foreground">No leads you can see.</p>}
            {contact.data.leads.map((l) => (
              <Link key={l.id} to={`/o/${orgId}/leads/${l.id}`} className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm hover:bg-muted/50">
                <span className="truncate">{l.title ?? 'Untitled lead'}</span>
                <span className="flex items-center gap-2">
                  <StageBadge stage={l.stage} />
                  <ScoreBadge score={l.score} />
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
        <ConsentPanel orgId={orgId} contactId={contactId} canEdit={can(membership, 'leads.write')} />
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this contact?"
        description="The contact and all of its leads are removed from lists. History is kept."
        confirmLabel="Delete"
        destructive
        loading={del.isPending}
        onConfirm={() => del.mutate()}
      />
    </div>
  );
}
