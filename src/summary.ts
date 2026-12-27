import type { Account, Currency, Obligation, Transaction } from './types.ts';
import type { Settings } from './config.ts';
import type { FileReport, Imported, ImportedRow } from './import.ts';
import { type Rates, rateOn } from './fx.ts';
import { addDays, round2 } from './text.ts';
import { classify, flagCanceled, type Rules } from './classify.ts';

export interface Money { earned: number; spent: number; net: number }

export interface Week {
  start: string;
  end: string;
  total: Record<Currency, Money>;
  accounts: { name: string; currency: Currency; money: Money }[];
  categories: { name: string; kind: 'earning' | 'expense'; amount: Record<Currency, number> }[];
  /** Transactions left out of the combined totals because no exchange rate was available. */
  unconverted: number;
  /** Accounts whose statements do not cover this whole week, so it may be incomplete. */
  incomplete: { name: string; from: string | null; through: string | null }[];
}

export interface Summary {
  generatedOn: string;
  baseCurrency: Currency;
  accounts: (Account & { from: string | null; through: string | null; count: number })[];
  /** What each card's newest statement asks for, soonest first. */
  cards: (Obligation & { account: string; currency: Currency; statement: string | null })[];
  weeks: Week[];
  transactions: Transaction[];
  files: FileReport[];
  latestRate: { date: string; rate: number } | null;
  ratesProblem?: string;
  chargedAgain: { name: string; date: string; amount: number; currency: Currency; account: string }[];
  note?: string;
}

export function weekStart(date: string, startsOn: Settings['weekStartsOn']): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -(startsOn === 'monday' ? (day + 6) % 7 : day));
}

export function toTransactions(account: Account, rows: ImportedRow[], rates: Rates, fallbackRate: number | null): Transaction[] {
  return rows.map((row) => {
    const rate = rateOn(rates, row.date) ?? fallbackRate;
    const usd = account.currency === 'USD' ? row.amount : rate ? round2(row.amount / rate) : null;
    const mxn = account.currency === 'MXN' ? row.amount : rate ? round2(row.amount * rate) : null;
    return { ...row, account: account.name, currency: account.currency, usd, mxn, kind: 'expense', category: '' };
  });
}

const sum = (list: Transaction[], value: (t: Transaction) => number | null): Money => {
  let earned = 0;
  let spent = 0;
  for (const t of list) {
    if (t.kind === 'earning') earned += value(t) ?? 0;
    else if (t.kind === 'expense') spent -= value(t) ?? 0;
  }
  return { earned: round2(earned), spent: round2(spent), net: round2(earned - spent) };
};

export function summarize(input: {
  imported: Imported[]; transactions: Transaction[]; files: FileReport[]; rules: Rules; settings: Settings; rates: Rates; ratesProblem?: string; today: string;
}): Summary {
  const { imported, transactions, settings, rates } = input;
  const accounts = imported.map((i) => i.account);
  classify(transactions, accounts, input.rules, settings.owner, settings.known);
  const chargedAgain = flagCanceled(transactions, settings.canceled);
  transactions.sort((a, b) => b.date.localeCompare(a.date));

  const through = new Map(imported.map((i) => [i.account.name, i.through]));
  const from = new Map(imported.map((i) => [i.account.name, i.from]));
  const starts = transactions.map((t) => weekStart(t.date, settings.weekStartsOn)).sort();
  const weeks: Week[] = [];
  for (let start = starts[0]; start && start <= starts.at(-1)!; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const list = transactions.filter((t) => t.date >= start! && t.date <= end);
    const counted = list.filter((t) => t.kind !== 'transfer');
    const groups = Map.groupBy(counted, (t) => `${t.kind}|${t.category}`);
    weeks.push({
      start,
      end,
      total: { USD: sum(counted, (t) => t.usd), MXN: sum(counted, (t) => t.mxn) },
      accounts: accounts.map((a) => ({ name: a.name, currency: a.currency, money: sum(counted.filter((t) => t.account === a.name), (t) => t.amount) })),
      categories: [...groups.values()].map((g) => {
        const kind = g[0]!.kind as 'earning' | 'expense';
        const pick = (m: Money) => (kind === 'earning' ? m.earned : m.spent);
        return { name: g[0]!.category, kind, amount: { USD: pick(sum(g, (t) => t.usd)), MXN: pick(sum(g, (t) => t.mxn)) } };
      }),
      unconverted: counted.filter((t) => t.usd === null || t.mxn === null).length,
      incomplete: accounts.filter((a) => {
        // Without a statement period, the last transaction stands in, and quiet days are normal.
        const last = from.get(a.name) ? end : addDays(end, -3);
        return (through.get(a.name) ?? '') < last || (from.get(a.name) ?? '') > start!;
      }).map((a) => ({ name: a.name, from: from.get(a.name) ?? null, through: through.get(a.name) ?? null })),
    });
  }
  const latest = Object.keys(rates).sort().at(-1);
  return {
    generatedOn: input.today,
    baseCurrency: settings.baseCurrency,
    accounts: accounts.map((a) => ({ ...a, from: from.get(a.name) ?? null, through: through.get(a.name) ?? null, count: transactions.filter((t) => t.account === a.name).length })),
    cards: imported.flatMap((i) => (i.obligation ? [{ ...i.obligation, account: i.account.name, currency: i.account.currency, statement: i.through }] : []))
      .sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9')),
    weeks,
    transactions,
    files: input.files,
    latestRate: latest ? { date: latest, rate: rates[latest]! } : null,
    ratesProblem: input.ratesProblem,
    note: settings.note,
    chargedAgain: chargedAgain.map(({ name, charge }) => ({ name, date: charge.date, amount: -charge.amount, currency: charge.currency, account: charge.account })),
  };
}
