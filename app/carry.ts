// What is left at the end of each week. It first covers the lowest day of the cash forecast, and the rest moves to the next week.
// The forecast assumes that the whole weekly amount is spent. Money saved before the last bank balance is already in that balance,
// so it must not be counted again.

/** What was true when a week closed. `low` is the lowest cash ahead, `balance` the day of the bank balance behind it. Days are Excel day numbers. */
export type Closed = { week: number; limit: number; low: number; balance: number };
export type Weeks = { start: number; closed: Closed[] };
type Now = { monday: number; limit: number; low: number; balance: number };

export const readWeeks = (text: string): Weeks | null => {
  const [start, ...rest] = text.split(' ').filter(Boolean).map((x) => x.split('/').map(Number));
  return start ? { start: start[0]!, closed: rest.map(([week, limit, low, balance]) => ({ week: week!, limit: limit!, low: low!, balance: balance! })) } : null;
};
export const writeWeeks = ({ start, closed }: Weeks): string => [String(start), ...closed.map((c) => [c.week, c.limit.toFixed(2), c.low.toFixed(2), c.balance].join('/'))].join(' ');

/** Adds the weeks that ended since the last time. */
export function closeWeeks(weeks: Weeks | null, today: number, now: Now): Weeks {
  // A week that began before this feature may miss spending, so the first one is the next full week.
  const { start, closed } = weeks ?? { start: today === now.monday ? today : now.monday + 7, closed: [] };
  const known = new Map(closed.map((c) => [c.week, c])), all: Closed[] = [];
  for (let week = start; week < now.monday; week += 7) all.push(known.get(week) ?? { week, limit: now.limit, low: now.low, balance: now.balance });
  return { start, closed: all };
}

/** Moves money from the carried amount to the low day. `ahead` is what was saved and is not in the bank balance yet. */
function split(carry: number, ahead: number, low: number): { carry: number; covers: number } {
  // The carried money will be spent, so the forecast cannot count on it.
  const missing = Math.max(0, -(low + ahead - carry)), covers = Math.max(0, Math.min(carry, missing));
  return { carry: carry - covers, covers };
}

export function carryOver(weeks: Weeks, spent: (from: number, before: number) => number, now: Now) {
  const all = [...weeks.closed.map((c) => ({ week: c.week, limit: c.limit })), ...(now.monday >= weeks.start ? [{ week: now.monday, limit: now.limit }] : [])];
  /** Saved from the first week until a day, not including that day. */
  const saved = (before: number) => all.reduce((sum, w) => (before <= w.week ? sum : sum + (w.limit * Math.min(7, before - w.week)) / 7 - spent(w.week, Math.min(before, w.week + 7))), 0);
  let carry = 0, covered = 0, last: { left: number; covers: number } | null = null;
  for (const c of weeks.closed) {
    const left = c.limit - spent(c.week, c.week + 7), next = split(carry + left, saved(c.week + 7) - saved(c.balance), c.low);
    carry = next.carry; covered += next.covers; last = { left, covers: next.covers };
  }
  if (now.monday < weeks.start) return { carry, covered, last, next: null };
  // Where the money goes if nothing more is spent this week.
  const next = split(carry + now.limit - spent(now.monday, now.monday + 7), saved(now.monday + 7) - saved(now.balance), now.low);
  return { carry, covered, last, next };
}
