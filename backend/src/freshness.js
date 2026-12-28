/**
 * When a price or a rate counts as current (docs/spec.md, "עדכניות מחיר ושער").
 * Whatever cannot be verified is not current.
 */
const DAY = 86_400_000;

/** The only sources whose rows the site uses. A row without fetched_at was not read from a source. */
export const PRICE_SOURCE = 'Alpha Vantage';
export const FX_SOURCE = 'בנק ישראל';
export const realRows = (rows, source) => rows.filter((r) => r.source === source && r.fetched_at);

// Days without trading in the US. A year that is not listed cannot be verified: add it before it starts.
const US_HOLIDAYS = {
  2026: ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'],
  2027: ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24']
};

const formats = {};
function localTime(time, timeZone) {
  formats[timeZone] ??= new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const p = Object.fromEntries(formats[timeZone].formatToParts(time).map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, clock: `${p.hour}:${p.minute}` };
}

const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - DAY).toISOString().slice(0, 10);

/** The moment the US market closed on `date`: 16:00 in New York, winter or summer time. */
export function usClose(date) {
  const winter = Date.parse(`${date}T21:00:00Z`);
  const hour = localTime(winter, 'America/New_York').clock;
  return new Date(hour === '16:00' ? winter : winter - 3_600_000).toISOString();
}

export const usDate = (time) => localTime(time, 'America/New_York').date;

/** The date of the last US session that already closed, or null when the calendar does not cover it. */
export function lastUsSession(now) {
  let { date, clock } = localTime(now, 'America/New_York');
  if (clock < '16:00') date = dayBefore(date);
  for (;;) {
    const holidays = US_HOLIDAYS[date.slice(0, 4)];
    if (!holidays) return null;
    if (weekday(date) % 6 && !holidays.includes(date.slice(5))) return date;
    date = dayBefore(date);
  }
}

/** Is this the closing price of the last session? There is no price source for Israel yet (task #17). */
export function isCurrentClose(asOf, market, now) {
  const session = market === 'US' ? lastUsSession(now) : null;
  return session !== null && usDate(Date.parse(asOf)) >= session;
}

/**
 * Is this the latest representative rate? The Bank of Israel publishes on weekdays in the afternoon.
 * A rate is current when it is from the last weekday whose 15:00 passed, or when the bank still gave it
 * after 16:30 of that day (a holiday without a new rate).
 */
export function isCurrentRate(row, now) {
  let { date, clock } = localTime(now, 'Asia/Jerusalem');
  if (clock < '15:00') date = dayBefore(date);
  while (!(weekday(date) % 6)) date = dayBefore(date);
  if (localTime(Date.parse(row.as_of), 'Asia/Jerusalem').date >= date) return true;
  const confirmed = localTime(Date.parse(row.fetched_at), 'Asia/Jerusalem');
  return `${confirmed.date} ${confirmed.clock}` >= `${date} 16:30`;
}
