// Period + reset arithmetic for the admin Analytics tab. Pure, so it can be
// checked without a database.
//
// Clicks are counted from whichever is later: the start of the selected
// period, or the latest "Reset Total Klik" (click_resets). A reset older than
// the period start therefore changes nothing for that period.

export const PERIODS = ["1d", "7d", "30d", "all"] as const;
export type Period = (typeof PERIODS)[number];

export function isPeriod(value: unknown): value is Period {
  return typeof value === "string" && (PERIODS as readonly string[]).includes(value);
}

const PERIOD_DAYS: Record<Exclude<Period, "all">, number> = { "1d": 1, "7d": 7, "30d": 30 };

/** Start of the period, or null for "all". Same calendar-day arithmetic the
 *  route has always used. */
export function getPeriodStart(period: Period, now: Date = new Date()): Date | null {
  if (period === "all") return null;
  const start = new Date(now);
  start.setDate(start.getDate() - PERIOD_DAYS[period]);
  return start;
}

/** Where click counting starts: the later of the two, null = from the first click. */
export function effectiveClickStart(periodStart: Date | null, resetAt: Date | null): Date | null {
  if (!periodStart) return resetAt;
  if (!resetAt) return periodStart;
  return resetAt.getTime() > periodStart.getTime() ? resetAt : periodStart;
}
