/** Timezone helpers without external libraries (Intl only). */

/** Local date/time parts of an instant in a timezone. */
export function zonedParts(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const isoDay = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday as string] ?? 1;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, isoDay };
}

/** The UTC instant for a wall-clock date + time in a timezone (DST-safe for normal times). */
export function zonedToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // Offset = (wall clock shown in tz for `guess`) - guess; apply twice to settle across DST edges.
  let ts = guess;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(ts), timeZone);
    const [py, pm, pd] = p.date.split('-').map(Number) as [number, number, number];
    const [ph, pmin] = p.time.split(':').map(Number) as [number, number];
    const shown = Date.UTC(py, pm - 1, pd, ph, pmin);
    ts = guess - (shown - ts);
  }
  return new Date(ts);
}

/** Is `at` inside the daily window (HH:MM–HH:MM, local) on an allowed ISO weekday? */
export function inWindow(at: Date, timeZone: string, start: string, end: string, days: number[]): boolean {
  const p = zonedParts(at, timeZone);
  return days.includes(p.isoDay) && p.time >= start.slice(0, 5) && p.time < end.slice(0, 5);
}
