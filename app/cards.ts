// The bill of each card, and its installments. The statements give most of it (reports/cards.json). What the person typed or corrected
// is kept as text in Lists!N1 of the workbook, so undo and backups cover it.
import { monthsLater } from '../src/text.ts';
import type { SubNote } from './subs.ts';
import type { Holding } from './market.ts';
import type { Installment } from '../src/types.ts';

/** What the last statement of a card says. */
export type Read = { account: string; closes: string; due?: string; full: number; minimum: number; owed: number; plans: Installment[] };
/** `same` counts the purchases and payments typed on the day of the balance that were already in it. */
export type Balance = { amount: number; date: string; same: number };
export type Card = { debt: string; account?: string; closes?: number; due?: number; balance?: Balance; bill?: { closes: string; due: string; full: number; minimum: number }; paid?: { closes: string; amount: number } };
export type TypedPlan = Installment & { debt: string };
/** Money that left the bank between two balances, with no entry that says why. `known` is what the entries of those days
 *  explained then, so a line that arrives later lowers it. `ask` is until the person says what it was. `card` is one that went down by the same. */
export type Left = { id: string; from: string; to: string; amount: number; known: number; ask?: true; card?: string };
/** A payment made with Pay. `bank` is what it took from the bank balance and `base` the date of that balance. `plan` is the calendar line it
 *  was, `part` the installment, and `back` the cells it changed: sheet, cell, before, after. */
export type Pay = { id: string; debt: string; date: string; amount: number; currency: string; bank: number; base: string; plan?: string; part?: string; before?: string; gone?: true; owed?: number; left?: { id: string; amount: number }; back: [string, string, string | number | null, string | number | null][] };
/** How the bank balance is divided. `own` is the same amount in the currency of the balance, and `pays` are the payments that were in it already.
 *  `key` is how a screenshot names an account. `gone` are accounts the person does not want to see. */
export type Part = { name: string; currency: 'USD' | 'MXN'; amount: number; key?: string };
export type Split = { date: string; currency: string; list: (Part & { own: number })[]; pays: string[]; gone: string[] };
/** The bank balance of a day. `has` are the entries of that day that were in it already, and `late` the ones of earlier days that were not. */
export type BankDay = { date: string; same: number; has?: string[]; late?: string[] };
/** `checks` are the bank balances of the last days it was checked, so a month can start from one. */
export type Notes = { extra?: Record<string, boolean>; segments?: Record<string, string>; checks?: { date: string; usd: number }[]; split?: Split; market?: Record<string, Holding>; pays?: Pay[]; early?: Record<string, string>; cards: Card[]; plans: TypedPlan[]; gone: string[]; names: Record<string, string>; bank?: BankDay; left?: Left[]; subs?: Record<string, SubNote> };

type Debt = { name: string; kind: string; currency: string; owed: number; rate: number };
type Move = { debt: string; date: string; amount: number };
/** `seen` is a payment that the card's own list shows. The others were marked in the app. */
type Typed = Move & { row: number; typed: boolean; seen?: boolean };
export type Around = { debts: Debt[]; read: Read[]; bought: Typed[]; paid: Typed[]; planned: (Move & { done: boolean })[]; today: string };

const round = (x: number): number => Math.round(x * 100) / 100;
const sum = (list: { amount: number }[]): number => list.reduce((n, x) => n + x.amount, 0);
export const readNotes = (text: string): Notes => ({ cards: [], plans: [], gone: [], names: {}, ...(text ? (JSON.parse(text) as Partial<Notes>) : {}) });

const dayBefore = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);

/** The first time this day of the month comes after a date. Short months use their last day. */
export function nextDay(day: number, after: string): string {
  const [year, month] = after.split('-').map(Number) as [number, number];
  for (let i = 0; ; i++) {
    const last = new Date(Date.UTC(year, month + i, 0)).getUTCDate();
    const date = new Date(Date.UTC(year, month - 1 + i, Math.min(day, last))).toISOString().slice(0, 10);
    if (date > after) return date;
  }
}

/** The parts that are not billed yet: the day, what the person pays, and the capital in it. */
function parts(p: Installment): { date: string; amount: number; capital: number }[] {
  const left = p.of - p.billed, rate = p.fee || p.monthly * left <= p.owed + left ? 0 : rateOf(p.owed, p.monthly, left);
  let owed = p.owed;
  return Array.from({ length: left }, (_, i) => {
    const last = i === left - 1, capital = last ? owed : round(rate ? p.monthly - owed * rate : owed / (left - i));
    owed = round(owed - capital);
    return { date: monthsLater(p.next, i), amount: rate || p.fee ? p.monthly : capital, capital };
  });
}
/** The interest a month, with tax, that makes equal payments pay off a balance. */
function rateOf(owed: number, monthly: number, left: number): number {
  let low = 0, high = 1;
  for (let i = 0; i < 60; i++) { const r = (low + high) / 2; if (owed > (monthly * (1 - (1 + r) ** -left)) / r) high = r; else low = r; }
  return low;
}

/** What a plan costs in a year, from its first terms: the fee or interest and its tax, against what was still owed each month. */
const yearly = (p: Installment): number => (p.monthly * p.of <= p.amount + p.of ? 0 : Math.round(rateOf(p.amount, p.monthly, p.of) * 12e4) / 1e4);

const key = (p: { amount: number; of: number }): string => `${p.amount.toFixed(2)}/${p.of}`;
/** Bank names in plain words. */
function nameOf(name: string, amount: number): string {
  const money = amount.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (/^PLAN DE PAGOS/i.test(name)) return `Payment plan of ${money}`;
  if (/^MESES EN AUTOM/i.test(name)) return `Purchase of ${money}`;
  if (/^DIFERIMIENTO/i.test(name)) return `Balance plan of ${money}`;
  const plain = name.replace(/\b(\w+) \1\b/gi, '$1').replace(/\*.*$/, '').trim();
  return plain.toLowerCase().replace(/(^| )\p{L}/gu, (c) => c.toUpperCase());
}

export function cardsOf(notes: Notes, { debts, read, bought, paid, planned, today }: Around) {
  return debts.filter((d) => d.kind === 'Card').map((d) => {
    const c = notes.cards.find((x) => x.debt === d.name) ?? { debt: d.name }, said = read.find((r) => r.account === c.account);
    const typed = c.bill && (!said || c.bill.closes >= said.closes) ? c.bill : undefined, closed = typed ?? said;
    const closesDay = c.closes ?? (closed ? Number(closed.closes.slice(8)) : undefined);
    const dueFor = (closes: string): string => (c.due ? nextDay(c.due, closes) : closes);
    const covered = (from: string, to: string, all = false) => sum(paid.filter((x) => (all || !x.seen) && x.debt === d.name && x.date > from && x.date <= to));
    const inPlan = (from: string, to: string) => round(sum(planned.filter((x) => x.debt === d.name && !x.done && x.date > from && x.date <= to)));

    // ---- installments
    const seen = new Map<string, number>();
    const own = notes.plans.filter((p) => p.debt === d.name && (!said || p.next > said.closes));
    const plans = [...(said?.plans ?? []).map((p) => ({ ...p, typed: false })), ...own.map((p) => ({ ...p, typed: true }))].map((p) => {
      const n = (seen.get(key(p)) ?? 0) + 1; seen.set(key(p), n);
      return { ...p, id: `${d.name}/${key(p)}${n > 1 ? `/${n}` : ''}` };
    }).filter((p) => !notes.gone.includes(p.id)).map((p) => {
      const all = parts(p), early = notes.early?.[p.id] ?? '', ahead = all.filter((x) => x.date > today && x.date > early); // Some parts are paid before they are billed.
      /** The day each part has to be paid: with the bill that closes on or after it is billed. */
      const pays = all.filter((x) => x.date > early || x === all.at(-1)).map((x) => ({ date: closesDay ? dueFor(nextDay(closesDay, dayBefore(x.date))) : x.date, amount: x.amount }));
      return {
        id: p.id, typed: p.typed, name: notes.names[p.id] ?? (p.typed ? p.name : notes.plans.find((q) => q.debt === d.name && key(q) === key(p))?.name ?? nameOf(p.name, p.amount)), amount: p.amount, of: p.of, billed: p.of - ahead.length, monthly: p.monthly,
        extra: round(sum(ahead) - ahead.reduce((n, x) => n + x.capital, 0)), owed: round(ahead.reduce((n, x) => n + x.capital, 0)), rate: yearly(p), next: ahead[0]?.date ?? null, nextAmount: ahead[0]?.amount ?? 0, nextCapital: ahead[0]?.capital ?? 0, ends: pays.at(-1)!.date, pays, all,
      };
    });

    // ---- the balance now
    const known: Balance = c.balance ?? { amount: d.owed, date: today, same: Infinity };
    const base: Balance = said && c.balance && said.closes > known.date ? { amount: said.owed, date: said.closes, same: Infinity } : known;
    // Of the ones typed on that same day, only those typed after the balance are new.
    const sameDay = [...bought, ...paid].filter((x) => x.debt === d.name && x.date === base.date && x.typed).sort((a, b) => a.row - b.row).slice(base.same);
    const news = (list: Typed[]) => round(sum(list.filter((x) => x.debt === d.name && (x.date > base.date || sameDay.includes(x)))));
    const spent = news(bought), sent = news(paid), owed = round(base.amount + spent - sent);

    // ---- bills
    const last = closed && closed.closes <= today ? (() => {
      const due = closed.due ?? dueFor(closed.closes), marked = covered(closed.closes, due), done = round(Math.max((c.paid?.closes === closed.closes ? c.paid.amount : 0) + marked, covered(closed.closes, due, true)));
      const state = closed.full < .5 ? 'nothing' : done >= closed.full - .5 ? 'paid' : done >= closed.minimum - .005 && closed.minimum > 0 ? 'minimum' : due < today ? 'late' : 'due';
      return { closes: closed.closes, due, full: closed.full, minimum: closed.minimum, paid: done, marked, state, planned: inPlan(closed.closes, due) };
    })() : null;
    const next = closesDay && (() => {
      let closes = nextDay(closesDay, last?.closes ?? dayBefore(today));
      while (dueFor(closes) < today) closes = nextDay(closesDay, closes);
      const due = dueFor(closes), all = plans.flatMap((p) => p.all);
      const later = all.filter((x) => x.date > closes).reduce((n, x) => n + x.capital, 0), fees = all.filter((x) => x.date > base.date && x.date <= closes).reduce((n, x) => n + x.amount - x.capital, 0);
      // What the open bill still asks for is paid with that bill, not with the next one.
      const open = last?.state === 'due' ? last.full - last.paid : 0;
      // A card that was not paid in full also adds its interest.
      const revolving = last !== null && (last.state === 'minimum' || last.state === 'late'), interest = revolving ? (owed * d.rate) / 12 : 0;
      return { closes, due, closed: closes < today, about: Math.max(0, round(owed - open - later + fees + interest)), revolving, planned: inPlan(last?.due ?? dayBefore(today), due), lastMinimum: last?.minimum ?? 0 };
    })();
    return {
      debt: d.name, currency: d.currency, account: c.account ?? null, closesDay: closesDay ?? null, dueDay: c.due ?? null, last, next: next || null, plans: plans.map(({ all: _, ...p }) => p),
      owed, spent, sent, balance: base.date, fromStatement: base !== known ? { owed: base.amount, closes: base.date } : null,
    };
  });
}
