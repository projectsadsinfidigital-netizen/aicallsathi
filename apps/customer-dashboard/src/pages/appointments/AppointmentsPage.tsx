import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppointmentDTO, CalendarDTO, WorkingHours } from '@voxlead/shared-types';
import { CalendarDays, CalendarPlus, Plus } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';

const O = (orgId: string) => `/organizations/${orgId}`;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const fmt = (iso: string, tz: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso));

function CalendarDialog({ orgId, open, onOpenChange }: { orgId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { membership } = useCurrentMembership();
  const qc = useQueryClient();
  const [name, setName] = React.useState('');
  const [timezone, setTz] = React.useState(membership?.organization.defaultTimezone ?? 'Asia/Kolkata');
  const [start, setStart] = React.useState('10:00');
  const [end, setEnd] = React.useState('18:00');
  const [days, setDays] = React.useState([1, 2, 3, 4, 5, 6]);
  const [slot, setSlot] = React.useState(30);
  const create = useMutation({
    mutationFn: () => {
      const workingHours = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), days.includes(d) ? [[start, end]] : []])) as WorkingHours;
      return api.post<CalendarDTO>(`${O(orgId)}/calendars`, { name, timezone, workingHours, slotMinutes: slot });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org', orgId, 'calendars'] });
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New calendar</DialogTitle>
          <DialogDescription>Working hours limit when appointments can be booked, by people and by AI calls.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid gap-3">
          <FormField id="cal-name" label="Name"><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></FormField>
          <FormField id="cal-tz" label="Timezone"><Input value={timezone} onChange={(e) => setTz(e.target.value)} /></FormField>
          <div className="grid grid-cols-3 gap-3">
            <FormField id="cal-s" label="From"><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></FormField>
            <FormField id="cal-e" label="To"><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></FormField>
            <FormField id="cal-slot" label="Slot (min)"><Input type="number" min={5} max={480} value={slot} onChange={(e) => setSlot(Number(e.target.value) || 30)} /></FormField>
          </div>
          <div className="flex flex-wrap gap-2 text-sm">
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1">
                <input type="checkbox" checked={days.includes(i + 1)} onChange={(e) => setDays(e.target.checked ? [...days, i + 1] : days.filter((x) => x !== i + 1))} /> {d}
              </label>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!name || end <= start} loading={create.isPending} onClick={() => create.mutate()}>Create calendar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Book (or reschedule) from the calendar's real free slots. */
export function BookDialog({ orgId, calendars, leadId, reschedule, open, onOpenChange }: { orgId: string; calendars: CalendarDTO[]; leadId?: string; reschedule?: AppointmentDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [calendarId, setCal] = React.useState(reschedule?.calendarId ?? calendars[0]?.id ?? '');
  const [date, setDate] = React.useState(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
  const [slot, setSlot] = React.useState('');
  const [title, setTitle] = React.useState(reschedule?.title ?? 'Appointment');
  const cal = calendars.find((c) => c.id === calendarId);
  const slots = useQuery({
    queryKey: ['org', orgId, 'calendars', calendarId, 'slots', date],
    queryFn: ({ signal }) => api.get<Array<{ startsAt: string; endsAt: string }>>(`${O(orgId)}/calendars/${calendarId}/slots?date=${date}`, signal),
    enabled: open && !!calendarId,
  });
  const book = useMutation({
    mutationFn: () =>
      reschedule
        ? api.post<AppointmentDTO>(`${O(orgId)}/appointments/${reschedule.id}/reschedule`, { startsAt: slot })
        : api.post<AppointmentDTO>(`${O(orgId)}/appointments`, { calendarId, leadId: leadId ?? null, title, startsAt: slot }),
    onSuccess: () => {
      toast.success(reschedule ? 'Rescheduled — the new slot is reserved' : 'Booked — the slot is reserved');
      qc.invalidateQueries({ queryKey: ['org', orgId, 'appointments'] });
      qc.invalidateQueries({ queryKey: ['org', orgId, 'calendars'] });
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{reschedule ? 'Reschedule appointment' : 'Book appointment'}</DialogTitle>
          <DialogDescription>Only free slots inside working hours are shown. The booking is confirmed only once the slot is reserved.</DialogDescription>
        </DialogHeader>
        {book.error && <Alert variant="destructive" title={errorMessage(book.error)} />}
        <div className="grid gap-3">
          {!reschedule && (
            <>
              <FormField id="bk-cal" label="Calendar">
                <NativeSelect value={calendarId} onChange={(e) => (setCal(e.target.value), setSlot(''))}>
                  {calendars.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="bk-title" label="Title"><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></FormField>
            </>
          )}
          <FormField id="bk-date" label={`Date (${cal?.timezone ?? ''})`}>
            <Input type="date" value={date} onChange={(e) => (setDate(e.target.value), setSlot(''))} />
          </FormField>
          <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
            {slots.data?.length === 0 && <p className="text-sm text-muted-foreground">No free slots on this day.</p>}
            {slots.data?.map((s) => (
              <Button key={s.startsAt} size="sm" variant={slot === s.startsAt ? 'default' : 'outline'} onClick={() => setSlot(s.startsAt)}>
                {new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: cal?.timezone }).format(new Date(s.startsAt))}
              </Button>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!slot || !title} loading={book.isPending} onClick={() => book.mutate()}>{reschedule ? 'Reschedule' : 'Book'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AppointmentsPage() {
  const { orgId, membership } = useCurrentMembership();
  const qc = useQueryClient();
  const [status, setStatus] = React.useState('confirmed');
  const [newCal, setNewCal] = React.useState(false);
  const [booking, setBooking] = React.useState(false);
  const [moving, setMoving] = React.useState<AppointmentDTO | null>(null);
  const calendars = useQuery({ queryKey: ['org', orgId, 'calendars'], queryFn: ({ signal }) => api.get<CalendarDTO[]>(`${O(orgId)}/calendars`, signal) });
  const list = useQuery({
    queryKey: ['org', orgId, 'appointments', status],
    queryFn: ({ signal }) => api.get<AppointmentDTO[]>(`${O(orgId)}/appointments?${status ? `status=${status}&` : ''}from=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}`, signal),
  });
  const change = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'cancel' | 'completed' | 'no_show' }) =>
      action === 'cancel' ? api.post(`${O(orgId)}/appointments/${id}/cancel`, {}) : api.post(`${O(orgId)}/appointments/${id}/status`, { status: action }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org', orgId, 'appointments'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const tzOf = (id: string) => calendars.data?.find((c) => c.id === id)?.timezone ?? 'UTC';
  const manage = can(membership, 'appointments.manage');
  return (
    <div className="space-y-4">
      <PageHeader
        title="Appointments"
        description="Calendars with working hours. A booking is confirmed only after its slot is reserved, so double bookings are refused."
        actions={
          <div className="flex gap-2">
            {can(membership, 'calendars.manage') && <Button variant="outline" onClick={() => setNewCal(true)}><Plus aria-hidden /> Calendar</Button>}
            {manage && <Button disabled={!calendars.data?.length} onClick={() => setBooking(true)}><CalendarPlus aria-hidden /> Book</Button>}
          </div>
        }
      />
      {calendars.data && calendars.data.length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          {calendars.data.map((c) => (
            <Badge key={c.id} variant={c.active ? 'outline' : 'secondary'}>{c.name} · {c.timezone} · {c.slotMinutes} min</Badge>
          ))}
        </div>
      )}
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Upcoming</CardTitle>
          <NativeSelect aria-label="Status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="confirmed">Confirmed</option>
            <option value="canceled">Cancelled</option>
            <option value="completed">Completed</option>
            <option value="no_show">No-show</option>
            <option value="">All</option>
          </NativeSelect>
        </CardHeader>
        <CardContent className="p-0">
          {list.error ? (
            <div className="p-6"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
          ) : !list.data ? (
            <TableSkeleton />
          ) : list.data.length === 0 ? (
            <div className="p-6"><EmptyState icon={CalendarDays} title="No appointments" description={calendars.data?.length ? 'Book one here, from a lead, or let a workflow book the first free slot.' : 'Create a calendar with working hours first.'} /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Lead</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="text-sm">{fmt(a.startsAt, tzOf(a.calendarId))}<div className="text-xs text-muted-foreground">{a.calendarName}</div></TableCell>
                    <TableCell className="text-sm">{a.title}{a.rescheduledFrom && <span className="ml-1 text-xs text-muted-foreground">(rescheduled)</span>}</TableCell>
                    <TableCell className="text-sm">{a.lead ? <Link className="hover:underline" to={`/o/${orgId}/leads/${a.lead.id}`}>{a.lead.name}</Link> : '—'}</TableCell>
                    <TableCell>
                      <Badge variant={a.status === 'confirmed' ? 'success' : a.status === 'canceled' ? 'destructive' : 'secondary'}>{a.status.replace('_', ' ')}</Badge>
                      {a.cancelReason && <div className="text-xs text-muted-foreground">{a.cancelReason}</div>}
                    </TableCell>
                    <TableCell className="space-x-1 text-right">
                      {manage && a.status === 'confirmed' && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => setMoving(a)}>Reschedule</Button>
                          <Button size="sm" variant="ghost" onClick={() => change.mutate({ id: a.id, action: 'completed' })}>Done</Button>
                          <Button size="sm" variant="ghost" onClick={() => change.mutate({ id: a.id, action: 'no_show' })}>No-show</Button>
                          <Button size="sm" variant="ghost" onClick={() => change.mutate({ id: a.id, action: 'cancel' })}>Cancel</Button>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {newCal && <CalendarDialog orgId={orgId} open={newCal} onOpenChange={setNewCal} />}
      {booking && calendars.data && <BookDialog orgId={orgId} calendars={calendars.data} open={booking} onOpenChange={setBooking} />}
      {moving && calendars.data && <BookDialog orgId={orgId} calendars={calendars.data} reschedule={moving} open={!!moving} onOpenChange={(o) => !o && setMoving(null)} />}
    </div>
  );
}
