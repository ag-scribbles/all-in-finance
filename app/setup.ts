// What a person confirms the first time: their pay, bills, debts and savings. It is saved as setup.json, and build.ts makes the workbook from it.
import type { Currency } from '../src/types.ts';
import { addDays } from '../src/text.ts';
import { Problem } from './problem.ts';

/** `only` people live with one currency, so nothing is converted and the other one never shows. */
export type Countries = 'US' | 'MX' | 'both';
export type Every = 'week' | '2weeks' | 'twice' | 'month';
export type Bill = { name: string; amount: number; currency: Currency; day: number; category: string; match?: string;
  /** Only payments of about this much are the bill, when other money goes to the same place. */
  near?: number;
  /** The day it was added, when that is later than the first day of the plan. */
  since?: string };
export type Once = { name: string; date: string; amount: number; currency: Currency; out: boolean; count: boolean };
export type Debt = {
  name: string; kind: 'card' | 'loan'; currency: Currency; owed: number; rate: number;
  /** The least a card asks for, or the monthly payment of a loan. */
  payment: number;
  /** The part of a loan payment that is insurance or taxes, so it does not lower what is owed. */
  fee: number;
  day: number;
  /** A card that is paid in full every month, so it costs no interest. */
  full: boolean;
  /** The name of the card in the statements, and the day they close. */
  account?: string; closes?: number;
  /** What a loan payment looks like in the statements. */
  match?: string;
  since?: string;
};
export type AssetKind = 'Retirement' | 'Investment' | 'Other';
export type Asset = { name: string; kind: AssetKind; amount: number; currency: Currency; growth: number; each: number };
export type Setup = {
  version: 1; name: string; owner: string; countries: Countries; main: Currency;
  /** The plan covers this year, from this day on. */
  year: number; from: string;
  rate: number; cash: number; keep: number;
  pay: { amount: number; currency: Currency; every: Every; next: string; days: number[] };
  incomes: Bill[]; living: number; bills: Bill[]; once: Once[]; debts: Debt[]; assets: Asset[];
  retire: { age: number | null; at: number; monthly: number };
};

export const PAY: Record<Every, { days: number; perMonth: number; text: string }> = {
  week: { days: 7, perMonth: 52 / 12, text: 'every week' },
  '2weeks': { days: 14, perMonth: 26 / 12, text: 'every two weeks' },
  twice: { days: 365 / 24, perMonth: 2, text: 'twice a month' },
  month: { days: 365 / 12, perMonth: 1, text: 'once a month' },
};

export const both = (s: Pick<Setup, 'countries'>): boolean => s.countries === 'both';
export const onlyCurrency = (countries: Countries): Currency | null => (countries === 'US' ? 'USD' : countries === 'MX' ? 'MXN' : null);
/** From the middle of December, the plan is for the next year. */
export const planYear = (today: string): number => Number(today.slice(0, 4)) + (today.slice(5) >= '12-15' ? 1 : 0);

const lastDay = (year: number, month: number): number => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
/** A day of a month, or its last day when the month is shorter. */
export const dayIn = (year: number, month: number, day: number): string => new Date(Date.UTC(year, month, Math.min(day, lastDay(year, month)))).toISOString().slice(0, 10);

/** The same day of every month from the first day of the plan until its end. */
export function monthly(day: number, from: string, year: number): string[] {
  const out: string[] = [], start = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - 1;
  for (let m = start; m < (year + 1) * 12; m++) { const date = dayIn(Math.floor(m / 12), m % 12, day); if (date >= from) out.push(date); }
  return out;
}
/** The later of the first day of the plan and the day something was added. */
export const sinceOf = (from: string, x: { since?: string }): string => (x.since && x.since > from ? x.since : from);

/** Every payday of the plan. */
export function paydays({ pay, from, year }: Pick<Setup, 'pay' | 'from' | 'year'>): string[] {
  if (pay.every === 'twice' || pay.every === 'month') return [...new Set(pay.days.flatMap((d) => monthly(d, from, year)))].sort();
  const step = PAY[pay.every].days, out: string[] = [];
  let date = pay.next;
  while (date < from) date = addDays(date, step);
  while (addDays(date, -step) >= from) date = addDays(date, -step);
  for (; date <= `${year}-12-31`; date = addDays(date, step)) out.push(date);
  return out;
}

const round = (x: number): number => Math.round(x * 100) / 100;

/** Checks what came from the screen. Nothing is saved when something is missing. */
export function checkSetup(input: unknown, today: string): Setup {
  const x = input as Setup, fail = (text: string): never => { throw new Problem(text); };
  if (!x || typeof x !== 'object') fail('The plan is empty.');
  const text = (v: unknown, what: string, most = 80): string => { const t = String(v ?? '').replace(/[\u0000-\u001f\s]+/g, ' ').trim().slice(0, most); return t || fail(`${what} is missing.`); };
  const number = (v: unknown, what: string, low = 0, high = 1e10): number => { const n = Number(v); return v === null || v === '' || !Number.isFinite(n) ? fail(`${what} is missing.`) : n < low || n > high ? fail(`Check ${what.charAt(0).toLowerCase()}${what.slice(1)}.`) : round(n); };
  const day = (v: unknown, what: string): number => { const n = Number(v); return v === null || v === undefined || v === '' ? fail(`${what} is missing.`) : Number.isInteger(n) && n >= 1 && n <= 31 ? n : fail(`${what} must be a day from 1 to 31.`); };
  const date = (v: unknown, what: string): string => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.startsWith(v) ? v : fail(`${what} is missing.`));
  if (!['US', 'MX', 'both'].includes(x.countries)) fail('Pick where you have accounts.');
  const only = onlyCurrency(x.countries);
  const currency = (v: unknown): Currency => only ?? (v === 'USD' || v === 'MXN' ? v : fail('Pick dollars or pesos.'));
  const list = <T>(v: T[] | undefined, most: number): T[] => { const l = Array.isArray(v) ? v : []; return l.length > most ? fail(`There can be at most ${most} in a list.`) : l; };
  const bill = (b: Bill): Bill => { const name = text(b.name, 'The name of a bill'); return { name, amount: number(b.amount, `The amount of ${name}`), currency: currency(b.currency), day: day(b.day, `The day of ${name}`), category: text(b.category || 'Bills and utilities', 'A category'), ...(b.match ? { match: String(b.match).slice(0, 80) } : {}), ...(b.near ? { near: number(b.near, 'The amount') } : {}), ...(b.since ? { since: date(b.since, 'The date') } : {}) }; };
  if (!['week', '2weeks', 'twice', 'month'].includes(x.pay?.every)) fail('Pick how often you are paid.');
  const year = Number(x.year), from = date(x.from, 'The first day of the plan');
  if (year !== planYear(today) && year !== Number(today.slice(0, 4))) fail('The plan must be for this year or the next one.');
  if (from > today || from < addDays(today, -400) || Number(from.slice(0, 4)) < year - 1) fail('Check the first day of the plan.');
  const setup: Setup = {
    version: 1, name: String(x.name ?? '').trim().slice(0, 40), owner: String(x.owner ?? '').trim().slice(0, 80), countries: x.countries, main: only ?? currency(x.main), year, from,
    rate: only ? 1 : number(x.rate, 'Pesos per dollar', 5, 60), cash: number(x.cash, 'The money in your bank', -1e9), keep: number(x.keep ?? 0, 'What always stays in the bank'),
    pay: { amount: number(x.pay.amount, 'Your paycheck'), currency: currency(x.pay.currency), every: x.pay.every, next: x.pay.every === 'week' || x.pay.every === '2weeks' ? date(x.pay.next, 'Your next payday') : from, days: x.pay.every === 'twice' ? [...new Set([0, 1].map((i) => day(x.pay.days?.[i], 'Each payday')))] : x.pay.every === 'month' ? [day(x.pay.days?.[0], 'Your payday')] : [] },
    incomes: list(x.incomes, 20).map(bill), living: number(x.living, 'Living costs', 1), bills: list(x.bills, 60).map(bill),
    once: list(x.once, 40).map((o) => { const name = text(o.name, 'The name of money that comes once'); return { name, date: date(o.date, `The date of ${name}`), amount: number(o.amount, `The amount of ${name}`), currency: currency(o.currency), out: !!o.out, count: o.count !== false }; }),
    debts: list(x.debts, 40).map((d) => {
      const name = text(d.name, 'The name of a debt'), kind = d.kind === 'loan' ? 'loan' : 'card';
      const one: Debt = { name, kind, currency: currency(d.currency), owed: number(d.owed, `What you owe on ${name}`), rate: (number(kind === 'card' && d.full ? d.rate ?? 0 : d.rate, `The interest of ${name}`, 0, 300), Math.round(Number(d.rate ?? 0) * 1e4) / 1e4), payment: number(d.payment ?? 0, `The payment of ${name}`), fee: kind === 'loan' ? number(d.fee ?? 0, `The insurance in ${name}`) : 0, day: day(d.day, `The payment day of ${name}`), full: kind === 'card' && !!d.full };
      if (kind === 'loan' && one.owed > 0 && one.payment <= 0) fail(`The monthly payment of ${name} is missing.`);
      if (one.fee && one.fee >= one.payment) fail(`The insurance in ${name} must be less than its payment.`);
      if (d.account) one.account = String(d.account).slice(0, 80);
      if (d.closes) one.closes = day(d.closes, `The closing day of ${name}`);
      if (d.since) one.since = date(d.since, 'The date');
      if (d.match) one.match = String(d.match).slice(0, 80);
      return one;
    }),
    assets: list(x.assets, 40).map((a) => { const name = text(a.name, 'The name of something you have'); return { name, kind: a.kind === 'Retirement' || a.kind === 'Investment' ? a.kind : 'Other', amount: number(a.amount, `What ${name} is worth`), currency: currency(a.currency), growth: number(a.growth ?? 0, `The growth of ${name}`, -50, 50), each: number(a.each ?? 0, `What goes into ${name}`) }; }),
    retire: { age: x.retire?.age ? number(x.retire.age, 'Your age', 10, 110) : null, at: number(x.retire?.at ?? 65, 'The age to retire', 10, 110), monthly: number(x.retire?.monthly ?? 0, 'Monthly costs then') },
  };
  // The app finds things by their name, so two may not share one.
  const names = [...setup.debts, ...setup.bills, ...setup.incomes].map((b) => b.name.toLowerCase()), twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) fail(`Two things are called "${twice}". Give one of them another name.`);
  const clash = [...names, ...setup.assets.map((a) => a.name.toLowerCase())].find((n) => ['paycheck', 'total', 'cards only', 'you have', 'living costs'].includes(n));
  if (clash) fail(`"${clash}" is a word the app uses. Pick another name.`);
  return setup;
}
