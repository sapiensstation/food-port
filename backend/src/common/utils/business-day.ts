/**
 * Business-day helpers for the food court's own time zone.
 *
 * Token dates and report boundaries used to be derived from
 * `new Date().toISOString().slice(0, 10)` — UTC. In Oklahoma the UTC day rolls over at
 * 18:00 or 19:00 local, so the evening service restarted token numbering at #1 against
 * the morning's numbers and `by-token` lookups landed on the wrong order.
 */

/** The food court's IANA time zone. Overridable with FOOD_COURT_TIMEZONE. */
export function businessTimezone(): string {
  return process.env.FOOD_COURT_TIMEZONE ?? 'America/Chicago';
}

/**
 * The calendar date in the food court's time zone, as YYYY-MM-DD.
 * `en-CA` formats as ISO, which is what `token_date` stores.
 */
export function businessDate(at: Date = new Date(), timeZone = businessTimezone()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/**
 * The UTC instants bounding a local calendar date, as a half-open range
 * [start, end) — the form Prisma filters want for `created_at`.
 */
export function businessDayRange(
  date: string,
  timeZone = businessTimezone(),
): { start: Date; end: Date } {
  const start = zonedDateToUtc(date, timeZone);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  // Re-derive the end from the next calendar date so a DST transition (a 23- or 25-hour
  // day) does not shift the boundary.
  const [y, m, d] = date.split('-').map(Number);
  const nextLocal = new Date(Date.UTC(y, m - 1, d + 1));
  const nextDate = `${nextLocal.getUTCFullYear()}-${String(nextLocal.getUTCMonth() + 1).padStart(2, '0')}-${String(nextLocal.getUTCDate()).padStart(2, '0')}`;
  const exactEnd = zonedDateToUtc(nextDate, timeZone);
  return { start, end: Number.isNaN(exactEnd.getTime()) ? end : exactEnd };
}

/** Midnight of a local calendar date, as the equivalent UTC instant. */
function zonedDateToUtc(date: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  // Start from the naive UTC instant, then correct by that zone's offset at that moment.
  const naive = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offset = zoneOffsetMs(new Date(naive), timeZone);
  return new Date(naive - offset);
}

/** How far ahead of UTC the zone is at a given instant, in milliseconds. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    // Intl renders midnight as hour 24 in some environments.
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return asUtc - at.getTime();
}
