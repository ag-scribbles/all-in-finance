// When each account has a new statement, from the closing dates of the ones already read.
import type { BankMonths } from '../src/import.ts';
import { addDays, monthsLater } from '../src/text.ts';

export type Covered = { account: string; through: string; bank?: BankMonths | null };
/** What each bank account had. One statement without a balance leaves the total unknown, so then there is none. */
export const banksOf = (covered: Covered[]) => (covered.some((c) => c.bank === null) ? [] : covered.flatMap(({ account, through, bank }) => (bank ? [{ account, through, ...bank }] : [])));
export type Due = { account: string; closes: string; from: string; missing: number };

/** Banks need a day or two to publish a statement after it closes. */
const PUBLISHED = 2;

/** The next statement of each account, soonest first. `from` is the day it should be online, and `missing` counts those that are. */
export function statementsDue(covered: Covered[], today: string): Due[] {
  return covered.map(({ account, through }) => {
    let missing = 0;
    while (missing < 24 && addDays(monthsLater(through, missing + 1), PUBLISHED) <= today) missing++;
    const closes = monthsLater(through, 1);
    return { account, closes, from: addDays(closes, PUBLISHED), missing };
  }).sort((a, b) => a.closes.localeCompare(b.closes) || a.account.localeCompare(b.account));
}
