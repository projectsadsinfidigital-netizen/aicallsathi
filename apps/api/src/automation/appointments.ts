/**
 * Appointment booking. A booking is "confirmed" only after
 * app.reserve_appointment_slot succeeds inside the same transaction (calendar row
 * locked, working hours and overlaps checked) — never before.
 */
import type { Queryable } from '@voxlead/database';
import type { AppointmentDTO, CalendarDTO, WorkingHours } from '@voxlead/shared-types';
import { zonedParts, zonedToUtc } from './time.js';

type Row = Record<string, any>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

export function toCalendar(r: Row): CalendarDTO {
  return {
    id: r.id,
    name: r.name,
    owner: r.owner_user_id ? { id: r.owner_user_id, name: r.owner_name ?? null, email: r.owner_email ?? '' } : null,
    timezone: r.timezone,
    workingHours: r.working_hours as WorkingHours,
    slotMinutes: r.slot_minutes,
    bufferMinutes: r.buffer_minutes,
    active: r.active,
  };
}

export const APPOINTMENT_SELECT = `
  select a.*, c.name as calendar_name, ct.first_name, ct.last_name, ct.email as contact_email, ct.phone as contact_phone
    from public.appointments a join public.calendars c on c.id = a.calendar_id
    left join public.contacts ct on ct.id = a.contact_id`;

export function toAppointment(r: Row): AppointmentDTO {
  const name = [r.first_name, r.last_name].filter(Boolean).join(' ') || r.contact_email || r.contact_phone || 'Lead';
  return {
    id: r.id,
    calendarId: r.calendar_id,
    calendarName: r.calendar_name,
    lead: r.lead_id ? { id: r.lead_id, name } : null,
    title: r.title,
    notes: r.notes,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    status: r.status,
    source: r.source,
    rescheduledFrom: r.rescheduled_from,
    cancelReason: r.cancel_reason,
    createdAt: iso(r.created_at)!,
  };
}

/** Free slots on a local date (calendar timezone), excluding past times and booked/buffered ranges. */
export async function freeSlots(tx: Queryable, cal: Row, date: string, durationMinutes?: number, now = new Date()): Promise<Array<{ startsAt: string; endsAt: string }>> {
  const duration = durationMinutes ?? cal.slot_minutes;
  const isoDay = zonedParts(zonedToUtc(date, '12:00', cal.timezone), cal.timezone).isoDay;
  const ranges = ((cal.working_hours ?? {})[String(isoDay)] ?? []) as Array<[string, string]>;
  const dayStart = zonedToUtc(date, '00:00', cal.timezone);
  const busy = (
    await tx.query<{ s: Date; e: Date }>(
      `select starts_at - make_interval(mins => $3) as s, ends_at + make_interval(mins => $3) as e from public.appointments
        where calendar_id = $1 and status = 'confirmed' and starts_at < $2::timestamptz + interval '1 day' and ends_at > $2::timestamptz`,
      [cal.id, dayStart, cal.buffer_minutes],
    )
  ).rows.map((b) => [new Date(b.s).getTime(), new Date(b.e).getTime()] as const);
  const slots: Array<{ startsAt: string; endsAt: string }> = [];
  for (const [from, to] of ranges) {
    let t = zonedToUtc(date, from, cal.timezone).getTime();
    const end = zonedToUtc(date, to, cal.timezone).getTime();
    while (t + duration * 60_000 <= end) {
      const e = t + duration * 60_000;
      if (t > now.getTime() && !busy.some(([bs, be]) => t < be && e > bs)) slots.push({ startsAt: new Date(t).toISOString(), endsAt: new Date(e).toISOString() });
      t += cal.slot_minutes * 60_000;
    }
  }
  return slots;
}

/** Reserves and inserts a confirmed appointment, plus a reminder task for the calendar owner. */
export async function bookAppointment(
  tx: Queryable,
  orgId: string,
  input: { calendarId: string; leadId?: string | null; title: string; notes?: string | null; startsAt: Date; durationMinutes?: number; source: 'manual' | 'ai_call' | 'workflow'; createdBy: string | null; rescheduledFrom?: string | null; ignoreId?: string | null },
): Promise<string> {
  const cal = (await tx.query<Row>(`select * from public.calendars where id = $1 and organization_id = $2`, [input.calendarId, orgId])).rows[0];
  if (!cal) throw Object.assign(new Error('CALENDAR_NOT_FOUND'), { code: 'VX404', message: 'CALENDAR_NOT_FOUND' });
  const ends = new Date(input.startsAt.getTime() + (input.durationMinutes ?? cal.slot_minutes) * 60_000);
  await tx.query(`select app.reserve_appointment_slot($1, $2, $3, $4)`, [cal.id, input.startsAt, ends, input.ignoreId ?? null]);
  const contactId = input.leadId ? ((await tx.query<{ contact_id: string }>(`select contact_id from public.leads where id = $1 and organization_id = $2 and deleted_at is null`, [input.leadId, orgId])).rows[0]?.contact_id ?? null) : null;
  const { rows } = await tx.query<{ id: string }>(
    `insert into public.appointments (organization_id, calendar_id, lead_id, contact_id, title, notes, starts_at, ends_at, status, source, rescheduled_from, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', $9, $10, $11) returning id`,
    [orgId, cal.id, contactId ? input.leadId : null, contactId, input.title, input.notes ?? null, input.startsAt, ends, input.source, input.rescheduledFrom ?? null, input.createdBy],
  );
  // Reminder for the calendar owner one hour before (customer reminders by WhatsApp/SMS arrive in Phase 8).
  if (cal.owner_user_id) {
    await tx.query(
      `insert into public.tasks (organization_id, lead_id, title, task_type, priority, due_at, assigned_to, created_by)
       values ($1, $2, $3, 'meeting', 'high', $4, $5, $6)`,
      [orgId, contactId ? input.leadId : null, `Appointment: ${input.title}`.slice(0, 200), new Date(input.startsAt.getTime() - 3_600_000), cal.owner_user_id, input.createdBy],
    );
  }
  if (input.leadId && contactId) {
    await tx.query(`insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata) values ($1, $2, $3, $4, 'appointment.booked', $5::jsonb)`, [
      orgId,
      input.leadId,
      contactId,
      input.createdBy,
      JSON.stringify({ appointment_id: rows[0]!.id, starts_at: input.startsAt.toISOString(), calendar: cal.name, rescheduled_from: input.rescheduledFrom ?? null }),
    ]);
  }
  return rows[0]!.id;
}

/** First free slot at least `minHoursAhead` from now within the next 14 days. */
export async function firstFreeSlot(tx: Queryable, cal: Row, minHoursAhead: number, durationMinutes?: number): Promise<Date | null> {
  const earliest = new Date(Date.now() + minHoursAhead * 3_600_000);
  for (let d = 0; d < 14; d++) {
    const date = zonedParts(new Date(earliest.getTime() + d * 86_400_000), cal.timezone).date;
    const slot = (await freeSlots(tx, cal, date, durationMinutes, earliest))[0];
    if (slot) return new Date(slot.startsAt);
  }
  return null;
}
