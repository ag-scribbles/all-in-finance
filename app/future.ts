// Month by month projections: your plan, a better and a worse case. The plan of this year comes from the workbook, day by day, and the
// years after it repeat. What the person changed is kept as text in Lists!N2 of the workbook, so undo and backups cover it.

import type { Every } from './setup.ts';
import { dayIn, PAY } from './setup.ts';

/** What a case changes. `living`, `bonus` and `stock` are parts of the plan (1 is the plan), `fx` moves pesos per dollar, `growth` is a year above inflation. */
export type Case = { living: number; bonus: number; stock: number; fx: number; growth: number };
/** `cost` is the monthly cost behind the emergency fund, when the person typed one. `invest` is the most to invest each month, in dollars, or null for all there is room for. */
export type Wishes = { months: number; cost: number | null; invest: number | null; best: Case; worst: Case };
export const WISHES: Wishes = {
  months: 6, cost: null, invest: null,
  best: { living: 0.9, bonus: 2, stock: 1.2, fx: 0.05, growth: 0.07 },
  worst: { living: 1.25, bonus: 0, stock: 0.75, fx: -0.08, growth: 0.01 },
};
export const readWishes = (text: string): Wishes => {
  const saved = (text ? JSON.parse(text) : {}) as Partial<Wishes>;
  return { ...WISHES, ...saved, best: { ...WISHES.best, ...saved.best }, worst: { ...WISHES.worst, ...saved.worst } };
};

type Money = { amount: number; currency: string };
export type Item = Money & { date: string; what: string; kind: 'Income' | 'Bill' | 'Debt payment'; done: boolean };
/** `months` has the twelve months of the plan: the balance each one starts with, its interest and its payment. */
export type Debt = { name: string; kind: string; currency: string; rate: number; day: number; months: { start: number; interest: number; plan: number | 'all'; pays: number }[] };
export type Asset = { currency: string; growth: number; each: number; retirement: boolean; investment: boolean; now: number; months: number[]; /** Paydays that add nothing. */ skip?: string[] };
export type Facts = {
  year: number; from: string; cash: number; fx: number; monthly: string[]; pay: Every; living: Money; items: Item[]; debts: Debt[]; assets: Asset[];
  retire: { age: number; at: number; have: number; need: number; goingIn: number; growth: number };
};

const YEARS = 5;
const DAY = 864e5;
const AHEAD = 45; // Days to look ahead before paying a card more than its minimum.
const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
const time = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const at = (year: number, month: number, day: number): string => iso(Date.UTC(year, month, Math.min(day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())));

/** Everything with a date that does not depend on the balances: paychecks, other income and bills, for all the years. */
function calendar(f: Facts, c: Case): { date: string; usd: number; income: boolean; pay: boolean }[] {
  const usd = (m: Money) => (m.currency === 'MXN' ? m.amount / (f.fx * (1 + c.fx)) : m.amount);
  const part = (x: Item) => (x.kind !== 'Income' ? 1 : /bonus|aguinaldo/i.test(x.what) ? c.bonus : /stock|acciones|\brsus?\b/i.test(x.what) ? c.stock : 1);
  const list = f.items.filter((x) => x.kind !== 'Debt payment'), out = list.filter((x) => !x.done && x.date >= f.from).map((x) => ({ date: x.date, usd: usd(x) * part(x), income: x.kind === 'Income', pay: x.what === 'Paycheck' }));
  const times = Map.groupBy(list, (x) => `${x.kind}/${x.what}`), pay = list.filter((x) => x.what === 'Paycheck').at(-1), end = at(f.year + YEARS, 0, 1);
  const steady = f.pay === 'week' || f.pay === '2weeks', step = PAY[f.pay].days;
  if (pay && steady) for (let t = time(pay.date) + step * DAY; iso(t) < end; t += step * DAY) out.push({ date: iso(t), usd: usd(pay), income: true, pay: true });
  /** Every month of the years after this one. */
  const later = (days: number[], x: Item, isPay: boolean) => { for (let m = 12; m < YEARS * 12; m++) for (const d of days) out.push({ date: dayIn(f.year, m, d), usd: usd(x), income: x.kind === 'Income', pay: isPay }); };
  // The end of a short month stands for the last day, so the latest day seen is the right one.
  const days = (what: string) => list.filter((x) => x.what === what).map((x) => Number(x.date.slice(8))), top = (l: number[]) => Math.max(...l);
  if (pay && !steady) { const seen = days('Paycheck'), middle = seen.filter((d) => d <= top(seen) - 8); later(middle.length ? [top(middle), top(seen)] : [top(seen)], pay, true); }
  for (const what of f.monthly) { const last = list.findLast((x) => x.what === what); if (last) later([top(days(what))], last, false); }
  // A bill that comes once is not repeated. A bonus or a stock sale is. Shares that vest are not, because the next ones may be fewer.
  for (const x of list.filter((x) => x.what !== 'Paycheck' && !f.monthly.includes(x.what) && x.date.startsWith(String(f.year)) && ((x.kind === 'Income' && !/\brsus?\b/i.test(x.what)) || times.get(`${x.kind}/${x.what}`)!.length >= 10))) {
    for (let y = 1; y < YEARS; y++) out.push({ date: at(f.year + y, Number(x.date.slice(5, 7)) - 1, Number(x.date.slice(8))), usd: usd(x) * part(x), income: x.kind === 'Income', pay: false });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || Number(b.income) - Number(a.income));
}

/** `invested` is what the investments are worth: the ones the person has and the new ones. `room` is what could be invested that month. */
export type Point = { date: string; cash: number; invested: number; added: number; room: number; cards: number; loans: number; worth: number };

/** One case. `early` is for asking what would happen if that much a month went to investments before the emergency fund is full. */
function follow(f: Facts, c: Case, w: Wishes, target: number, cost: number, early: number) {
  const fx = f.fx * (1 + c.fx), usd = (amount: number, currency: string) => (currency === 'MXN' ? amount / fx : amount);
  const living = (usd(f.living.amount, f.living.currency) * c.living * 12) / 365, fixed = calendar(f, c), first = `${f.year}-01-01`;
  const month0 = f.from < first ? 0 : (Number(f.from.slice(0, 4)) - f.year) * 12 + Number(f.from.slice(5, 7)) - 1;
  const debts = f.debts.map((d) => ({ ...d, left: d.months[Math.min(month0, 11)]!.start, clear: false }));
  const assets = f.assets.map((a) => ({ ...a, value: usd(a.now, a.currency), sold: a.months.some((v, i) => i > 0 && v < a.months[i - 1]! * 0.99 && a.each > 0) }));
  /** What the plan pays to a debt in a month, before looking at the cash. */
  const wanted = (d: (typeof debts)[number], m: number): number => {
    const plan = d.months[Math.min(m, 11)]!.plan;
    if (plan === 'all' || d.clear || (m > 11 && d.kind === 'Card')) return d.left;
    return Math.min(plan, d.left);
  };
  /** The least a card with interest accepts: the month's interest and 1.5% of the balance. The rest have to be paid as planned. */
  const least = (d: (typeof debts)[number], m: number): number => (d.kind === 'Card' && d.rate > 0 ? Math.min(wanted(d, m), d.left * (d.rate / 12 + 0.015)) : wanted(d, m));

  let cash = f.cash, invested = 0, day = f.from, next = 0, low = { cash: Infinity, date: f.from }, fund: string | null = null, year: Record<'income' | 'extra' | 'bills' | 'living' | 'loans' | 'cards' | 'invested', number> = { income: 0, extra: 0, bills: 0, living: 0, loans: 0, cards: 0, invested: 0 }, cardFree: string | null = null, investing: string | null = null;
  const points: Point[] = [], lastDay = `${f.year}-12-31`;
  const take = (e: (typeof fixed)[number]) => { cash += e.income ? e.usd : -e.usd; if (e.date <= lastDay) year[e.income ? (e.pay ? 'income' : 'extra') : 'bills'] += e.usd; };
  const spendUntil = (date: string) => { const days = Math.max(0, (time(date) - time(day)) / DAY); cash -= days * living; if (days) { if (day <= lastDay) year.living += days * living; day = date; } if (days && cash < low.cash) low = { cash, date: iso(time(date) - DAY) }; };
  const snapshot = (date: string, added = 0, room = 0) => {
    const owe = (kind: string) => debts.reduce((n, d) => n + (d.kind === kind ? usd(d.left, d.currency) : 0), 0), cards = owe('Card'), loans = owe('Loan');
    points.push({ date, cash, invested: invested + assets.reduce((n, a) => n + (a.investment || a.retirement ? a.value : 0), 0), added, room, cards, loans, worth: cash + invested + assets.reduce((n, a) => n + a.value, 0) - cards - loans });
  };
  snapshot(f.from);
  if (month0 === 0) while (next < fixed.length && fixed[next]!.date < first) { const e = fixed[next++]!; spendUntil(e.date); take(e); }
  for (let m = month0; m < YEARS * 12; m++) {
    const start = at(f.year, m, 1), after = at(f.year, m + 1, 1);
    for (const d of debts) d.left += d.left < 0.5 ? 0 : m < 12 && Math.abs(d.left - d.months[m]!.start) < 0.01 ? d.months[m]!.interest : (d.left * d.rate) / 12 + (d.kind === 'Loan' ? fee(d) : 0);
    const due = dueIn(m);
    const totals = new Map(debts.map((d) => [d, { full: wanted(d, m), least: least(d, m) }]));
    for (const x of due) if (x.paid !== null) x.d.left -= x.paid;
    const events = [...due.filter((x) => x.paid === null).map((x) => ({ ...x, date: x.date < f.from ? f.from : x.date }))].sort((a, b) => a.date.localeCompare(b.date));
    while (events.length || (next < fixed.length && fixed[next]!.date < after)) {
      const e = events[0], b = fixed[next];
      if (b && b.date < after && (!e || b.date <= e.date)) { next++; spendUntil(b.date); take(b); continue; }
      events.shift();
      if (!e || e.d.left < 0.005) continue;
      spendUntil(e.date);
      const { d } = e, sum = totals.get(d)!, full = Math.min(d.left, sum.full * e.part), minimum = Math.min(full, sum.least * e.part);
      const free = lowest(e.date, m, events.map((x) => ({ date: x.date, usd: usd(Math.min(x.d.left, totals.get(x.d)!.least * x.part), x.d.currency) })), (x) => (x === d ? x.left - full : events.some((y) => y.d === x) ? x.left - totals.get(x)!.full : x.left));
      const pays = usd(full, d.currency) <= free + 0.005 ? full : Math.max(minimum, Math.min(full, d.currency === 'MXN' ? free * fx : free));
      if (pays < full - 0.005) d.clear = true; // What was not paid stays first in line.
      d.left -= pays; cash -= usd(pays, d.currency);
      if (m < 12) year[d.kind === 'Card' ? 'cards' : 'loans'] += usd(pays, d.currency);
    }
    spendUntil(after);
    const paychecks = fixed.filter((x) => x.income && x.date >= start && x.date < after).length;
    for (const a of assets) {
      const each = usd(a.each, a.currency), grows = a.growth + c.growth - f.retire.growth, checks = m < 12 ? f.items.filter((x) => x.what === 'Paycheck' && x.date >= f.from && x.date >= start && x.date < after && !a.skip?.includes(x.date)).length : Math.min(paychecks, 3);
      if (a.retirement || a.investment) a.value = a.value * (1 + grows) ** (1 / 12) + (m < 12 ? checks : PAY[f.pay].perMonth) * each;
      else if (m < 12) a.value = usd(a.months[m]! * (a.currency === 'MXN' ? f.fx : 1), a.currency);
      else if (a.sold) a.value = a.months[m % 12]!;
      else a.value = a.value * (1 + a.growth) ** (1 / 12) + PAY[f.pay].perMonth * each;
    }
    invested *= (1 + c.growth) ** (1 / 12);
    const end = iso(time(after) - DAY), clear = debts.every((d) => d.kind !== 'Card' || d.rate === 0 || d.left < 0.5);
    if (!cardFree && debts.every((d) => d.kind !== 'Card' || d.left < 0.5)) cardFree = end;
    if (!fund && clear && cash >= target) fund = end;
    // The emergency fund and the cards with interest come first. Before the fund is full, a month of costs always stays in the bank.
    const room = Math.max(0, !clear ? 0 : fund ? cash - target : Math.min(early, cash - cost)), add = Math.min(room, w.invest ?? room);
    if (add >= 1 && !investing) investing = end;
    cash -= add; invested += add; if (m < 12) year.invested += add;
    snapshot(end, add, room);
  }
  // What a month without a bonus or a stock sale leaves to invest, once the fund is full.
  const full = points.filter((p) => fund && p.date > fund).slice(0, 12).map((p) => p.room).sort((a, b) => a - b), regular = full.length ? full[Math.floor((full.length - 1) / 2)]! : 0;
  return { fx, living: living * 365 / 12, year: { ...year, cash: points.find((p) => p.date === lastDay)?.cash ?? cash }, regular, points, low, fund, cardFree, investing, savings: savingsOf(f, c) };

  /** The payments of a month, on the days of the plan. A card that is not in the plan anymore keeps its usual day. */
  function dueIn(m: number) {
    const month = at(f.year, Math.min(m, 11), 1).slice(0, 7);
    return debts.flatMap((d) => {
      const planned = f.items.filter((x) => x.kind === 'Debt payment' && x.what === d.name && x.date.startsWith(month)), all = planned.reduce((n, x) => n + x.amount, 0);
      return planned.length && all ? planned.map((x) => ({ d, date: at(f.year, m, Number(x.date.slice(8))), part: x.amount / all, paid: m < 12 && (x.done || x.date < f.from) ? x.amount : null })) : [{ d, date: at(f.year, m, d.day), part: 1, paid: null }];
    });
  }
  /** The lowest cash of the next weeks, with living costs, bills, and the least the debts accept. */
  function lowest(from: string, m: number, soon: { date: string; usd: number }[], left: (d: (typeof debts)[number]) => number): number {
    const end = iso(time(from) + AHEAD * DAY), out = [...soon.map((x) => ({ ...x, income: false }))];
    for (let i = next; i < fixed.length && fixed[i]!.date <= end; i++) out.push(fixed[i]!);
    for (let k = m + 1; k < YEARS * 12 && at(f.year, k, 1) <= end; k++) for (const x of dueIn(k)) {
      const d = { ...x.d, left: Math.max(0, left(x.d)) };
      if (d.left > 0.5 && x.date <= end) out.push({ date: x.date, usd: usd(least(d, k) * x.part, d.currency), income: false });
    }
    let sum = cash, low = Infinity;
    for (const x of out.sort((a, b) => a.date.localeCompare(b.date) || Number(b.income) - Number(a.income))) {
      const days = (time(x.date) - time(from)) / DAY;
      low = Math.min(low, sum - days * living);
      sum += x.income ? x.usd : -x.usd;
      low = Math.min(low, sum - (days + 1) * living);
    }
    return Math.min(low, sum - AHEAD * living);
  }
  function fee(d: Debt): number { const m = d.months[11]!; return m.interest - (m.start * d.rate) / 12; }
}

/**
 * A case, where investing waits until the emergency fund is full. `sooner` is the most that could be invested before that without moving
 * the day it fills up. It only works because a bonus or a stock sale arrives later, so it is a note and not part of the projection.
 */
function withRoom(f: Facts, c: Case, w: Wishes, target: number, cost: number) {
  const run = (early: number) => follow(f, c, w, target, cost, early), alone = run(0);
  let sooner: { date: string; usd: number } | null = null;
  if (!alone.fund) return { ...alone, sooner };
  let low = 0, high = Math.ceil(target / 10);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2), next = run(middle * 10);
    if (next.fund === alone.fund) { low = middle; const first = next.points.find((p) => p.added >= 1); sooner = first && first.date < alone.fund ? { date: first.date, usd: middle * 10 } : null; } else high = middle;
  }
  return { ...alone, sooner };
}

/** The retirement accounts each birthday, in today's money, with what goes in now. */
function savingsOf(f: Facts, c: Case) {
  const { age, at: stop, have, goingIn } = f.retire, out: { age: number; usd: number }[] = [{ age, usd: have }];
  for (let y = 1, value = have; age + y <= stop; y++) { for (let m = 0; m < 12; m++) value = value * (1 + c.growth / 12) + goingIn; out.push({ age: age + y, usd: value }); }
  return out;
}

/** What the plan costs in a normal month: bills that repeat, loans and living. */
export function monthlyCost(f: Facts): { what: string; usd: number }[] {
  const usd = (m: Money) => (m.currency === 'MXN' ? m.amount / f.fx : m.amount), bills = Map.groupBy(f.items.filter((x) => x.kind === 'Bill'), (x) => x.what);
  return [
    ...[...bills].filter(([what, l]) => l.length >= 10 || f.monthly.includes(what)).map(([what, l]) => ({ what, usd: usd(l.at(-1)!) })),
    ...f.debts.filter((d) => d.kind === 'Loan' && d.months[11]!.pays > 0).map((d) => ({ what: d.name, usd: usd({ amount: d.months[11]!.pays, currency: d.currency }) })),
    { what: 'Living costs', usd: usd(f.living) },
  ];
}

export function future(f: Facts, w: Wishes) {
  const costs = monthlyCost(f), cost = w.cost ?? costs.reduce((n, x) => n + x.usd, 0), target = cost * w.months;
  const normal: Case = { living: 1, bonus: 1, stock: 1, fx: 0, growth: f.retire.growth };
  return { wishes: w, costs, cost, target, need: f.retire.need, normal, cases: { best: withRoom(f, w.best, w, target, cost), normal: withRoom(f, normal, w, target, cost), worst: withRoom(f, w.worst, w, target, cost) } };
}
