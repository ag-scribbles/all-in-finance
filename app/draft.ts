// The first version of a person's plan, worked out from their statements. They check it before anything is made.
import type { Imported } from '../src/import.ts';
import type { Reading } from '../src/read.ts';
import { addDays, normalize } from '../src/text.ts';
import type { Currency, Transaction } from '../src/types.ts';
import type { Settings } from '../src/config.ts';
import { BILL_CATEGORIES, LOAN_CATEGORIES } from './categories.ts';
import { type Bill, type Countries, type Debt, type Every, onlyCurrency, PAY, planYear, type Setup } from './setup.ts';

/** A missing number is null, and the person has to type it. */
type Loose<T> = { [K in keyof T]: T[K] | null };
export type Draft = Omit<Setup, 'cash' | 'living' | 'pay' | 'debts'> & {
  /** What the last statements add up to. It may be old, so the person types what they have today. */
  lastCash: number | null;
  cash: number | null; living: number | null; pay: Loose<Setup['pay']> & { every: Every; days: number[] }; debts: (Loose<Debt> & { name: string; kind: Debt['kind']; currency: Currency; full: boolean })[];
  /** Where each part comes from, in words. */
  notes: Record<string, string>;
  /** The accounts in the statements, with the days they cover. */
  accounts: { name: string; from: string | null; through: string | null; days: number }[];
};

const NOISE = /^(?:(?:pos|debit|card|purchase|ach|web|ppd|recurring|payment|payments|pmt|pymt|checkcard|withdrawal|electronic|online|bill|transfer|to|from|sent|zelle|compra|pago|cargo|domiciliado|spei|enviado|recibido|a|de|con|en|tarjeta|deposit|the)\b[ .:*-]*)+/;
/** The part of a bank's description that is the same every month, as normal words. */
export function merchant(description: string): string {
  const plain = normalize(description).replace(/^[^a-z]+/, ''), rest = plain.replace(NOISE, ''), text = rest.length >= 3 ? rest : plain, words: string[] = [];
  for (const word of text.split(' ')) { if (/\d|[*#]/.test(word) || words.length === 3) break; words.push(word); }
  while (words.length > 1 && /^(de|del|la|el|los|las|y|of|the|and|at|in)$/.test(words.at(-1)!)) words.pop();
  return (words.join(' ') || text.split(/[*#\d]/)[0]!.trim() || text).slice(0, 40).trim();
}
const nice = (key: string): string => key.replace(/(^|[ &-])\p{L}/gu, (c) => c.toUpperCase()).slice(0, 60);
const median = (list: number[]): number => { const l = [...list].sort((a, b) => a - b), m = Math.floor(l.length / 2); return l.length % 2 ? l[m]! : (l[m - 1]! + l[m]!) / 2; };
const cents = (x: number): number => Math.round(x * 100) / 100;
const said = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const dayOf = (date: string): number => Number(date.slice(8));

/** How often money arrives, from its dates. */
export function rhythm(dates: string[], country: 'US' | 'MX'): { every: Every; days: number[]; sure: boolean } {
  const list = [...new Set(dates)].sort(), gaps = list.slice(1).map((d, i) => (Date.parse(d) - Date.parse(list[i]!)) / 864e5), gap = gaps.length ? median(gaps) : 0;
  const last = list.map(dayOf), nearEnd = (d: number) => d >= 27 || d <= 2;
  if (!gaps.length) return country === 'MX' ? { every: 'twice', days: [15, 31], sure: false } : { every: '2weeks', days: [], sure: false };
  if (gap <= 9) return { every: 'week', days: [], sure: gaps.length > 1 };
  if (gap >= 24) return { every: 'month', days: [last.every((d) => d >= 27) ? 31 : Math.round(median(last))], sure: gaps.length > 1 };
  // Every two weeks always falls on the same weekday. Twice a month falls near the same two days.
  const weekdays = new Set(list.map((d) => new Date(`${d}T00:00:00Z`).getUTCDay()));
  if (gaps.every((g) => Math.abs(g - 14) <= 1 || Math.abs(g - 28) <= 1) && weekdays.size <= 2 && !(gaps.some((g) => g !== 14) && last.every((d) => (d >= 13 && d <= 16) || nearEnd(d)))) return { every: '2weeks', days: [], sure: gaps.length > 1 };
  const middle = last.filter((d) => d > 5 && d < 25), ends = last.filter((d) => !(d > 5 && d < 25));
  return { every: 'twice', days: [middle.length ? Math.max(...middle) : 15, ends.length && ends.every((d) => d <= 7) ? Math.min(...ends) : 31], sure: gaps.length > 1 };
}

type Group = { key: string; list: Transaction[]; amount: number; currency: Currency; day: number; months: number };
function groups(list: Transaction[]): Group[] {
  return [...Map.groupBy(list, (t) => `${t.currency}|${merchant(t.description)}`).values()].map((l) => {
    const sorted = l.toSorted((a, b) => a.date.localeCompare(b.date));
    return { key: merchant(l[0]!.description), list: sorted, amount: cents(median(sorted.slice(-3).map((t) => Math.abs(t.amount)))), currency: l[0]!.currency, day: Math.round(median(sorted.map((t) => dayOf(t.date)))), months: new Set(l.map((t) => t.date.slice(0, 7))).size };
  });
}

export function draftOf({ summary, accounts, loans, holdings }: Reading, settings: Settings, who: { name: string; owner: string; countries: Countries; main: Currency }, rate: number, today: string): Draft {
  const all = summary?.transactions ?? [], only = onlyCurrency(who.countries), main = only ?? who.main, fx = only ? 1 : rate, notes: Record<string, string> = {};
  const inMain = (amount: number, currency: Currency) => (currency === main ? amount : main === 'MXN' ? amount * fx : amount / fx);
  const days = new Map(accounts.map((a) => [a.account.name, Math.max(a.days, 1)])), covered = Math.max(0, ...accounts.map((a) => a.days));
  /** What a list of transactions comes to in a normal month. Each account counts the days its own statements cover. */
  const aMonth = (list: Transaction[]) => list.reduce((n, t) => n + (inMain(-t.amount, t.currency) * 365) / 12 / Math.max(28, days.get(t.account)!), 0);
  const spending = all.filter((t) => t.kind === 'expense'), taken = new Set<Transaction>();

  // ---------- pay
  const earned = groups(all.filter((t) => t.kind === 'earning' && !['Interest and cashback', 'Taxes refunded', 'Bonus'].includes(t.category)));
  const total = (g: Group) => g.list.reduce((n, t) => n + inMain(t.amount, t.currency), 0), jobs = earned.filter((g) => g.list.some((t) => t.category === 'Salary') || g.list.length >= 2).sort((a, b) => total(b) - total(a)), job = jobs.find((g) => g.list.some((t) => t.category === 'Salary')) ?? jobs[0];
  let pay: Draft['pay'] = { amount: null, currency: main, every: main === 'MXN' ? 'twice' : '2weeks', next: null, days: main === 'MXN' ? [15, 31] : [] };
  if (job) {
    const r = rhythm(job.list.map((t) => t.date), job.currency === 'MXN' ? 'MX' : 'US'), last = job.list.at(-1)!.date;
    let next = last;
    if (r.every === 'week' || r.every === '2weeks') while (next <= today) next = addDays(next, PAY[r.every].days);
    pay = { amount: job.amount, currency: job.currency, every: r.every, next: r.every === 'week' || r.every === '2weeks' ? next : null, days: r.days };
    notes.pay = `${job.list.length} ${job.list.length === 1 ? 'payment' : 'payments'} from "${nice(job.key)}", the last on ${said(last)}.${r.sure ? '' : ' Check how often you are paid, because there are few of them.'}`;
  } else notes.pay = 'No paycheck was found. Type what reaches your bank.';
  const incomes: Bill[] = jobs.filter((g) => g !== job && g.months >= 2 && g.amount > 0).slice(0, 6).map((g) => ({ name: nice(g.key), amount: cents(g.list.reduce((n, t) => n + t.amount, 0) / g.months), currency: g.currency, day: g.day, category: g.list[0]!.category }));

  // ---------- bills: rent, utilities, insurance, and the same amount sent to the same person every month
  const often = (g: Group) => g.months >= 2 || covered <= 45, steady = (g: Group) => { const l = g.list.map((t) => -t.amount); return Math.max(...l) - Math.min(...l) <= Math.max(...l) * 0.05; };
  const bills: Bill[] = [], used = new Set<string>();
  const unique = (name: string) => { let out = name; for (let i = 2; used.has(out.toLowerCase()); i++) out = `${name} ${i}`; used.add(out.toLowerCase()); return out; };
  used.add('paycheck'); for (const i of incomes) i.name = unique(i.name);
  const addBill = (g: Group, category: string, name = nice(g.key)) => { bills.push({ name: unique(name), amount: cents(g.months > 1 ? g.list.reduce((n, t) => n - t.amount, 0) / g.months : g.list.length > 1 ? g.list.reduce((n, t) => n - t.amount, 0) : g.amount), currency: g.currency, day: g.day, category, match: g.key }); for (const t of g.list) taken.add(t); };
  for (const category of BILL_CATEGORIES) for (const g of groups(spending.filter((t) => t.category === category && t.amount < 0))) if (often(g) && inMain(g.amount, g.currency) >= (main === 'MXN' ? 60 : 4)) addBill(g, category, category === 'Rent' && !used.has('rent') ? 'Rent' : undefined);
  const large = main === 'MXN' ? 4000 : 400;
  for (const g of groups(spending.filter((t) => t.category === 'Sent to someone' && t.amount < 0))) if (g.months >= 2 && g.list.length <= g.months + 1 && steady(g) && inMain(g.amount, g.currency) >= large && !used.has('rent')) { addBill(g, 'Rent', 'Rent'); bills.at(-1)!.near = g.amount; notes.rent = `Is the money you send to "${nice(g.key)}" every month your rent? If not, change its name and category.`; }
  const other = aMonth(spending.filter((t) => [...BILL_CATEGORIES, 'Taxes'].includes(t.category) && !taken.has(t)));
  if (other >= (main === 'MXN' ? 200 : 10)) bills.push({ name: unique('Other bills'), amount: cents(other), currency: main, day: 15, category: 'Bills and utilities' });
  notes.bills = bills.length ? 'These repeat in your statements.' : 'No bills were found that repeat. Add your rent and utilities if you pay them.';

  // ---------- living costs
  const plan = new Set([...BILL_CATEGORIES, ...LOAN_CATEGORIES, 'Taxes', 'Bank fees and interest']), lives = spending.filter((t) => !taken.has(t) && !plan.has(t.category)), living = Math.round(aMonth(lives));
  notes.living = lives.length ? `What ${covered} days of statements come to in a normal month: food, gas, shopping, subscriptions and everything else that is not a bill. It counts only ${accounts.map((a) => a.account.name.replace(/^(US|MX) - /, '')).join(', ')}. If you also spend from another account or in cash, raise it.` : 'Type what you spend in a month on food, gas, shopping and the rest.';

  // ---------- debts
  const debts: Draft['debts'] = accounts.filter((a) => a.account.type === 'credit' && !loans.some((l) => l.name === a.account.name)).map((a: Imported) => {
    const o = a.obligation, short = a.account.name.replace(/^(US|MX) - /, ''), owed = o?.owed ?? (a.closing !== undefined ? Math.max(0, a.closing) : null);
    return { name: unique(short), kind: 'card' as const, currency: a.account.currency, owed: owed === null ? null : cents(owed), rate: a.annualRate ?? o?.annualRate ?? null, payment: cents(o?.minimum ?? 0), fee: 0, day: o?.due ? dayOf(o.due) : null, full: a.paysInFull ?? false, account: a.account.name, ...(a.through ? { closes: dayOf(a.through) } : {}) } as Draft['debts'][number];
  });
  for (const l of loans) debts.push({ name: unique(l.name.replace(/^(US|MX) - /, '')), kind: 'loan', currency: l.currency, owed: l.owed, rate: l.annualRate ?? null, payment: l.monthlyPayment ?? null, fee: cents(l.payments.at(-1)?.fees ?? 0), day: null, full: false, account: l.name });
  for (const g of groups(spending.filter((t) => LOAN_CATEGORIES.includes(t.category) && t.amount < 0))) {
    const home = (l: { name: string }) => /mortgage/i.test(l.name);
    if (g.list[0]!.category === 'Mortgage' && loans.some(home)) continue;
    // The bank shows the payments of a loan that has its own statement.
    const own = g.list[0]!.category === 'Car payment' ? debts.find((d) => d.kind === 'loan' && loans.some((l) => l.name === d.account && !home(l)) && d.currency === g.currency && !d.match) : undefined;
    if (own) { own.match = g.key; own.day = g.day; own.payment ??= g.amount; continue; }
    debts.push({ name: unique({ Mortgage: 'Home loan', 'Car payment': 'Car loan' }[g.list[0]!.category] ?? nice(g.key)), kind: 'loan', currency: g.currency, owed: null, rate: null, payment: g.amount, fee: 0, day: g.day, full: false, match: g.key });
  }
  if (debts.some((d) => d.kind === 'loan')) notes.assets = 'You have a loan. Add what it paid for too, such as the house or the car, or your net worth only counts what you owe.';
  notes.debts = debts.length ? (debts.some((d) => d.owed === null || d.rate === null) ? 'Type what is missing. The lender’s app shows what you owe and the interest.' : 'From the last statement of each one.') : 'No cards or loans were found.';

  // ---------- cash
  const banks = accounts.filter((a) => a.account.type === 'bank'), told = banks.filter((a) => a.closing !== undefined), cash = told.length ? cents(told.reduce((n, a) => n + inMain(a.closing!, a.account.currency), 0)) : null;
  notes.cash = told.length ? `Your last statements end at ${cents(cash!).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}: ${told.map((a) => `${a.account.name.replace(/^(US|MX) - /, '')}, ${said(a.through!)}`).join('; ')}. That may have changed, so type what you have today.` : 'Type what you have today, all accounts together.';
  const step = main === 'MXN' ? 500 : 50, year = planYear(today);
  if (settings.owner) notes.owner = settings.owner;
  return {
    version: 1, ...who, main, year, from: today, rate: fx, cash: null, lastCash: cash, keep: Math.max(step, Math.ceil(living / 4 / step) * step), pay, incomes, living: living || null, bills, once: [], debts, assets: holdings.map((h) => ({ name: unique(h.name.replace(/^(US|MX) - /, '')), kind: h.retirement ? 'Retirement' as const : 'Investment' as const, amount: cents(h.total), currency: h.currency, growth: 0, each: 0 })), retire: { age: null, at: 65, monthly: 0 }, notes,
    accounts: accounts.map((a) => ({ name: a.account.name, from: a.from, through: a.through, days: a.days })),
  };
}

