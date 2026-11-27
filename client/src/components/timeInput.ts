// Times typed by hand ("13:30", "1330", "9") and the arithmetic around them:
// the suggestions under a time field, and how an event's end follows its
// start. Pure: no DOM, and no Date in the local zone (days are counted in UTC,
// so a daylight-saving night never moves anything by an hour).

const DAY = 24 * 60;
const DAY_MS = 86_400_000;

const pad = (n: number) => String(n).padStart(2, '0');

/** "HH:mm" → minutes since midnight; null for anything else. */
export function toMinutes(time: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((time ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** Minutes since midnight → "HH:mm". Wraps around the day (1470 → "00:30", -30 → "23:30"). */
export function fromMinutes(minutes: number): string {
  const inDay = ((Math.round(minutes) % DAY) + DAY) % DAY;
  return `${pad(Math.floor(inDay / 60))}:${pad(inDay % 60)}`;
}

/**
 * What a person typed, as "HH:mm", or null when it is not a time.
 *
 *   "13:30" "13.30" "13,30" "13 30" "13h30"  → 13:30   (any of : . , ; h or a space)
 *   "1330" → 13:30, "930" → 09:30                      (the last two digits are minutes)
 *   "9" → 09:00, "13" → 13:00, "13:" → 13:00           (hours alone)
 *   "9:5" → 09:05                                      (minutes as written, not 9:50)
 *   "13 h", "13.30 hod."                               (a trailing unit is ignored)
 *
 * Hours over 23 or minutes over 59 are not a time ("24:00", "175").
 */
export function parseTimeInput(text: string): string | null {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/\s*(?:hodin|hod\.?|h)$/, '')
    .trim();
  if (!cleaned) return null;

  let hours: number;
  let minutes: number;
  if (/^\d{1,4}$/.test(cleaned)) {
    if (cleaned.length <= 2) {
      hours = Number(cleaned);
      minutes = 0;
    } else {
      hours = Number(cleaned.slice(0, -2));
      minutes = Number(cleaned.slice(-2));
    }
  } else {
    const parts = /^(\d{1,2})\s*[:.,;h\s]\s*(\d{0,2})$/.exec(cleaned);
    if (!parts) return null;
    hours = Number(parts[1]);
    minutes = parts[2] ? Number(parts[2]) : 0;
  }
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

/**
 * One press of an arrow key. Hours move by a whole hour and keep their
 * minutes. Minutes move to the next quarter hour, not by fifteen from an odd
 * minute: 13:07 goes to 13:15 or back to 13:00. Wraps around midnight.
 */
export function stepTime(time: string, direction: 1 | -1, part: 'hours' | 'minutes', step = 15): string {
  const now = toMinutes(time) ?? 0;
  if (part === 'hours') return fromMinutes(now + direction * 60);
  const next = direction > 0 ? Math.floor(now / step) * step + step : Math.ceil(now / step) * step - step;
  return fromMinutes(next);
}

export interface TimeOption {
  /** "HH:mm" */
  value: string;
  minutes: number;
  /** Minutes since the start the list is counted from; null for a plain list. */
  duration: number | null;
}

export interface TimeOptionsConfig {
  /**
   * "HH:mm" of the start, for an end field: the list then begins a quarter of
   * an hour after it (15, 30, 45 minutes, then every half hour) and each
   * option carries its duration.
   */
  from?: string | null;
  /** With `from`: go on past midnight (to 23.5 hours) instead of stopping at the end of the day. */
  pastMidnight?: boolean;
  /** Minutes between the options of a plain list. */
  step?: number;
}

/** The suggestions under a time field. */
export function timeOptions({ from, pastMidnight = false, step = 15 }: TimeOptionsConfig = {}): TimeOption[] {
  const start = toMinutes(from);
  const options: TimeOption[] = [];
  if (start == null) {
    for (let minutes = 0; minutes < DAY; minutes += step) {
      options.push({ value: fromMinutes(minutes), minutes, duration: null });
    }
    return options;
  }
  const durations = [15, 30, 45];
  for (let duration = 60; duration < DAY; duration += 30) durations.push(duration);
  for (const duration of durations) {
    const at = start + duration;
    if (at >= DAY && !pastMidnight) break;
    options.push({ value: fromMinutes(at), minutes: at % DAY, duration });
  }
  return options;
}

/** The option nearest to a time (around the clock), to scroll the list to; -1 without one. */
export function closestOptionIndex(options: TimeOption[], time: string): number {
  const target = toMinutes(time);
  if (target == null) return -1;
  let best = -1;
  let bestGap = Infinity;
  options.forEach((option, index) => {
    const apart = Math.abs(option.minutes - target);
    const gap = Math.min(apart, DAY - apart);
    if (gap < bestGap) {
      best = index;
      bestGap = gap;
    }
  });
  return best;
}

// Between a number and its unit, so "1 h" never breaks across two lines.
const NBSP = String.fromCharCode(160);

/** 45 → "45 min", 60 → "1 h", 90 → "1,5 h", 75 → "1 h 15 min" (Czech, non-breaking spaces). */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}${NBSP}min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return `${hours}${NBSP}h`;
  if (rest === 30) return `${hours},5${NBSP}h`;
  return `${hours}${NBSP}h ${rest}${NBSP}min`;
}

// --- A start and an end -----------------------------------------------------

const dayNumber = (date: string): number | null => {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(ms) ? null : Math.round(ms / DAY_MS);
};

/** "YYYY-MM-DD" moved by whole days. */
export function addDays(date: string, days: number): string {
  const day = dayNumber(date);
  if (day == null) return date;
  return new Date((day + days) * DAY_MS).toISOString().slice(0, 10);
}

/** Dates are "YYYY-MM-DD", times "HH:mm", as the calendar form holds them. */
export interface TimeRange {
  startDate: string;
  startTime: string;
  /** Empty = the start's day. */
  endDate: string;
  /** Empty = no end. */
  endTime: string;
}

/** Minutes from the start to the end (negative when the end is earlier); null when either is missing. */
export function rangeMinutes({ startDate, startTime, endDate, endTime }: TimeRange): number | null {
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  const startDay = dayNumber(startDate);
  const endDay = dayNumber(endDate || startDate);
  if (start == null || end == null || startDay == null || endDay == null) return null;
  return (endDay - startDay) * DAY + end - start;
}

/**
 * The end after the start time changed. An event shorter than a day keeps its
 * length: the end moves by the same amount, onto the next day when that takes
 * it past midnight (and back again). No end, an end before the start, or an
 * event of a day or more: the end stays where it is.
 */
export function endAfterStartChange(range: TimeRange, startTime: string): { endDate: string; endTime: string } {
  const unchanged = { endDate: range.endDate, endTime: range.endTime };
  const length = rangeMinutes(range);
  const before = toMinutes(range.startTime);
  const after = toMinutes(startTime);
  const end = toMinutes(range.endTime);
  if (length == null || length < 0 || length >= DAY || before == null || after == null || end == null) {
    return unchanged;
  }
  const moved = end + after - before;
  return {
    endDate: addDays(range.endDate || range.startDate, Math.floor(moved / DAY)),
    endTime: fromMinutes(moved),
  };
}

/**
 * The end's day after its time was set (the form has no end-date field).
 * A time at or after the start is on the start's day. An earlier one is the
 * next day only for an event that already ran past midnight; otherwise it
 * stays on the start's day, an end before the start, for the form to report.
 * An event of a day or more keeps its end day.
 */
export function endAfterEndChange(range: TimeRange, endTime: string): { endDate: string; endTime: string } {
  const { startDate } = range;
  const endDate = range.endDate || startDate;
  const start = toMinutes(range.startTime);
  const end = toMinutes(endTime);
  if (!startDate || start == null || end == null) return { endDate, endTime };
  const length = rangeMinutes(range);
  if (length != null && length >= DAY) return { endDate, endTime };
  if (end >= start) return { endDate: startDate, endTime };
  return { endDate: endDate > startDate ? addDays(startDate, 1) : startDate, endTime };
}
