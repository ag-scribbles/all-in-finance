// Finds the statement line that belongs to something typed by hand, so it counts once.
import { createHash } from 'node:crypto';

export type Item = { row: number; day: number; what: string; type: string; category: string; account: string; amount: number; currency: string; usd: number };
export type Line = Item & { id: string };
export type Fit = { certain: boolean; why: string; score: number };

const DAYS = 4, LATE = 10, TIPS = ['Eating out', 'Food delivery'];

/** Money in only matches money in. Card payments and transfers only match each other. */
export const side = (type: string): string => ({ Income: 'in', 'Money back': 'in', Spending: 'out', 'Loan payment': 'out', 'Not counted': 'moved' })[type] ?? '';

const words = (text: string): string[] => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);

/** Remembers an answer. It changes when the typed entry changes, so then the app looks again. */
export const pairKey = (typed: Item, id: string): string => `${id}~${createHash('sha1').update([typed.day, typed.what, typed.amount.toFixed(2), typed.currency].join('|')).digest('hex').slice(0, 8)}`;

/** How well a typed entry fits a statement line, or null. Only a certain fit is joined without asking. */
export function fit(typed: Item, line: Item): Fit | null {
  if (!side(typed.type) || side(typed.type) !== side(line.type) || !(typed.amount > 0) || !(line.amount > 0)) return null;
  const days = line.day - typed.day, away = Math.abs(days), otherAccount = !!typed.account && !!line.account && typed.account !== line.account, sameAccount = !!typed.account && !otherAccount;
  const score = (kind: number) => kind * 1000 + (otherAccount ? 100 : sameAccount ? 0 : 50) + away;
  if (typed.currency === line.currency && Math.abs(typed.amount - line.amount) < 0.005) {
    if (away > LATE) return null;
    return { certain: away <= DAYS && !otherAccount, why: away > DAYS ? `The amount is the same, ${away} days apart.` : otherAccount ? 'The amount is the same, on another account.' : 'The amount and the date fit.', score: score(0) };
  }
  if (days < -DAYS || days > 7) return null;
  const heard = words(line.what), alike = typed.category === line.category || sameAccount || words(typed.what).some((w) => heard.includes(w));
  const near = (a: number, b: number, share: number) => Math.abs(a - b) <= a * share;
  if (typed.currency !== line.currency) return near(typed.usd, line.usd, alike ? 0.06 : away <= 2 ? 0.03 : 0) ? { certain: false, why: 'The bank charged it in the other currency.', score: score(2) } : null;
  if (!alike && away > 2) return null;
  // Rounded by hand: up to 5% away, or up to a dollar on small amounts.
  if (near(typed.amount, line.amount, Math.max(0.05, Math.min(0.2, 1 / (typed.usd || 1))))) return { certain: false, why: 'The amounts are close.', score: score(1) };
  if (alike && line.amount > typed.amount && line.amount <= typed.amount * 1.3 && [typed.category, line.category].some((c) => TIPS.includes(c))) return { certain: false, why: 'The bank charged a little more, maybe with the tip.', score: score(3) };
  return null;
}

/** One line for each typed entry at most, best fits first. Two real purchases need two lines. */
export function pairs<T extends Item, L extends Line>(typed: T[], lines: L[], different: Set<string>, wanted: (f: Fit) => boolean): { typed: T; line: L; fit: Fit }[] {
  const all = typed.flatMap((t) => lines.flatMap((line) => { const f = fit(t, line); return f && wanted(f) && !different.has(pairKey(t, line.id)) ? [{ typed: t, line, fit: f }] : []; }));
  all.sort((a, b) => a.fit.score - b.fit.score || a.typed.row - b.typed.row || a.line.row - b.line.row);
  const used = new Set<unknown>();
  return all.filter((p) => !used.has(p.typed) && !used.has(p.line) && used.add(p.typed) && used.add(p.line));
}
