// Recognize subscription usage-limit messages and work out when the limit resets.
//
// Claude Code reports limits in a few shapes over time:
//   "Claude AI usage limit reached|1767225600"           (epoch seconds)
//   "You've hit your limit · resets 3pm (Europe/London)"
//   "5-hour limit reached ∙ resets 3:30am"
//   "Weekly limit reached ∙ resets Oct 9, 3pm (America/New_York)"
// The structured rate_limit_event (resetsAt epoch seconds) is preferred when present.

export const USAGE_LIMIT_PATTERN =
  /usage limit reached|hit your (?:usage )?limit|limit reached\s*[∙·•|-]\s*resets|(?:5-hour|weekly|opus|sonnet) limit reached|out of extra usage/i;

export function looksLikeUsageLimit(text: string): boolean {
  return USAGE_LIMIT_PATTERN.test(text);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Offset (ms) of `timeZone` from UTC at instant `utcMs`. */
function tzOffsetMs(utcMs: number, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Convert a wall-clock time in `timeZone` to a UTC Date. */
export function zonedTimeToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(y, mo, d, h, mi);
  let ts = guess - tzOffsetMs(guess, timeZone);
  ts = guess - tzOffsetMs(ts, timeZone); // second pass handles DST edges
  return new Date(ts);
}

function wallClock(now: Date, timeZone: string): { y: number; mo: number; d: number } {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month) - 1, d: Number(p.day) };
}

function validTimeZone(tz: string | undefined): string {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!tz) return local;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return local;
  }
}

/** Best-effort parse of the reset time out of a usage-limit message. */
export function parseResetTime(text: string, now: Date = new Date()): Date | undefined {
  const epoch = /\|\s*(\d{9,13})\b/.exec(text);
  if (epoch) {
    const n = Number(epoch[1]);
    return new Date(n > 1e12 ? n : n * 1000);
  }

  const m =
    /resets?\s+(?:at\s+|on\s+)?(?:([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([^)]+)\))?/i.exec(
      text,
    );
  if (!m) return undefined;
  const [, monthName, dayStr, hourStr, minStr, ampm, tzRaw] = m;
  const tz = validTimeZone(tzRaw?.trim());
  let hour = Number(hourStr);
  const minute = minStr ? Number(minStr) : 0;
  if (ampm) {
    const pm = ampm.toLowerCase().startsWith('p');
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
  }
  if (hour > 23 || minute > 59) return undefined;

  const today = wallClock(now, tz);
  if (monthName) {
    const mo = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
    if (mo === -1) return undefined;
    let candidate = zonedTimeToUtc(today.y, mo, Number(dayStr), hour, minute, tz);
    if (candidate.getTime() < now.getTime() - 86_400_000) {
      candidate = zonedTimeToUtc(today.y + 1, mo, Number(dayStr), hour, minute, tz);
    }
    return candidate;
  }
  let candidate = zonedTimeToUtc(today.y, today.mo, today.d, hour, minute, tz);
  if (candidate.getTime() <= now.getTime()) {
    candidate = new Date(candidate.getTime() + 86_400_000);
  }
  return candidate;
}
