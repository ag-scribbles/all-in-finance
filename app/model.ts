// What the app shows and what each button changes. The workbook is the only place where numbers are kept.
import { createHash } from 'node:crypto';
import { type Line, pairKey, pairs, side } from './match.ts';
import { type Balance, type Card, cardsOf, type Left, type Notes, type Part, type Pay, type Read, readNotes, type TypedPlan } from './cards.ts';
import { subscriptions, type SubEvery } from './subs.ts';
import type { CanceledCharge } from '../src/classify.ts';
import { LOOSE } from '../src/stores.ts';
import { type Case, type Facts, future, readWishes, type Wishes } from './future.ts';
import { type Fund, type Holding, type Prices, rebase, SYMBOL, worthOn } from './market.ts';
import { carryOver, closeWeeks, readWeeks, writeWeeks } from './carry.ts';
import { columnLetters, toDate, toSerial, type Value, Workbook } from './workbook.ts';
import type { AboutBook } from './categories.ts';
import { payCards } from './planner.ts';
import { Problem } from './problem.ts';
import { dayIn, PAY } from './setup.ts';

export { Problem };

export type Edit = { sheet: string; cell: string; value: Value };
type Currency = 'USD' | 'MXN';

export type Action =
  | { do: 'add'; date: string; what: string; type: 'Income' | 'Spending' | 'Money back'; category: string; account: string; amount: number; currency: Currency; inBank?: boolean }
  | { do: 'edit'; row: number; date: string; what: string; type: string; category: string; amount: number; currency: Currency; account?: string; inBank?: boolean; extra?: boolean }
  | { do: 'delete'; row: number }
  | { do: 'same' | 'different'; typed: number; line: number }
  | { do: 'unmatch'; row: number }
  | { do: 'paid'; row: number; paid: boolean; amount?: number }
  | { do: 'balance'; amount: number; paid: number[]; notPaid: number[]; accounts?: Part[]; gone?: string[] }
  | { do: 'number'; name: 'fx' | 'pay' | 'living'; value: number }
  | { do: 'once'; row: number; count: boolean; amount?: number; date?: string }
  | { do: 'owed'; debt: string; amount: number }
  | { do: 'toCard'; row: number; debt: string; amount: number; plan?: number | null; included?: boolean }
  | { do: 'keep'; row: number }
  | { do: 'pay'; debt: string; account: string; amount: number; currency: Currency; date: string; plan?: number | null; as?: 'planned' | 'less' | null; part?: string | null; whole?: boolean; inBank?: boolean; inOwed?: boolean }
  | { do: 'segment'; category: string; to: string }
  | { do: 'sub'; key: string; name?: string; every?: SubEvery; ended?: string | null; no?: boolean }
  | { do: 'sort'; list: { row: number; category: string }[] }
  | { do: 'plan'; debt: string; month: number; amount: number | 'all' }
  | { do: 'asset'; row: number; amount: number; date?: string }
  | { do: 'rate'; debt: string; rate: number }
  | { do: 'newAsset'; name: string; amount: number; currency: Currency; retirement: boolean; date: string; funds?: { name: string; shares?: number | null; amount: number; still?: boolean }[] }
  | { do: 'market'; row: number; symbol: string | null; shares?: number | null; amount?: number; date?: string; funds?: { name: string; shares?: number | null; amount: number; still?: boolean }[] }
  | { do: 'contribution'; row: number; salary: number; mine: number; match: number }
  | { do: 'noAdd'; row: number; date: string; skip: boolean }
  | { do: 'retire'; age: number; retireAt: number; monthly: number }
  | { do: 'goal'; row: number | null; name: string; target: number; saved: number; currency: Currency; by: string | null }
  | { do: 'dropGoal'; row: number }
  | { do: 'card'; debt: string; account: string | null; closes: number; due: number }
  | { do: 'bill'; debt: string; closes: string; due: string; full: number; minimum: number; paid: number }
  | { do: 'addPlan'; debt: string; name: string; amount: number; of: number; left: number; monthly: number; next: string }
  | { do: 'namePlan'; id: string; name: string }
  | { do: 'dropPlan'; id: string }
  | { do: 'replan' }
  | { do: 'future'; months?: number; cost?: number | null; invest?: number | null; best?: Case; worst?: Case; reset?: true };

const ENTRIES = 'Entries', FIRST = 5, LAST = 3000;
const ENTRY_COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'N', 'O'];
const REMOVED = 'O1', DIFFERENT = 'O2', WEEKS = 'O3';
const LINE = 'Statement', JOINED = 'You, on the statement', ANSWERED = 'Statement and you';
const NOTES = { sheet: 'Lists', cell: 'N1' };
const RETIREMENT = 'Retirement', INVESTMENT = 'Investment'; // What Net worth says in its last column.
const WISHED = { sheet: 'Lists', cell: 'N2' };
const ABOUT = { sheet: 'Lists', cell: 'N3' };
const GOALS = { first: 25, last: 36 };

const n = (v: Value): number => (typeof v === 'number' ? v : 0);
const s = (v: Value): string => (v === null ? '' : String(v));
const day = (v: Value): string | null => (typeof v === 'number' && v > 0 ? toDate(v) : null);

function amountOf(v: unknown, { zero = false, negative = false } = {}): number {
  const value = Number(v);
  if (v === '' || v === null || !Number.isFinite(value) || Math.abs(value) > 1e10) throw new Problem('Type an amount.');
  if ((!zero && value === 0) || (!negative && value < 0)) throw new Problem('The amount must be more than zero.');
  return Math.round(value * 100) / 100;
}
function dateOf(v: unknown): number {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || Number.isNaN(Date.parse(v))) throw new Problem('Pick a date.');
  return toSerial(v);
}
function textOf(v: unknown, what: string): string {
  const text = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!text) throw new Problem(`Type ${what}.`);
  return text;
}
function currencyOf(v: unknown): Currency {
  if (v !== 'USD' && v !== 'MXN') throw new Problem('Pick dollars or pesos.');
  return v;
}

/** Finds the row whose column A holds this text. */
function rowOf(book: Workbook, sheet: string, text: string, from = 1): number {
  for (let r = from; r <= book.rows(sheet); r++) if (book.get(sheet, `A${r}`) === text) return r;
  throw new Problem(`"${text}" is missing in the ${sheet} sheet.`);
}

export function entryRows(book: Workbook): number[] {
  const rows: number[] = [];
  for (let r = FIRST; r <= book.calculated; r++) if (ENTRY_COLUMNS.slice(0, 7).some((c) => s(book.get(ENTRIES, `${c}${r}`)) !== '')) rows.push(r);
  return rows;
}

const nextEntry = (book: Workbook): number => (entryRows(book).at(-1) ?? FIRST - 1) + 1;

function newEntry(row: number, e: { date: number; what: string; type: string; category: string; account: string; amount: number; currency: string; rate?: number | null; from: string; id?: string }): Edit[] {
  if (row > LAST) throw new Problem('The Entries sheet is full.');
  const values: Value[] = [e.date, e.what, e.type, e.category, e.account || null, e.amount, e.currency, e.rate ?? null, e.from, e.id ?? null];
  return ENTRY_COLUMNS.map((c, i) => ({ sheet: ENTRIES, cell: `${c}${row}`, value: values[i]! }));
}

const LEFT = 'Paid or transferred';
/** Puts the app's own categories in the list the first time they are used. They count toward the weekly limit. */
function listed(book: Workbook, used: string[]): Edit[] {
  const have = Array.from({ length: 60 }, (_, i) => s(book.get('Lists', `A${5 + i}`))), edits: Edit[] = [];
  for (const name of ['Entertainment', LEFT]) {
    const free = have.findIndex((x) => !x);
    if (!used.includes(name) || have.includes(name) || free < 0) continue;
    have[free] = name;
    edits.push({ sheet: 'Lists', cell: `A${5 + free}`, value: name }, { sheet: 'Lists', cell: `B${5 + free}`, value: 'Yes' });
  }
  return edits;
}

function dropEntry(book: Workbook, row: number): Edit[] {
  const last = entryRows(book).at(-1) ?? 0;
  if (row < FIRST || row > last) throw new Problem('That entry is not there anymore.');
  const edits: Edit[] = [];
  for (let r = row; r <= last; r++) for (const c of ENTRY_COLUMNS) edits.push({ sheet: ENTRIES, cell: `${c}${r}`, value: r === last ? null : book.get(ENTRIES, `${c}${r + 1}`) });
  return edits;
}

export function debtsOf(book: Workbook) {
  const list = [];
  for (let r = 5; s(book.get('Debts', `A${r}`)) !== 'Total'; r++) {
    const name = s(book.get('Debts', `A${r}`));
    if (!name) throw new Problem('The Debts sheet has an empty row above Total.');
    list.push({ row: r, name, kind: s(book.get('Debts', `B${r}`)), currency: s(book.get('Debts', `C${r}`)) as Currency });
  }
  const after = 5 + list.length;
  return list.map((d) => ({ ...d, block: rowOf(book, 'Debts', d.name, after) }));
}

function calendarRow(book: Workbook, row: number) {
  const c = (column: string) => book.get('Calendar', `${column}${row}`);
  return { row, serial: n(c('A')), what: s(c('B')), kind: s(c('C')), amount: n(c('D')), currency: s(c('E')) as Currency, usd: n(c('F')), done: c('H') === 'Yes', category: s(c('J')), cash: typeof c('I') === 'number' ? n(c('I')) : null };
}
type CalendarRow = ReturnType<typeof calendarRow>;

function calendar(book: Workbook): CalendarRow[] {
  const rows: CalendarRow[] = [];
  for (let r = 5; r <= book.rows('Calendar'); r++) {
    const item = calendarRow(book, r);
    if (item.serial && item.what && Math.abs(item.usd) >= 0.005) rows.push(item);
  }
  return rows.sort((a, b) => a.serial - b.serial || a.row - b.row);
}

const mark = (item: CalendarRow): string => `App: ${item.what}, ${toDate(item.serial)}`;

/** How a payment of the plan is written in Entries. */
function asEntry(book: Workbook, item: CalendarRow): { type: string; category: string } {
  if (item.kind === 'Income') return { type: 'Income', category: item.category || 'Other income' };
  if (item.kind === 'Debt payment') {
    if (debtsOf(book).find((d) => d.name === item.what)?.kind !== 'Loan') return { type: 'Not counted', category: 'Card payment' };
    return { type: 'Loan payment', category: item.category || 'Loan payment' };
  }
  return { type: 'Spending', category: item.category || 'Other' };
}

function named(book: Workbook, name: string, value: Value): Edit { return { ...book.named(name), value }; }

/** The cells an action changes. */
export function editsFor(book: Workbook, a: Action, today: string, read: Read[] = []): Edit[] {
  const fx = n(book.value('fx')), now = toSerial(today);
  const inCash = (usd: number) => (book.value('cash_now_cur') === 'MXN' ? usd * fx : usd);
  switch (a.do) {
    case 'add': {
      if (!['Income', 'Spending', 'Money back'].includes(a.type)) throw new Problem('Pick spent or earned.');
      const row = nextEntry(book), made = { date: dateOf(a.date), what: textOf(a.what || a.category, 'what it was for'), type: a.type, category: textOf(a.category, 'a category'), account: String(a.account ?? '').slice(0, 80), amount: amountOf(a.amount), currency: currencyOf(a.currency), rate: fx, from: 'App' };
      const notes = notesOf(book), next = rebank(book, notes, null, [made], a.inBank);
      return [...newEntry(row, made), ...(next === notes ? [] : [saveNotes(next)])];
    }
    case 'edit': {
      if (!entryRows(book).includes(a.row)) throw new Problem('That entry is not there anymore.');
      const made = payOf(book, a.row);
      if (made && (Math.abs(made.amount - a.amount) >= 0.005 || made.currency !== a.currency || made.date !== a.date || a.what !== s(book.get(ENTRIES, `B${a.row}`)) || a.type !== s(book.get(ENTRIES, `C${a.row}`)) || a.category !== s(book.get(ENTRIES, `D${a.row}`)))) throw new Problem('This is a payment, and it changed your balances. Remove it here, then press Pay in Today with the right numbers.');
      if (!['Income', 'Spending', 'Money back', 'Loan payment', 'Not counted'].includes(a.type)) throw new Problem('Pick a type.');
      const values: [string, Value][] = [['A', dateOf(a.date)], ['B', textOf(a.what, 'what it was for')], ['C', a.type], ['D', textOf(a.category, 'a category')], ['F', amountOf(a.amount)], ['G', currencyOf(a.currency)]];
      const before = cardEntry(book, a.row), account = a.account !== undefined && ['App', 'Screenshot'].includes(before.from) ? String(a.account).slice(0, 80) : before.account;
      if (account !== before.account) values.push(['E', account]);
      const after = { ...before, day: dateOf(a.date), what: textOf(a.what, 'what it was for'), type: a.type, category: textOf(a.category, 'a category'), account, amount: amountOf(a.amount), currency: currencyOf(a.currency) };
      const old = notesOf(book), chosen = a.extra ?? old.extra?.[bankKey(before)];
      let notes = recard(book, rebank(book, old, before, [{ ...after, date: after.day }], a.inBank), before, after);
      if (chosen !== undefined && (old.extra?.[bankKey(after)] !== chosen)) { const { [bankKey(before)]: _, ...rest } = old.extra ?? {}; notes = { ...notes, extra: { ...rest, [bankKey(after)]: chosen } }; }
      const edits: Edit[] = values.map(([c, value]) => ({ sheet: ENTRIES, cell: `${c}${a.row}`, value })), gap = notes.left?.find((g) => g.id === s(book.get(ENTRIES, `N${a.row}`)));
      if (!gap) return [...edits, ...(notes === old ? [] : [saveNotes(notes)])];
      // Named by the person. With another amount, date or type it is theirs, and later lines do not change it.
      const was = cardEntry(book, a.row), own = Math.abs(was.amount - a.amount) >= 0.005 || was.day !== dateOf(a.date) || a.type !== 'Spending' || was.currency !== a.currency;
      return [...edits, ...(own ? [{ sheet: ENTRIES, cell: `N${a.row}`, value: 'App' }] : []), saveNotes({ ...notes, left: notes.left!.flatMap(({ ask, ...g }) => (g.id !== gap.id ? [{ ...g, ...(ask ? { ask } : {}) }] : own ? [] : [g])) })];
    }
    case 'delete': {
      const made = payOf(book, a.row);
      if (made) return takeBack(book, a.row, made);
      const id = s(book.get(ENTRIES, `O${a.row}`)); // Without the note, the next reading of the statements would add it again.
      const was = cardEntry(book, a.row), old = notesOf(book);
      let notes = recard(book, rebank(book, old, was, []), was, null);
      if (old.extra?.[bankKey(was)] !== undefined) { const { [bankKey(was)]: _, ...rest } = old.extra; notes = { ...notes, extra: rest }; }
      return [...dropEntry(book, a.row), ...(id ? [note(book, REMOVED, id)] : []), ...(notes === old ? [] : [saveNotes(notes)])];
    }
    case 'same': {
      // The bank knows the date, the amount and the account. The person knows what it was.
      const { typed, line } = twin(book, a.typed, a.line), row = line.row - (line.row > typed.row ? 1 : 0);
      const values: [string, Value][] = [['B', typed.what], ['C', typed.type], ['D', typed.category], ['N', ANSWERED]];
      const before = cardEntry(book, typed.row), after = cardEntry(book, line.row), old = notesOf(book), notes = rebank(book, old, before, [{ ...after, date: after.day, what: typed.what }]);
      return [...dropEntry(book, typed.row), ...values.map(([c, value]) => ({ sheet: ENTRIES, cell: `${c}${row}`, value })), ...(notes === old ? [] : [saveNotes(notes)])];
    }
    case 'different': { const { typed, line } = twin(book, a.typed, a.line); return [note(book, DIFFERENT, pairKey(typed, line.id))]; }
    case 'unmatch': {
      const item = itemsOf(book).find((x) => x.row === a.row && x.id && x.from === JOINED);
      if (!item) throw new Problem('That entry is not joined to a statement line anymore.');
      return [{ sheet: ENTRIES, cell: `N${a.row}`, value: 'App' }, { sheet: ENTRIES, cell: `O${a.row}`, value: null }, note(book, DIFFERENT, pairKey(item, item.id))];
    }
    case 'paid': {
      const item = calendarRow(book, a.row);
      if (!item.serial || !item.what) throw new Problem('That payment is not in the calendar anymore.');
      if (item.done === a.paid) return [];
      const made = a.paid ? undefined : notesOf(book).pays?.find((p) => p.plan === mark(item)), at = made && entryRows(book).find((r) => book.get(ENTRIES, `N${r}`) === made.id);
      if (made && at) return takeBack(book, at, made);
      if (made) throw new Problem('A bank statement already has this payment. Change it in History.');
      const sign = item.kind === 'Income' ? 1 : -1, counts = item.serial >= n(book.value('cash_date'));
      const done: Edit = { sheet: 'Calendar', cell: `H${a.row}`, value: a.paid ? 'Yes' : null };
      if (a.paid) {
        const amount = a.amount === undefined ? Math.round(item.amount * 100) / 100 : amountOf(a.amount);
        const usd = item.currency === 'MXN' ? amount / fx : amount;
        return [done, ...(counts ? [named(book, 'cash_now', round(n(book.value('cash_now')) + sign * inCash(usd)))] : []),
          ...newEntry(nextEntry(book), { date: Math.min(now, item.serial), what: item.what, ...asEntry(book, item), account: '', amount, currency: item.currency, rate: fx, from: mark(item) })];
      }
      const entry = entryRows(book).findLast((r) => book.get(ENTRIES, `N${r}`) === mark(item));
      const usd = entry ? n(book.get(ENTRIES, `I${entry}`)) : item.usd;
      return [done, ...(counts ? [named(book, 'cash_now', round(n(book.value('cash_now')) - sign * inCash(usd)))] : []), ...(entry ? dropEntry(book, entry) : [])];
    }
    case 'balance': {
      const list = a.accounts?.length ? partsOf(book, a.accounts) : null;
      const told = list ? round(list.reduce((sum, x) => sum + x.own, 0)) : amountOf(a.amount, { zero: true, negative: true });
      const edits = [named(book, 'cash_now', told), named(book, 'cash_date', now)];
      let notes = notesOf(book), row = nextEntry(book);
      const names = new Set(list?.map((x) => x.name)), hidden = [...new Set([...(notes.split?.gone ?? []), ...(a.gone ?? []).map(String)])].filter((x) => !names.has(x)).slice(-20);
      const { split: _, ...rest } = notes, kept = list ?? [];
      // A total alone does not say where the money is, so the accounts are asked again.
      notes = kept.length || hidden.length ? { ...rest, split: { date: today, currency: s(book.value('cash_now_cur')), list: kept, pays: (notes.pays ?? []).filter((p) => p.date === today).map((p) => p.id), gone: hidden } } : rest;
      for (const item of sinceBalance(book, now)) {
        if (a.paid.includes(item.row)) {
          edits.push({ sheet: 'Calendar', cell: `H${item.row}`, value: 'Yes' });
          edits.push(...newEntry(row++, { date: item.serial, what: item.what, ...asEntry(book, item), account: '', amount: round(item.amount), currency: item.currency, rate: fx, from: mark(item) }));
        } else if (a.notPaid.includes(item.row) && item.serial < now) edits.push({ sheet: 'Calendar', cell: `A${item.row}`, value: now });
      }
      // What left the bank and nothing explains is spending: paid or transferred.
      const marked = sinceBalance(book, now).filter((x) => a.paid.includes(x.row)).reduce((sum, x) => sum + (x.kind === 'Income' ? 1 : -1) * inCash(x.usd), 0);
      const gone = round(n(book.value('cash_now')) + bankNow(book).change + marked - told), currency = s(book.value('cash_now_cur')) as Currency;
      if (gone >= (currency === 'MXN' ? 10 : 1)) {
        const from = toDate(n(book.value('cash_date'))), open = (notes.left ?? []).find((g) => g.to === today && g.ask), old = open && leftRow(book, open);
        const amount = round(gone + (old ? n(book.get(ENTRIES, `F${old}`)) : 0)), gap: Left = { id: old ? open!.id : `Balance ${today} ${row}`, from: old ? open!.from : from, to: today, amount, known: 0, ask: true };
        gap.known = explained(book, notes, gap);
        if (old) edits.push({ sheet: ENTRIES, cell: `F${old}`, value: amount });
        else edits.push(...listed(book, [LEFT]), ...newEntry(row++, { date: now, what: LEFT, type: 'Spending', category: LEFT, account: '', amount, currency, rate: fx, from: gap.id }));
        notes = { ...notes, left: [...(notes.left ?? []).filter((g) => g.id !== gap.id), gap].slice(-20) };
      }
      // The same day keeps one balance, the last one.
      // What was added later about the days of the last balance belongs to those days.
      const before = toDate(n(book.value('cash_date'))), missed = round(bankNow(book).since.filter((x) => x.date <= before).reduce((sum, x) => sum + x.amount, 0) / (currency === 'MXN' ? fx : 1));
      edits.push(saveNotes({ ...notes, checks: (notes.checks ?? []).filter((c) => c.date !== today).map((c) => (missed && c.date === before ? { ...c, usd: round(c.usd + missed) } : c)), bank: bankDay(book, notes, now) }));
      return edits;
    }
    case 'number': {
      if (!['fx', 'pay', 'living'].includes(a.name)) throw new Problem('That number cannot be changed here.');
      return [named(book, a.name, amountOf(a.value))];
    }
    case 'once': {
      const item = onceRows(book).find((x) => x.row === a.row), edits: Edit[] = [{ sheet: 'Your numbers', cell: `D${a.row}`, value: a.count ? 'Yes' : 'No' }];
      if (!item) throw new Problem('That is not in Your numbers anymore.');
      if (a.amount !== undefined) edits.push({ sheet: 'Your numbers', cell: `B${a.row}`, value: amountOf(a.amount, { zero: true }) });
      if (a.date !== undefined && item.at && a.date !== item.date) {
        const serial = dateOf(a.date);
        if (a.date.slice(0, 4) !== item.date!.slice(0, 4)) throw new Problem(`Pick a day in ${item.date!.slice(0, 4)}. The plan covers that year.`);
        // The name ends with its day, such as "March bonus, Mar 15".
        edits.push({ sheet: 'Calendar', cell: `A${item.at}`, value: serial }, { sheet: 'Your numbers', cell: `A${a.row}`, value: item.name.replace(/, [A-Z][a-z]{2} \d{1,2}$/, `, ${new Date(`${a.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`) });
      }
      return edits;
    }
    case 'segment': {
      if (!['fixed', 'wants', 'debt'].includes(a.to)) throw new Problem('Pick Fixed, Wants or Debt.');
      const notes = notesOf(book);
      return [saveNotes({ ...notes, segments: { ...notes.segments, [textOf(a.category, 'a category').slice(0, 60)]: a.to } })];
    }
    case 'sub': {
      const notes = notesOf(book), key = textOf(a.key, 'the subscription'), was = { ...notes.subs?.[key] };
      if (a.name !== undefined) was.name = textOf(a.name, 'a name').slice(0, 60);
      if (a.every !== undefined) { if (!['week', 'month', 'year'].includes(a.every)) throw new Problem('Pick how often it charges.'); was.every = a.every; }
      if (a.ended !== undefined) was.ended = a.ended === null ? '' : toDate(dateOf(a.ended));
      if (a.no) was.no = true;
      return [saveNotes({ ...notes, subs: { ...notes.subs, [key]: was } })];
    }
    case 'sort': {
      const rows = new Set(entryRows(book));
      return [...listed(book, a.list.map((x) => x.category)), ...a.list.map(({ row, category }) => { if (!rows.has(row)) throw new Problem('That entry is not there anymore.'); return { sheet: ENTRIES, cell: `D${row}`, value: textOf(category, 'a category') }; })];
    }
    case 'keep': {
      const id = s(book.get(ENTRIES, `N${a.row}`)), notes = notesOf(book);
      return [saveNotes({ ...notes, left: notes.left?.map(({ ask, ...g }) => (g.id === id ? g : { ...g, ...(ask ? { ask } : {}) })) })];
    }
    case 'toCard': {
      if (!entryRows(book).includes(a.row)) throw new Problem('That entry is not there anymore.');
      const e = cardEntry(book, a.row), amount = amountOf(a.amount), from = s(book.get(ENTRIES, `N${a.row}`));
      if (e.type !== 'Spending' && e.type !== 'Not counted') throw new Problem('Only money that went out can pay a card.');
      if (amount > e.amount + 0.005) throw new Problem('It is more than the whole amount.');
      if (!debtsOf(book).some((d) => d.name === a.debt && d.kind === 'Card')) throw new Problem('That card is not in the Debts sheet anymore.');
      const plan = a.plan ? calendarRow(book, a.plan) : null, whole = amount > e.amount - 0.005, edits: Edit[] = [];
      if (plan && (plan.what !== a.debt || plan.done)) throw new Problem('That payment is not in the calendar anymore.');
      if (plan) edits.push({ sheet: 'Calendar', cell: `H${plan.row}`, value: 'Yes' });
      let notes = notesOf(book);
      const card = notes.cards.find((c) => c.debt === a.debt), sameDay = card?.balance?.date === toDate(e.day), gap = notes.left?.find((g) => g.id === from);
      const paid = { date: e.day, what: a.debt, type: 'Not counted', category: 'Card payment', account: e.account, amount, currency: e.currency, rate: n(book.get(ENTRIES, `H${a.row}`)) || fx, from: plan ? mark(plan) : 'App' };
      const last = nextEntry(book);
      if (!whole) {
        edits.push({ sheet: ENTRIES, cell: `F${a.row}`, value: round(e.amount - amount) }, ...newEntry(last, paid));
        if (gap) notes = { ...notes, left: notes.left!.map((g) => (g === gap ? { ...g, amount: round(g.amount - amount) } : g)) };
      } else if (e.typed && sameDay && !a.included) edits.push(...dropEntry(book, a.row), ...newEntry(last - 1, paid)); // At the end, so the balance of that day does not have it.
      else edits.push(...[['B', paid.what], ['C', paid.type], ['D', paid.category], ...(e.typed && from !== JOINED && from !== ANSWERED ? [['N', paid.from]] : [])].map(([c, value]) => ({ sheet: ENTRIES, cell: `${c}${a.row}`, value: value! })));
      if (e.typed && sameDay && a.included) notes = { ...notes, cards: notes.cards.map((c) => (c === card ? { ...c, balance: { ...c.balance!, same: c.balance!.same + 1 } } : c)) };
      if (whole && gap) notes = { ...notes, left: notes.left!.filter((g) => g !== gap) };
      notes = rebank(book, notes, e, [{ ...paid }, ...(whole ? [] : [{ ...e, date: e.day, amount: round(e.amount - amount) }])]);
      return [...edits, saveNotes(notes)];
    }
    case 'pay': return payEdits(book, a, today, read);
    case 'owed': {
      const debt = debtsOf(book).find((d) => d.name === a.debt);
      if (!debt) throw new Problem('That debt is not in the Debts sheet anymore.');
      const value = amountOf(a.amount, { zero: true });
      const balance: Balance = { amount: value, date: today, same: entryRows(book).map((r) => cardEntry(book, r)).filter((e) => e.typed && e.day === now && cardOf(book, e) === debt.name).length };
      // It went down by what just left the bank, so that was probably its payment.
      const notes = notesOf(book), fell = n(book.get('Debts', `F${debt.row}`)) - value;
      const left = notes.left?.map((g) => { const row = g.ask && leftRow(book, g), usd = row ? n(book.get(ENTRIES, `I${row}`)) : 0, x = debt.currency === 'MXN' ? usd * fx : usd; return x && Math.abs(x - fell) <= x * 0.015 ? { ...g, card: debt.name } : g; });
      return [{ sheet: 'Debts', cell: owedCell(book, debt, today), value }, ...(debt.kind === 'Card' ? [noteCard(book, debt.name, { balance }, { ...notes, left })] : [])];
    }
    case 'plan': {
      const debt = debtsOf(book).find((d) => d.name === a.debt);
      if (!debt || !(a.month >= 1 && a.month <= 12)) throw new Problem('That payment is not in the Debts sheet anymore.');
      return [{ sheet: 'Debts', cell: `${columnLetters(3 + a.month)}${debt.block + 3}`, value: a.amount === 'all' ? 'all' : amountOf(a.amount, { zero: true }) }];
    }
    case 'asset': {
      if (!assets(book).some((x) => x.row === a.row && x.row > 5)) throw new Problem('That is not in Net worth anymore.');
      const amount = amountOf(a.amount, { zero: true }), name = s(book.get('Net worth', `A${a.row}`)), notes = notesOf(book), held = notes.market?.[name];
      return [{ sheet: 'Net worth', cell: `B${a.row}`, value: amount }, ...(held ? [saveNotes({ ...notes, market: { ...notes.market, [name]: rebase(held, amount, a.date ? toDate(dateOf(a.date)) : today) } })] : [])];
    }
    case 'rate': {
      const debt = debtsOf(book).find((d) => d.name === a.debt), rate = Number(a.rate);
      if (!debt) throw new Problem('That debt is not in the Debts sheet anymore.');
      if (!Number.isFinite(rate) || rate < 0 || rate > 200) throw new Problem('Type the interest a year, such as 6.5.');
      return [{ sheet: 'Debts', cell: `E${debt.row}`, value: Math.round(rate * 1e4) / 1e6 }];
    }
    case 'newAsset': {
      const name = textOf(a.name, 'a name').slice(0, 56), list = assets(book), currency = currencyOf(a.currency);
      if (list.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Problem(`"${name}" is in your net worth already. Pick it in the list.`);
      let row = 6; while (s(book.get('Net worth', `A${row}`)) && s(book.get('Net worth', `A${row}`)) !== 'You have') row++;
      if (s(book.get('Net worth', `A${row}`)) === 'You have') throw new Problem('The list of what you have is full. Remove something you do not have anymore.');
      const amount = amountOf(a.amount), date = toDate(dateOf(a.date)), notes = notesOf(book), funds = (a.funds ?? []).slice(0, 30).map((f): Fund => ({ name: textOf(f.name, 'the name of each fund').slice(0, 60), amount: amountOf(f.amount, { zero: true }), ...(f.still || !SYMBOL.test(f.name) ? {} : { symbol: f.name, ...(Number(f.shares) > 0 ? { shares: Number(f.shares) } : {}) }) }));
      return [...([['A', name], ['B', amount], ['C', currency], ['H', a.retirement ? RETIREMENT : INVESTMENT]] as const).map(([c, value]) => ({ sheet: 'Net worth', cell: `${c}${row}`, value })), saveNotes({ ...notes, market: { ...notes.market, [name]: { ...(funds.length ? { funds } : {}), base: { amount, date }, wrote: amount } } })];
    }
    case 'market': {
      const it = heldAt(book, a.row), notes = notesOf(book), symbol = String(a.symbol ?? '').trim().toUpperCase();
      if (symbol && !SYMBOL.test(symbol)) throw new Problem('Type the symbol of the share or fund, such as VTI.');
      if (a.shares && !symbol) throw new Problem('Type the symbol of the share or fund, such as VTI.');
      const date = a.date ? toDate(dateOf(a.date)) : today, was = it.held?.base ?? { amount: it.amount, date: today };
      if (date > today) throw new Problem('Pick today or a day before.');
      if (a.funds?.length) {
        const funds: Fund[] = a.funds.slice(0, 30).map((f) => {
          const name = String(f.name ?? '').trim().slice(0, 60), code = name.toUpperCase();
          if (!name) throw new Problem('Type the symbol or the name of each fund.');
          if (!f.still && !SYMBOL.test(code)) throw new Problem(`${name} is not a market symbol. Correct it, or mark that it keeps its value.`);
          if (f.shares && !(Number(f.shares) > 0)) throw new Problem(`Type how many shares of ${name}.`);
          return { name: f.still ? name : code, amount: amountOf(f.amount, { zero: true }), ...(f.still ? {} : { symbol: code }), ...(f.shares && !f.still ? { shares: Math.round(Number(f.shares) * 1e6) / 1e6 } : {}) };
        });
        const amount = round(funds.reduce((n, f) => n + f.amount, 0));
        if (!amount) throw new Problem('Type how much is in each fund.');
        return [{ sheet: 'Net worth', cell: `B${a.row}`, value: amount }, saveNotes({ ...notes, market: { ...notes.market, [it.name]: { ...(it.held?.pay ? { pay: it.held.pay } : {}), ...(it.held?.skip ? { skip: it.held.skip } : {}), funds, base: { amount, date }, wrote: amount } } })];
      }
      const base = a.amount === undefined ? was : { amount: amountOf(a.amount, { zero: true }), date }, { symbol: _s, shares: _n, funds: _f, wrote: _w, ...rest } = it.held ?? { base };
      const held: Holding = { ...rest, base, ...(symbol ? { symbol } : {}), ...(a.shares ? { shares: Math.round(Number(a.shares) * 1e6) / 1e6 } : {}), wrote: base.amount };
      if (held.shares !== undefined && !(held.shares > 0)) throw new Problem('Type how many shares.');
      return [{ sheet: 'Net worth', cell: `B${a.row}`, value: base.amount }, saveNotes({ ...notes, market: { ...notes.market, [it.name]: held } })];
    }
    case 'contribution': {
      const it = heldAt(book, a.row), notes = notesOf(book), salary = amountOf(a.salary), [mine, match] = [a.mine, a.match].map((x) => { const p = Number(x); if (x === null || !Number.isFinite(p) || p < 0 || p > 100) throw new Problem('Type the percentages as numbers from 0 to 100.'); return p; }) as [number, number];
      const each = round((salary * (mine + match)) / 100 / (PAY[aboutOf(book).every].perMonth * 12)), fresh = { amount: round(it.amount + it.each * (it.held ? paydays(book).filter((d) => d > it.held!.base.date && d >= it.cash && d <= today && !it.held!.skip?.includes(d)).length : 0)), date: today };
      // Another amount is for the paychecks from now on.
      const held: Holding = it.held && Math.abs(each - it.each) < 1 ? { ...it.held, pay: { salary, mine, match } } : { ...rebase(it.held ?? { base: fresh }, fresh.amount, today), pay: { salary, mine, match } };
      return [{ sheet: 'Net worth', cell: `B${a.row}`, value: held.wrote ?? it.amount }, { sheet: 'Net worth', cell: `G${a.row}`, value: each }, saveNotes({ ...notes, market: { ...notes.market, [it.name]: held } })];
    }
    case 'noAdd': {
      const it = heldAt(book, a.row), notes = notesOf(book), date = toDate(dateOf(a.date)), held: Holding = it.held ?? { base: { amount: it.amount, date: today }, wrote: it.amount };
      if (!paydays(book).includes(date)) throw new Problem('There is no paycheck on that day.');
      const { skip = [], ...rest } = held, list = [...skip.filter((d) => d !== date), ...(a.skip ? [date] : [])].sort();
      return [saveNotes({ ...notes, market: { ...notes.market, [it.name]: { ...rest, ...(list.length ? { skip: list } : {}) } } })];
    }
    case 'retire': {
      const age = amountOf(a.age), at = amountOf(a.retireAt);
      if (age > 110 || at > 110) throw new Problem('Check the ages.');
      return ([['Your age', age], ['Age you want to retire', at], ['Monthly costs then', amountOf(a.monthly)]] as const).map(([label, value]) => ({ sheet: 'Goals', cell: `C${rowOf(book, 'Goals', label)}`, value }));
    }
    case 'goal': {
      const free = Array.from({ length: GOALS.last - GOALS.first + 1 }, (_, i) => GOALS.first + i).find((r) => !s(book.get('Goals', `A${r}`)) || s(book.get('Goals', `A${r}`)).startsWith('Example:'));
      const row = a.row ?? free;
      if (!row || row < GOALS.first || row > GOALS.last) throw new Problem('The goal list is full. Remove one first.');
      const values: [string, Value][] = [['A', textOf(a.name, 'a name')], ['B', amountOf(a.target)], ['C', amountOf(a.saved, { zero: true })], ['E', currencyOf(a.currency)], ['G', a.by ? dateOf(a.by) : null]];
      return values.map(([c, value]) => ({ sheet: 'Goals', cell: `${c}${row}`, value }));
    }
    case 'dropGoal':
      if (!(a.row >= GOALS.first && a.row <= GOALS.last)) throw new Problem('That goal is not there anymore.');
      return ['A', 'B', 'C', 'E', 'G'].map((c) => ({ sheet: 'Goals', cell: `${c}${a.row}`, value: null }));
    case 'card': {
      const days = [a.closes, a.due].map(Number);
      if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) throw new Problem('Type the days as numbers from 1 to 31.');
      return [noteCard(book, a.debt, { account: a.account || undefined, closes: days[0]!, due: days[1]! })];
    }
    case 'bill': {
      const [closes, due] = [dateOf(a.closes), dateOf(a.due)], full = amountOf(a.full, { zero: true }), minimum = amountOf(a.minimum, { zero: true });
      if (closes > now) throw new Problem('That statement has not closed yet.');
      if (due <= closes) throw new Problem('The payment is due after the statement closes. Check the dates.');
      if (minimum > full) throw new Problem('The minimum cannot be more than the full amount.');
      return [noteCard(book, a.debt, { bill: { closes: a.closes, due: a.due, full, minimum }, paid: { closes: a.closes, amount: amountOf(a.paid, { zero: true }) } })];
    }
    case 'addPlan': {
      const [of, left] = [a.of, a.left].map(Number) as [number, number], amount = amountOf(a.amount), monthly = amountOf(a.monthly), next = toDate(dateOf(a.next));
      if (!Number.isInteger(of) || !Number.isInteger(left) || of < 1 || of > 120 || left < 1 || left > of) throw new Problem('Check how many payments there are, and how many are left.');
      if (monthly * of < amount - of) throw new Problem('Those monthly payments do not add up to the amount.');
      if (!debtsOf(book).some((d) => d.name === a.debt && d.kind === 'Card')) throw new Problem('That card is not in the Debts sheet anymore.');
      const plan: TypedPlan = { debt: a.debt, name: textOf(a.name, 'what it was for'), amount, owed: round((amount * left) / of), billed: of - left, of, monthly, fee: 0, next }, notes = notesOf(book);
      return [saveNotes({ ...notes, plans: [...notes.plans, plan], gone: notes.gone.filter((id) => !id.startsWith(`${a.debt}/${amount.toFixed(2)}/${of}`)) })];
    }
    case 'namePlan': { const notes = notesOf(book); return [saveNotes({ ...notes, names: { ...notes.names, [String(a.id)]: textOf(a.name, 'a name').slice(0, 80) } })]; }
    case 'dropPlan': { const notes = notesOf(book); return [saveNotes({ ...notes, gone: [...new Set([...notes.gone, String(a.id)])] })]; }
    case 'future': {
      if (a.reset) { const { best: _b, worst: _w, ...rest } = wishesOf(book); return [{ ...WISHED, value: JSON.stringify(rest) }]; }
      const w: Wishes = wishesOf(book), within = (v: unknown, low: number, high: number, what: string) => { const x = Number(v); if (v === '' || v === null || !Number.isFinite(x) || x < low || x > high) throw new Problem(`${what} must be between ${low} and ${high}.`); return x; };
      const one = (c: Case): Case => ({ living: within(c.living, 0.3, 4, 'Living costs'), bonus: within(c.bonus, 0, 3, 'The bonus'), stock: within(c.stock, 0, 3, 'The stock sales'), fx: within(c.fx, -0.5, 1, 'The exchange rate change'), growth: within(c.growth, -0.05, 0.15, 'The growth') });
      if (a.months !== undefined) w.months = within(a.months, 1, 60, 'The months');
      if (a.cost !== undefined) w.cost = a.cost === null ? null : amountOf(a.cost);
      if (a.invest !== undefined) w.invest = a.invest === null ? null : amountOf(a.invest, { zero: true });
      if (a.best) w.best = one(a.best);
      if (a.worst) w.worst = one(a.worst);
      return [{ ...WISHED, value: JSON.stringify(w) }];
    }
    case 'replan': return replan(book, today);
    default: throw new Problem('Unknown action.');
  }
}

const round = (x: number): number => Math.round(x * 100) / 100;

const payOf = (book: Workbook, row: number): Pay | undefined => { const id = s(book.get(ENTRIES, `N${row}`)); return id ? notesOf(book).pays?.find((p) => p.id === id) : undefined; };

/** A payment of a debt: it leaves the bank, and what is owed goes down. */
function payEdits(book: Workbook, a: Extract<Action, { do: 'pay' }>, today: string, read: Read[]): Edit[] {
  const debt = debtsOf(book).find((d) => d.name === a.debt), amount = amountOf(a.amount), currency = currencyOf(a.currency), date = dateOf(a.date), account = String(a.account ?? '').slice(0, 80);
  if (!debt) throw new Problem('That debt is not in the Debts sheet anymore.');
  if (date > toSerial(today)) throw new Problem('Pick today or a day before. Payments you will make are in Plan.');
  let notes = notesOf(book);
  const isCash = /^cash$/i.test(account);
  if (account && !isCash && !bankEntry(notes)({ account } as CardEntry)) throw new Problem('Pick the bank account it came from, not a card.');
  const fx = n(book.value('fx')), usd = currency === 'MXN' ? amount / fx : amount, own = debt.currency === currency ? amount : debt.currency === 'MXN' ? usd * fx : usd, peso = book.value('cash_now_cur') === 'MXN';
  const row = nextEntry(book), base = n(book.value('cash_date')), card = notes.cards.find((c) => c.debt === debt.name), owed = n(book.get('Debts', `F${debt.row}`)), edits: Edit[] = [], back: Pay['back'] = [];
  if (own > owed * 1.02 + 1 && debt.kind === 'Loan') throw new Problem('It is more than what you owe on it.');
  let id = `Pay ${a.date} ${row}`;
  while (notes.pays?.some((p) => p.id === id)) id += '+';
  const put = (sheet: string, cell: string, value: string | number | null) => { edits.push({ sheet, cell, value }); back.push([sheet, cell, book.get(sheet, cell) as string | number | null, value]); };

  const plan = a.plan ? calendarRow(book, a.plan) : null;
  if (plan && (plan.what !== debt.name || plan.done || plan.kind !== 'Debt payment')) throw new Problem('That payment is not in the calendar anymore.');
  const month = plan ? Number(toDate(plan.serial).slice(5, 7)) : 0, column = columnLetters(3 + month);
  if (plan && a.as === 'planned') put('Calendar', `H${plan.row}`, 'Yes');
  if (plan && a.as === 'less') {
    const cell = `${column}${debt.block + 3}`, now = book.get('Debts', cell);
    if (typeof now === 'number' && book.formula('Debts', cell) === undefined) put('Debts', cell, round(Math.max(0, now - own)));
  }
  // Part of what is paid on a loan is the interest of that month.
  if (debt.kind === 'Loan') {
    const planned = plan && a.as === 'planned', interest = planned ? n(book.get('Debts', `${column}${debt.block + 2}`)) * Math.min(1, plan.amount / (n(book.get('Debts', `${column}${debt.block + 4}`)) || plan.amount)) : 0; // Each payment of the month has its share.
    put('Debts', planned ? `${column}${debt.block + 6}` : owedCell(book, debt, today), round(Math.max(0, owed - Math.max(0, own - interest))));
  }

  const fromBank = !isCash && date >= base && !(date === base && a.inBank), bank = fromBank ? round(peso ? usd * fx : usd) : 0;
  if (bank) edits.push(named(book, 'cash_now', round(n(book.value('cash_now')) - bank)));
  const made: Pay = { id, debt: debt.name, date: a.date, amount, currency, bank, base: toDate(base), back };
  if (plan && a.as === 'planned') made.plan = mark(plan);
  // The bank balance of that day had it, with no entry that said why. Now there is one.
  const open = date === base && a.inBank && !isCash ? notes.left?.find((g) => g.ask && g.to === a.date) : undefined;
  if (open) { made.left = { id: open.id, amount: round(peso ? usd * fx : usd) }; notes = { ...notes, left: notes.left!.map((g) => (g === open ? { ...g, known: round(g.known - made.left!.amount) } : g)) }; }
  if (card?.balance?.date === a.date && a.inOwed) { made.owed = round(own); notes = { ...notes, cards: notes.cards.map((c) => (c === card ? { ...c, balance: { ...c.balance!, amount: round(c.balance!.amount + own) } } : c)) }; }
  if (a.part) {
    if (!a.part.startsWith(`${debt.name}/`)) throw new Problem('That installment is not on this card.');
    made.part = a.part;
    if (a.whole) { made.gone = true; notes = { ...notes, gone: [...new Set([...notes.gone, a.part])] }; }
    else {
      const next = cardState(book, read, today).find((c) => c.debt === debt.name)?.plans.find((p) => p.id === a.part)?.next;
      if (!next) throw new Problem('Every payment of that installment is billed already. Pay the card instead.');
      made.before = notes.early?.[a.part] ?? ''; notes = { ...notes, early: { ...notes.early, [a.part]: next } };
    }
  }
  const kind = debt.kind === 'Loan' ? (plan ? asEntry(book, plan) : asEntry(book, { kind: 'Debt payment', what: debt.name } as CalendarRow)) : { type: 'Not counted', category: 'Card payment' };
  return [...edits, ...newEntry(row, { date, what: debt.name, ...kind, account, amount, currency, rate: fx, from: id }), saveNotes({ ...notes, pays: [...(notes.pays ?? []), made].slice(-60) })];
}
/** Removes a payment, with all that it changed. A balance that was checked after it stays. */
function takeBack(book: Workbook, row: number, made: Pay): Edit[] {
  const was = cardEntry(book, row);
  let notes = recard(book, rebank(book, notesOf(book), was, []), was, null);
  const edits = [...dropEntry(book, row)];
  if (made.bank && toDate(n(book.value('cash_date'))) === made.base) edits.push(named(book, 'cash_now', round(n(book.value('cash_now')) + made.bank)));
  for (const [sheet, cell, was, now] of made.back) if (book.get(sheet, cell) === now) edits.push({ sheet, cell, value: was });
  if (made.owed) notes = { ...notes, cards: notes.cards.map((c) => (c.debt === made.debt && c.balance?.date === made.date ? { ...c, balance: { ...c.balance, amount: round(c.balance.amount - made.owed!) } } : c)) };
  if (made.left) notes = { ...notes, left: notes.left?.map((g) => (g.id === made.left!.id ? { ...g, known: round(g.known + made.left!.amount) } : g)) };
  if (made.part && made.gone) notes = { ...notes, gone: notes.gone.filter((id) => id !== made.part) };
  else if (made.part) { const { [made.part]: _, ...early } = notes.early ?? {}; notes = { ...notes, early: made.before ? { ...early, [made.part]: made.before } : early }; }
  return [...edits, saveNotes({ ...notes, pays: notes.pays!.filter((p) => p.id !== made.id) })];
}

/** Where the Debts sheet keeps what is owed now. */
function owedCell(book: Workbook, debt: ReturnType<typeof debtsOf>[number], today: string): string {
  const month = owedMonth(book, debt, today);
  return month ? `${columnLetters(3 + month)}${debt.block + 6}` : `D${debt.row}`;
}
function owedMonth(book: Workbook, debt: ReturnType<typeof debtsOf>[number], today: string): number {
  const year = n(book.get('Year', 'A1')) || Number(s(book.get('Year', 'A1')));
  if (Number(today.slice(0, 4)) > year) throw new Problem(`This workbook is for ${year}.`);
  let month = Number(today.slice(0, 4)) < year ? 0 : Number(today.slice(5, 7));
  // Until this month's payment is made, the balance is still the one the month started with.
  if (month && calendar(book).some((x) => x.what === debt.name && toDate(x.serial).slice(0, 7) === today.slice(0, 7) && !x.done && x.serial >= toSerial(today))) month--;
  // A payment of the plan made before its month leaves the balance that month ends with.
  for (const x of calendar(book)) if (x.done && x.what === debt.name && toDate(x.serial).startsWith(String(year))) month = Math.max(month, Number(toDate(x.serial).slice(5, 7)));
  return month;
}

const leftRow = (book: Workbook, g: Left): number | undefined => entryRows(book).find((r) => book.get(ENTRIES, `N${r}`) === g.id);
/** What the entries of the bank accounts say about those days: money out, less money in. One typed on the last day is new, or was in the balance already. */
function explained(book: Workbook, notes: Notes, g: Left): number {
  const from = toSerial(g.from), to = toSerial(g.to), inBank = bankEntry(notes), peso = book.value('cash_now_cur') === 'MXN', fx = n(book.value('fx'));
  return round(entryRows(book).map((r) => cardEntry(book, r)).filter((e) => (e.day > from || from === to) && (e.day < to || (e.day === to && !e.typed)) && e.day >= from && inBank(e) && !notes.bank?.late?.includes(bankKey(e)))
    .reduce((sum, e) => sum + throughBank(e) * (peso ? (e.currency === 'MXN' ? e.amount : e.amount * fx) : e.usd), 0));
}
/** 1 for money out of the bank, −1 for money in, and 0 for what stays between the person's accounts. */
function throughBank(e: CardEntry): number {
  if (e.type === 'Income' || e.type === 'Money back') return -1;
  return e.type === 'Spending' || e.type === 'Loan payment' || (e.type === 'Not counted' && (e.category === 'Card payment' || /payment to .*card|pago (de )?(tarjeta|tdc)|credit crd/i.test(e.what))) ? 1 : 0;
}
/** One amount that later entries explained, in part or whole. */
function leftEdits(book: Workbook, notes: Notes): Edit[] {
  for (const g of notes.left ?? []) {
    const row = leftRow(book, g), others = notes.left!.filter((x) => x !== g);
    if (!row) return [saveNotes({ ...notes, left: others })];
    const rest = round(Math.min(g.amount, Math.max(0, g.amount - (explained(book, notes, g) - g.known)))), now = n(book.get(ENTRIES, `F${row}`));
    if (rest < 1) return [...dropEntry(book, row), saveNotes({ ...notes, left: others })];
    if (Math.abs(rest - now) >= 0.01) return [{ sheet: ENTRIES, cell: `F${row}`, value: rest }];
  }
  return [];
}

const paydays = (book: Workbook): string[] => calendar(book).filter((x) => x.kind === 'Income' && x.what === 'Paycheck').map((x) => toDate(x.serial));
/** The accounts that can follow the market or grow with each paycheck: retirement, investments, and the ones the person set. */
function heldAccounts(book: Workbook) {
  const notes = notesOf(book), cash = toDate(n(book.value('cash_date')) || 1);
  return assets(book).filter((a) => a.row > 5).map((a) => {
    const c = (column: string) => book.get('Net worth', `${column}${a.row}`), retirement = c('H') === 'Retirement', investment = c('H') === 'Investment';
    return { ...a, held: notes.market?.[a.name], retirement, investment, each: retirement ? n(c('G')) : 0, cash };
  });
}
function heldAt(book: Workbook, row: number) {
  const it = heldAccounts(book).find((x) => x.row === row);
  if (!it) throw new Problem('That is not in Net worth anymore.');
  return it;
}
export const symbolsOf = (book: Workbook): string[] => heldAccounts(book).flatMap((a) => a.held?.funds?.flatMap((f) => f.symbol ?? []) ?? a.held?.symbol ?? []);
/** Brings the accounts up to date with the market and the paychecks. */
function marketEdits(book: Workbook, prices: Prices, today: string): Edit[] {
  const notes = notesOf(book), days = paydays(book), edits: Edit[] = [], market = { ...notes.market };
  for (const a of heldAccounts(book)) {
    let held = a.held;
    if (!held && !a.each) continue;
    // Typed in the workbook itself: it starts again from there.
    if (!held || (held.wrote !== undefined && Math.abs(held.wrote - a.amount) >= 0.005)) held = rebase(held ?? { base: { amount: a.amount, date: today } }, a.amount, today);
    const { amount } = worthOn(held, a.each, days, prices, today, a.cash);
    if (held === a.held && Math.abs(amount - a.amount) < 0.005) continue;
    market[a.name] = { ...held, wrote: amount };
    if (Math.abs(amount - a.amount) >= 0.005) edits.push({ sheet: 'Net worth', cell: `B${a.row}`, value: amount });
    edits.push(saveNotes({ ...notes, market: { ...market } }));
  }
  return edits;
}

/** What each card owes after its new purchases and payments. The day and the amount of the last balance stay, so removing an entry takes it back. */
export function settleEdits(book: Workbook, read: Read[], today: string, prices: Prices = {}): Edit[] {
  if (Number(today.slice(0, 4)) > (n(book.get('Year', 'A1')) || Number(s(book.get('Year', 'A1'))))) return [];
  const later = leftEdits(book, notesOf(book));
  if (later.length) return later; // The rest comes in the next round.
  const moved = marketEdits(book, prices, today);
  if (moved.length) return moved;
  const debts = debtsOf(book), edits: Edit[] = [], cards = cardState(book, read, today), base = n(book.value('cash_date'));
  let notes = notesOf(book);
  const old = notes.bank?.has && toSerial(notes.bank.date) === base;
  if (!old && base) notes = { ...notes, bank: bankDay(book, notes, base, notes.bank && toSerial(notes.bank.date) === base ? notes.bank.same : Infinity) };
  const start = cards.filter((c) => !notes.cards.find((x) => x.debt === c.debt)?.balance);
  if (start.length) {
    const typed = entryRows(book).map((r) => cardEntry(book, r)).filter((e) => e.typed && e.day === toSerial(today));
    const first = start.map((c): Card => ({ ...(notes.cards.find((x) => x.debt === c.debt) ?? { debt: c.debt }), balance: { amount: c.owed, date: today, same: typed.filter((e) => cardOf(book, e) === c.debt).length } }));
    notes = { ...notes, cards: [...notes.cards.filter((c) => !first.some((f) => f.debt === c.debt)), ...first] };
  }
  const checked = !!base && !notes.checks?.some((c) => c.date === toDate(base));
  if (checked) notes = { ...notes, checks: [...(notes.checks ?? []), { date: toDate(base), usd: round(results(book).start) }].sort((a, b) => a.date.localeCompare(b.date)).slice(-60) };
  if (start.length || (!old && base) || checked) edits.push(saveNotes(notes));
  for (const c of cards) {
    const debt = debts.find((d) => d.name === c.debt)!, owed = Math.max(0, c.owed);
    if (Math.abs(n(book.get('Debts', `F${debt.row}`)) - owed) < 0.005) continue;
    const cell = owedCell(book, debt, today);
    if (book.get('Debts', cell) !== owed) edits.push({ sheet: 'Debts', cell, value: owed });
    // A payment that was taken back leaves no balance in the months after.
    for (let m = owedMonth(book, debt, today) + 1; m <= 12; m++) { const later = `${columnLetters(3 + m)}${debt.block + 6}`; if (book.get('Debts', later) !== null) edits.push({ sheet: 'Debts', cell: later, value: null }); }
  }
  return edits;
}

/** Whether an entry went through a bank account, and not a card or cash. */
const bankEntry = (notes: Notes) => {
  const cards = new Set(notes.cards.map((c) => c.account));
  return (e: CardEntry): boolean => !!e.account && !cards.has(e.account) && !/^cash$/i.test(e.account) && !/credit card|charge card|\bcard$/i.test(e.account);
};
/** One entry, as the notes of the bank balance name it. */
const bankKey = (e: { day: number; what: string; account: string; amount: number; currency: string }): string => [e.day, e.account, e.what, round(e.amount), e.currency].join('|');
const without = (list: string[] = [], key: string): string[] => { const i = list.indexOf(key); return i < 0 ? list : list.filter((_, k) => k !== i); };
/** A balance and the entries of its day that it already has, because they were typed before it. */
function bankDay(book: Workbook, notes: Notes, base: number, first = Infinity): NonNullable<Notes['bank']> {
  const has = entryRows(book).map((r) => cardEntry(book, r)).filter((e) => e.day === base && e.typed && bankEntry(notes)(e)).slice(0, first).map(bankKey);
  return { date: toDate(base), same: has.length, has };
}
/** An entry that was added, changed or removed (`was` or `now` empty). The balance keeps what it had of it, unless the person says whether it has it.
 * One of a day before the balance is in it already, and one of the same day is new. */
function rebank(book: Workbook, notes: Notes, was: CardEntry | null, now: { date: number; what: string; account: string; amount: number; currency: string }[], told?: boolean): Notes {
  const base = n(book.value('cash_date')), isBank = bankEntry(notes), bank = notes.bank;
  if (!bank?.has || toSerial(bank.date) !== base) return notes;
  const old = was && isBank(was) ? bankKey(was) : '', had = !!old && bank.has.includes(old), wasLate = !!old && !!bank.late?.includes(old);
  let has = old ? without(bank.has, old) : bank.has, late = old ? without(bank.late, old) : bank.late ?? [];
  for (const x of now) {
    const e = { ...x, day: x.date }, key = bankKey(e);
    if (!isBank(e as unknown as CardEntry)) continue;
    if (e.day === base && (told ?? had)) has = [...has, key];
    if (e.day < base && !(told ?? !wasLate)) late = [...late, key];
  }
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  return same(has, bank.has) && same(late, bank.late ?? []) ? notes : { ...notes, bank: { date: bank.date, same: has.length, has, ...(late.length ? { late: late.slice(-60) } : {}) } };
}
/** The same for a card: its balance counts how many entries of its day it has, so one that leaves that day is taken off. */
function recard(book: Workbook, notes: Notes, was: CardEntry, now: CardEntry | null): Notes {
  const on = (e: CardEntry | null) => { const debt = e?.typed ? cardOf(book, e) : undefined, c = notes.cards.find((x) => x.debt === debt); return e && c?.balance && toSerial(c.balance.date) === e.day ? c.debt : undefined; };
  const from = on(was), to = on(now);
  if (from === to) return notes;
  const place = (debt: string, day: number) => entryRows(book).filter((r) => r < was.row).map((r) => cardEntry(book, r)).filter((e) => e.typed && e.day === day && cardOf(book, e) === debt).length;
  return { ...notes, cards: notes.cards.map((c) => {
    const by = c.debt === from ? -1 : c.debt === to ? 1 : 0;
    return by && c.balance && place(c.debt, toSerial(c.balance.date)) < c.balance.same ? { ...c, balance: { ...c.balance, same: c.balance.same + by } } : c;
  }) };
}

/** The accounts the person gave for the balance, checked. */
function partsOf(book: Workbook, parts: Part[]) {
  if (!Array.isArray(parts) || parts.length > 20) throw new Problem('That is too many accounts.');
  const fx = n(book.value('fx')), peso = book.value('cash_now_cur') === 'MXN', seen = new Set<string>(), before = notesOf(book).split?.list ?? [];
  return parts.map((p) => {
    const name = String(p.name ?? '').trim().slice(0, 60), currency: Currency = p.currency === 'MXN' ? 'MXN' : 'USD';
    if (!name) throw new Problem('Type the name of each account.');
    if (seen.has(name)) throw new Problem(`${name} is there twice. Keep one.`);
    seen.add(name);
    const amount = amountOf(p.amount, { zero: true, negative: true });
    const key = p.key ? String(p.key).slice(0, 40) : before.find((x) => x.name === name)?.key;
    return { name, currency, amount, ...(key ? { key } : {}), own: round((currency === 'MXN') === peso ? amount : peso ? amount * fx : amount / fx) };
  });
}
/** What each account has now. `loose` is what moved since then without an account, and `known` are the accounts to ask about. */
function bankParts(book: Workbook, bank: ReturnType<typeof bankNow>) {
  const notes = notesOf(book), split = notes.split, base = s(book.value('cash_now_cur')), fx = n(book.value('fx')), inBank = bankEntry(notes), last = new Map<string, Currency>();
  for (const r of entryRows(book)) { const e = cardEntry(book, r); if (inBank(e)) last.set(e.account, e.currency === 'MXN' ? 'MXN' : 'USD'); }
  const valid = !!split?.list.length && toSerial(split.date) === n(book.value('cash_date')) && split.currency === base, gone = new Set(split?.gone);
  const known = [...new Map<string, Currency>([...(split?.list ?? []).map((x): [string, Currency] => [x.name, x.currency]), ...[...last].filter(([name]) => !gone.has(name) && !/\bcredit(o)?\b|\btarjeta\b/i.test(name)).sort(([x], [y]) => y.localeCompare(x))])].map(([name, currency]) => ({ name, currency, key: split?.list.find((x) => x.name === name)?.key }));
  if (!valid) return { accounts: [], loose: 0, known };
  const total = round(n(book.value('cash_now')) + bank.change), only = split!.list.length === 1;
  const accounts = split!.list.map((x) => {
    const mine = bank.moved.filter((y) => y.account === x.name), own = only ? total : round(x.own + mine.reduce((sum, y) => sum + y.own, 0));
    const as = (y: { own: number }) => (x.currency === base ? y.own : base === 'MXN' ? y.own / fx : y.own * fx);
    return { name: x.name, currency: x.currency, own, amount: round(x.amount + (only ? as({ own: own - x.own }) : mine.reduce((sum, y) => sum + (y.currency === x.currency ? y.amount : as(y)), 0))) };
  });
  return { accounts, loose: round(total - accounts.reduce((sum, x) => sum + x.own, 0)), known };
}

const MOVES = ['Between my accounts', 'Card payment', 'Card payment or own transfer', 'Cash advance', 'Installment on an earlier purchase'];
/** What an entry did to the bank: 1 for money in, −1 for money out, and 0 for card purchases, cash and transfers between accounts. */
function bankWay(e: CardEntry, inBank: (e: CardEntry) => boolean): number {
  const paid = e.type === 'Not counted' && !MOVES.includes(e.category);
  if (e.account ? inBank(e) : /^(App: |Balance )/.test(e.from) || (e.type === 'Not counted' && e.category === 'Card payment')) return paid ? -1 : -throughBank(e) || 0;
  return 0;
}

/** The money in the bank now: the last balance, with what the accounts paid and received since. */
function bankNow(book: Workbook) {
  const notes = notesOf(book), fx = n(book.value('fx')), peso = book.value('cash_now_cur') === 'MXN', base = n(book.value('cash_date')), now = notes.bank && toSerial(notes.bank.date) === base ? notes.bank : undefined, inBank = bankEntry(notes);
  let has = now?.has ?? [], late = now?.late ?? [];
  const entries = entryRows(book).map((r) => cardEntry(book, r)).filter(inBank), earlier = late.length ? entries.filter((e) => { const k = bankKey(e), is = e.day < base && late.includes(k); if (is) late = without(late, k); return is; }) : [];
  const all = [...earlier, ...entries.filter((e) => e.day >= base)], sameDay = all.filter((e) => e.day === base && e.typed);
  const today = now?.has ? sameDay.filter((e) => { const k = bankKey(e), is = has.includes(k); if (is) has = without(has, k); return !is; }) : sameDay.slice(now?.same ?? Infinity);
  // A payment of the plan that was marked is in the balance already.
  const written = new Map(entryRows(book).map((r) => [s(book.get(ENTRIES, `N${r}`)), s(book.get(ENTRIES, `E${r}`))])), pays = notes.pays ?? [];
  const marked = calendar(book).filter((x) => x.done && x.serial >= base && !written.get(mark(x)) && !pays.some((p) => p.plan === mark(x)));
  // Pay took its amount from the balance too. Its entry has its id until a statement line takes its place.
  const lost = pays.filter((p) => toSerial(p.date) >= base && !written.has(p.id));
  // Which account each change was in. A payment of the plan has none until a statement line shows it.
  const moved = pays.filter((p) => p.base === toDate(base) && !notes.split?.pays.includes(p.id)).map((p) => ({ id: p.id, account: written.get(p.id) ?? '', own: -p.bank, amount: p.bank ? -p.amount : 0, currency: p.currency }));
  const since = all.filter((e) => e.day !== base || today.includes(e)).flatMap((e) => {
    const way = throughBank(e), out = way > 0;
    if (!way || pays.some((p) => p.id === e.from)) return [];
    const j = lost.findIndex((p) => out && Math.abs(toSerial(p.date) - e.day) <= 5 && Math.abs(p.amount - e.amount) < 0.01 && p.currency === e.currency);
    if (j >= 0) { const p = lost.splice(j, 1)[0]!, at = moved.find((x) => x.id === p.id); if (at) at.account = e.account; return []; }
    const i = marked.findIndex((x) => (x.kind === 'Income') === !out && Math.abs(x.serial - e.day) <= 5 && Math.abs(x.amount - e.amount) <= x.amount * 0.01 && x.currency === e.currency);
    const own = peso ? (e.currency === 'MXN' ? e.amount : e.amount * fx) : e.usd, by = { id: '', account: e.account, own: round(out ? -own : own), amount: out ? -e.amount : e.amount, currency: e.currency };
    if (i >= 0) { marked.splice(i, 1); if (e.day > base) moved.push(by); return []; }
    moved.push(by);
    return [{ row: e.row, what: e.what, date: toDate(e.day), amount: round(out ? -own : own) }];
  });
  const change = round(since.reduce((sum, x) => sum + x.amount, 0));
  return { change, usd: peso ? change / fx : change, since, moved };
}

/** Decides again what to pay on every card, from this month on, with the numbers the workbook has now. */
function replan(book: Workbook, today: string): Edit[] {
  const fx = n(book.value('fx')), year = Number(s(book.get('Year', 'A1'))), balance = day(book.value('cash_date'))!, from = balance > today ? balance : today, notes = notesOf(book), about = aboutOf(book);
  if (Number(today.slice(0, 4)) > year) throw new Problem(`This plan is for ${year}. Start the new year first.`);
  const debts = debtsOf(book).filter((d) => d.kind === 'Card'), names = new Set(debts.map((d) => d.name)), items = calendar(book).filter((x) => !x.done && toDate(x.serial) >= balance);
  // What is overdue leaves the bank today.
  const flows = items.filter((x) => !names.has(x.what)).map((x) => ({ date: toDate(x.serial) < from ? from : toDate(x.serial), usd: x.kind === 'Income' ? x.usd : -x.usd }));
  const read = cardState(book, [], today), cash = book.value('cash_now_cur') === 'MXN' ? n(book.value('cash_now')) / fx : n(book.value('cash_now')), first = Number(from.slice(0, 4)) < year ? 0 : Number(from.slice(5, 7)) - 1;
  const cards = debts.map((d) => {
    const row = book.get('Debts', `E${d.row}`), line = items.find((x) => x.what === d.name), saved = notes.cards.find((c) => c.debt === d.name), rate = n(row) * 100;
    // Without interest in the plan, the card is paid in full every month.
    const full = Array.from({ length: 12 }, (_, i) => book.formula('Debts', `${columnLetters(4 + i)}${d.block + 2}`)).every((f) => f === undefined);
    return { name: d.name, owed: Math.max(0, read.find((c) => c.debt === d.name)?.owed ?? n(book.get('Debts', `F${d.row}`))), rate, least: saved?.bill?.minimum ?? 0, day: line ? Number(toDate(line.serial).slice(8)) : saved?.due ?? 25, full, perUsd: d.currency === 'MXN' ? fx : 1 };
  });
  const plans = payCards({ year, from, cash, keep: about.main === 'MXN' ? about.keep / fx : about.keep, livingDay: n(book.value('living_day')), flows, cards });
  const edits = debts.flatMap((d) => { const day = cards.find((c) => c.name === d.name)!.day; return Array.from({ length: 12 }, (_, m) => m).filter((m) => m >= first && dayIn(year, m, day) >= from).map((m) => ({ sheet: 'Debts', cell: `${columnLetters(4 + m)}${d.block + 3}`, value: plans.get(d.name)![m]! })); });
  if (!edits.length) throw new Problem('There are no cards to plan.');
  return edits;
}

export const notesOf = (book: Workbook): Notes => readNotes(s(book.get(NOTES.sheet, NOTES.cell)));
function saveNotes(notes: Notes): Edit {
  const value = JSON.stringify(notes);
  if (value.length > 32000) throw new Problem('There are too many installments. Remove the old ones first.');
  return { ...NOTES, value };
}
function noteCard(book: Workbook, debt: string, more: Partial<Card>, notes = notesOf(book)): Edit {
  if (!debtsOf(book).some((d) => d.name === debt && d.kind === 'Card')) throw new Problem('That card is not in the Debts sheet anymore.');
  const card = { debt, ...notes.cards.find((c) => c.debt === debt), ...more };
  return saveNotes({ ...notes, cards: [...notes.cards.filter((c) => c.debt !== debt), card] });
}

function cardEntry(book: Workbook, row: number) {
  const c = (column: string) => s(book.get(ENTRIES, `${column}${row}`));
  return { row, day: n(book.get(ENTRIES, `A${row}`)), what: c('B'), type: c('C'), category: c('D'), account: c('E'), amount: n(book.get(ENTRIES, `F${row}`)), currency: c('G'), usd: n(book.get(ENTRIES, `I${row}`)), from: c('N'), typed: c('N') !== LINE };
}
type CardEntry = ReturnType<typeof cardEntry>;
const isPayment = (e: CardEntry): boolean => e.type === 'Not counted' && e.category === 'Card payment';
/** A payment as the list of the card shows it. */
const isReceived = (e: CardEntry): boolean => e.type === 'Not counted' && ['Card payment', 'Card payment or own transfer', 'Between my accounts'].includes(e.category) && !/revers|ajuste|adjust|returned|devuel/i.test(e.what);
/** The debt whose card this entry was made with, or that it paid. */
function cardOf(book: Workbook, e: CardEntry): string | undefined {
  if (isPayment(e)) return e.what;
  return e.type === 'Spending' || e.type === 'Money back' || isReceived(e) ? notesOf(book).cards.find((c) => c.account && c.account === e.account)?.debt : undefined;
}

/** Bills and installments of the cards. `read` is what the statements say. */
export function cardState(book: Workbook, read: Read[], today: string) {
  const notes = notesOf(book), fx = n(book.value('fx')), debts = debtsOf(book), accounts = new Map(notes.cards.map((c) => [c.account, c.debt]));
  const inOwn = (e: CardEntry, debt: string) => { const to = debts.find((d) => d.name === debt)?.currency; return e.currency === to ? e.amount : to === 'MXN' ? e.usd * fx : e.usd; };
  const items = entryRows(book).map((row) => cardEntry(book, row)).filter((e) => e.day);
  const move = (e: CardEntry, debt: string, sign = 1) => ({ row: e.row, typed: e.typed, debt, date: toDate(e.day), amount: sign * inOwn(e, debt) });
  const marked = items.filter(isPayment).filter((e) => debts.some((d) => d.name === e.what)).map((e) => move(e, e.what)), left = [...marked];
  // Marked in the app and on the card's list is one payment.
  const received = items.filter((e) => accounts.has(e.account) && isReceived(e) && !debts.some((d) => d.name === e.what)).map((e) => ({ ...move(e, accounts.get(e.account)!), seen: true })).filter((x) => {
    const i = left.findIndex((m) => m.debt === x.debt && Math.abs(m.amount - x.amount) <= Math.max(0.5, x.amount * 0.01) && Math.abs(Date.parse(m.date) - Date.parse(x.date)) <= 7 * 864e5);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return cardsOf(notes, {
    today, read,
    debts: debts.map((d) => ({ name: d.name, kind: d.kind, currency: d.currency, owed: n(book.get('Debts', `F${d.row}`)), rate: n(book.get('Debts', `E${d.row}`)) })),
    bought: items.filter((e) => (e.type === 'Spending' || e.type === 'Money back') && accounts.has(e.account)).map((e) => move(e, accounts.get(e.account)!, e.type === 'Spending' ? 1 : -1)),
    paid: [...marked, ...received],
    planned: calendar(book).filter((x) => x.kind === 'Debt payment').map((x) => ({ debt: x.what, date: toDate(x.serial), amount: x.amount, done: x.done })),
  });
}

/** Payments of the plan from the last bank balance until today that are not marked. */
const sinceBalance = (book: Workbook, now: number): CalendarRow[] => calendar(book).filter((x) => !x.done && x.serial >= n(book.value('cash_date')) && x.serial <= now);

export function onceRows(book: Workbook) {
  const sheet = 'Your numbers', rows = [];
  // Each one has its day in the calendar, in the line that asks whether it counts.
  const days = new Map<number, number>();
  for (let r = 5; r <= book.rows('Calendar'); r++) { const of = /'Your numbers'!\$D\$(\d+)/.exec(book.formula('Calendar', `D${r}`) ?? '')?.[1]; if (of) days.set(Number(of), r); }
  for (let r = rowOf(book, sheet, 'Money that comes once') + 1; s(book.get(sheet, `A${r}`)) && /^(yes|no)?$/i.test(s(book.get(sheet, `D${r}`))) && typeof book.get(sheet, `B${r}`) === 'number'; r++) {
    const at = days.get(r), serial = at ? n(book.get('Calendar', `A${at}`)) : 0;
    rows.push({ at, date: serial ? toDate(serial) : null,  row: r, name: s(book.get(sheet, `A${r}`)), amount: n(book.get(sheet, `B${r}`)), currency: s(book.get(sheet, `C${r}`)), count: book.get(sheet, `D${r}`) === 'Yes' });
  }
  return rows;
}

export function assets(book: Workbook) {
  const rows = [], c = (r: number, column: string) => book.get('Net worth', `${column}${r}`);
  for (let r = 5; c(r, 'A') !== 'You have'; r++) {
    if (r > 200) throw new Problem('"You have" is missing in the Net worth sheet.');
    if (s(c(r, 'A'))) rows.push({ row: r, name: s(c(r, 'A')), amount: n(c(r, 'B')), currency: s(c(r, 'C')), usd: n(c(r, 'D')), note: s(c(r, 'I')) });
  }
  return rows;
}

/** What the net worth of December is made of. */
/** What the plan of the workbook adds for the paydays that added nothing, in dollars at the end of the year, by account. */
function notAdded(book: Workbook): Map<string, number> {
  const year = s(book.get('Year', 'A1')), days = paydays(book);
  return new Map(heldAccounts(book).filter((a) => a.each && a.held?.skip).map((a) => {
    const each = a.currency === 'MXN' ? a.each / n(book.value('fx')) : a.each, growth = n(book.get('Net worth', `F${a.row}`));
    return [a.name, a.held!.skip!.filter((d) => d.startsWith(year) && d >= a.cash && days.includes(d)).reduce((sum, d) => sum + each * (1 + growth) ** ((12 - Number(d.slice(5, 7))) / 12), 0)] as const;
  }));
}

function worthAtEnd(book: Workbook) {
  const parts = [], end = rowOf(book, 'Net worth', 'Net worth, plan'), less = notAdded(book);
  for (let r = end - 1; s(book.get('Net worth', `A${r}`)) !== 'At the end of' && r > 0; r--) if (s(book.get('Net worth', `A${r}`))) parts.unshift({ what: s(book.get('Net worth', `A${r}`)), usd: n(book.get('Net worth', `M${r}`)) - (less.get(s(book.get('Net worth', `A${r}`))) ?? 0) });
  return parts;
}

export const aboutOf = (book: Workbook): AboutBook => JSON.parse(s(book.get(ABOUT.sheet, ABOUT.cell))) as AboutBook;

const wishesOf = (book: Workbook): Wishes => readWishes(s(book.get(WISHED.sheet, WISHED.cell)));

/** What the projections need from the workbook. */
function factsOf(book: Workbook): Facts {
  const fx = n(book.value('fx')), goal = (label: string) => n(book.get('Goals', `C${rowOf(book, 'Goals', label)}`)), items = calendar(book), top = rowOf(book, 'Net worth', 'At the end of') + 1;
  return {
    year: Number(s(book.get('Year', 'A1'))), from: day(book.value('cash_date'))!, cash: book.value('cash_now_cur') === 'MXN' ? n(book.value('cash_now')) / fx : n(book.value('cash_now')), fx,
    living: { amount: n(book.value('living')), currency: s(book.value('living_cur')) }, monthly: aboutOf(book).monthly, pay: aboutOf(book).every,
    items: items.map((x) => ({ date: toDate(x.serial), what: x.what, kind: x.kind as 'Income', amount: x.amount, currency: x.currency, done: x.done })),
    debts: debtsOf(book).map((d) => {
      const last = items.findLast((x) => x.what === d.name);
      return { name: d.name, kind: d.kind, currency: d.currency, rate: n(book.get('Debts', `E${d.row}`)), day: last ? Number(toDate(last.serial).slice(8)) : notesOf(book).cards.find((c) => c.debt === d.name)?.due ?? 25,
        months: Array.from({ length: 12 }, (_, i) => { const at = (k: number) => book.get('Debts', `${columnLetters(4 + i)}${d.block + k}`); return { start: n(at(1)), interest: n(at(2)), plan: at(3) === 'all' ? 'all' as const : n(at(3)), pays: n(at(4)) }; }) };
    }),
    assets: assets(book).filter((a) => a.row > 5).map((a) => { const c = (column: string) => book.get('Net worth', `${column}${a.row}`); return { currency: a.currency, now: a.amount, skip: notesOf(book).market?.[a.name]?.skip, growth: n(c('F')), each: n(c('G')), retirement: c('H') === 'Retirement', investment: c('H') === 'Investment', months: Array.from({ length: 12 }, (_, i) => n(book.get('Net worth', `${columnLetters(2 + i)}${top + a.row - 5}`))) }; }),
    retire: { age: goal('Your age'), at: goal('Age you want to retire'), have: goal('You have now'), need: goal('You need'), goingIn: goal('Going in each month now'), growth: goal('Growth a year above inflation') },
  };
}
export const futureOf = (book: Workbook) => future(factsOf(book), wishesOf(book));

/** The results that change when a number is tried. */
export function results(book: Workbook) {
  const cash = [];
  for (let r = 5; r <= book.rows('Cash by day'); r++) {
    const date = day(book.get('Cash by day', `A${r}`));
    if (!date) break;
    cash.push({ date, cash: n(book.get('Cash by day', `E${r}`)) });
  }
  const months = Array.from({ length: 12 }, (_, i) => {
    const c = (column: string) => book.get('Year', `${column}${6 + i}`);
    return { month: day(c('A'))!, income: n(c('B')), out: n(c('C')) + n(c('D')) + n(c('E')), left: n(c('F')), realIncome: n(c('I')), realOut: n(c('J')) + n(c('K')) };
  });
  const free = book.get('Goals', 'G5'), items = calendar(book), from = n(book.value('cash_date')), year = Number(s(book.get('Year', 'A1')));
  // What is behind the totals, for "Why this number?".
  const flow = items.filter((x) => !x.done && x.serial >= from).map((x) => ({ date: toDate(x.serial), what: x.what, in: x.kind === 'Income', usd: x.usd }));
  const behind = new Map<string, { what: string; kind: string; usd: number; times: number }>();
  for (const x of items.filter((x) => toDate(x.serial).startsWith(String(year)))) {
    const one = behind.get(`${x.kind}/${x.what}`) ?? { what: x.what, kind: x.kind, usd: 0, times: 0 };
    behind.set(`${x.kind}/${x.what}`, { ...one, usd: one.usd + x.usd, times: one.times + 1 });
  }
  const yearLiving = Array.from({ length: 12 }, (_, i) => n(book.get('Year', `D${6 + i}`))).reduce((a, b) => a + b, 0);
  return {
    saved: n(book.value('saved_plan')), savedSoFar: n(book.value('saved_real')), low: { cash: n(book.value('low_cash')), date: day(book.value('low_day')) },
    worth: n(book.value('worth_now')), worthEnd: n(book.value('worth_end')) - [...notAdded(book).values()].reduce((x, y) => x + y, 0), cards: n(book.value('cards_now')), cardFree: typeof free === 'number' ? toDate(free) : null,
    weeklyLimit: n(book.value('living_day')) * 7, cash, months, flow, livingDay: n(book.value('living_day')), start: book.value('cash_now_cur') === 'MXN' ? n(book.value('cash_now')) / n(book.value('fx')) : n(book.value('cash_now')),
    yearParts: [...behind.values(), { what: 'Living costs', kind: 'Living', usd: yearLiving, times: 12 }], worthParts: worthAtEnd(book),
  };
}

const mondayOf = (today: string): number => toSerial(today) - ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7);

/** Income that the plan did not expect, by row: all of it, or what a paycheck was above the planned one. A bonus and a stock sale have their own place in
 * the plan, so they are not for daily spending unless the person says so. */
function extraIncome(book: Workbook): Map<number, { usd: number; on: boolean }> {
  const notes = notesOf(book), fx = n(book.value('fx')), pay = book.value('pay_cur') === 'MXN' ? n(book.value('pay')) / fx : n(book.value('pay')), out = new Map<number, { usd: number; on: boolean }>();
  const planned = calendar(book).filter((x) => x.kind === 'Income').map((x) => ({ ...x, category: asEntry(book, x).category }));
  for (const e of entryRows(book).map((r) => cardEntry(book, r)).filter((x) => x.type === 'Income' && x.usd > 0)) {
    const near = planned.filter((x) => e.from === mark(x) || (x.category === e.category && Math.abs(x.serial - e.day) <= 5 && e.usd >= x.usd / 2)).sort((x, y) => Number(e.from === mark(y)) - Number(e.from === mark(x)) || Math.abs(x.serial - e.day) - Math.abs(y.serial - e.day))[0];
    if (near) planned.splice(planned.indexOf(near), 1);
    const usd = round(e.usd - (near ? near.usd : e.category === 'Salary' ? pay : 0));
    if (usd >= 1) out.set(e.row, { usd, on: notes.extra?.[bankKey(e)] ?? !/bonus|stock/i.test(e.category) });
  }
  return out;
}

function weekly(book: Workbook, today: string) {
  const now = toSerial(today), monday = mondayOf(today), ahead = results(book).cash.filter((c) => toSerial(c.date) >= now).map((c) => c.cash);
  const facts = { monday, limit: n(book.value('living_day')) * 7, low: ahead.length ? Math.min(...ahead) : 0, balance: n(book.value('cash_date')) };
  return { facts, weeks: closeWeeks(readWeeks(s(book.get(ENTRIES, WEEKS))), now, facts) };
}

/** Writes down the weeks that ended, so that a later change of the plan does not change them. */
export function weekEdits(book: Workbook, today: string): Edit[] {
  const value = writeWeeks(weekly(book, today).weeks);
  return value === s(book.get(ENTRIES, WEEKS)) ? [] : [{ sheet: ENTRIES, cell: WEEKS, value }];
}

const currencyAt = (book: Workbook, row: number): string => s(book.get('Net worth', `C${row}`));
/** The retirement goal, with what the last paychecks added. */
function retiredWith(r: { age: number; at: number; have: number; reach: number; add: number; growth: number }, more: number) {
  const months = Math.max(0, r.at - r.age) * 12, i = r.growth / 12, grown = (1 + i) ** months;
  return { have: r.have + more, reach: r.reach + more * grown, add: Math.max(0, r.add - (months ? (more * grown) / (i ? (grown - 1) / i : months) : more)) };
}

/** What each payment of a day leaves, one after the other, with the money that comes in first. The Calendar sheet has only the end of the day. */
function oneByOne<T extends { date: string; kind: string; usd: number; done: boolean; cash: number | null }>(list: T[]): T[] {
  const out = [...list].sort((a, b) => a.date.localeCompare(b.date) || Number(b.kind === 'Income') - Number(a.kind === 'Income'));
  let date = '', later = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    const x = out[i]!;
    if (x.date !== date) { date = x.date; later = 0; }
    if (x.done || x.cash === null) continue;
    out[i] = { ...x, cash: x.cash - later };
    later += x.kind === 'Income' ? x.usd : -x.usd;
  }
  return out;
}

export function stateOf(book: Workbook, today: string, canceled: CanceledCharge[] = [], prices: Prices = {}) {
  const now = toSerial(today), monday = mondayOf(today);
  const goal = (label: string, column = 'C') => book.get('Goals', `${column}${rowOf(book, 'Goals', label)}`);
  const list = (column: string) => { const out: string[] = []; for (let r = 5; r <= book.rows('Lists'); r++) if (s(book.get('Lists', `${column}${r}`))) out.push(s(book.get('Lists', `${column}${r}`))); return out; };
  const inBank = bankEntry(notesOf(book)), since = new Set(bankNow(book).since.map((x) => x.row)), beyond = extraIncome(book);
  const entries = entryRows(book).map((r) => {
    const c = (column: string) => book.get(ENTRIES, `${column}${r}`);
    return { row: r, date: day(c('A')), what: s(c('B')), type: s(c('C')), category: s(c('D')), account: s(c('E')), amount: n(c('F')), currency: s(c('G')), usd: n(c('I')), limit: n(c('L')), from: s(c('N')), bank: bankWay(cardEntry(book, r), inBank), since: since.has(r), extra: beyond.get(r) };
  });
  const counted = entries.filter((e) => e.date && e.limit).map((e) => ({ day: toSerial(e.date!), usd: e.limit }));
  const spent = (from: number, before: number) => counted.reduce((sum, e) => (e.day >= from && e.day < before ? sum + e.usd : sum), 0);
  const { facts, weeks } = weekly(book, today);
  // A plan that began in the middle of this week has money only for the days that are left.
  const began = toSerial(aboutOf(book).entriesFrom) + 183, counts = monday < weeks.start && began > monday && began <= monday + 6 ? began : monday, base = (facts.limit * (monday + 7 - counts)) / 7;
  const extra = (from: number, before: number) => entries.reduce((sum, e) => (e.extra?.on && e.date && toSerial(e.date) >= (counts > monday ? Math.max(from, counts) : from) && toSerial(e.date) < before ? sum + e.extra.usd : sum), 0);
  const over = carryOver(weeks, spent, facts, extra);
  const items = calendar(book).map(({ serial, ...x }) => ({ ...x, date: toDate(serial) }));
  const year = Number(s(book.get('Year', 'A1')));
  const about = aboutOf(book);
  const bank = bankNow(book), found = results(book), days = paydays(book);
  // The plan counts the paychecks from the last bank balance on. What they added already is shown here, so it counts once.
  const holds = new Map(heldAccounts(book).map((a) => [a.row, { ...a, now: a.held ? worthOn(a.held, a.each, days, prices, today, a.cash) : null }]));
  const more = (a: { row: number; amount: number; usd: number }) => { const later = holds.get(a.row)?.now?.later ?? 0; return { own: later, usd: !later ? 0 : currencyAt(book, a.row) === 'MXN' ? later / n(book.value('fx')) : later }; };
  const newer = [...holds.values()].reduce((sum, a) => ({ usd: sum.usd + more(a).usd, retired: sum.retired + (a.retirement ? more(a).usd : 0) }), { usd: 0, retired: 0 });
  return {
    today, year, payTimes: PAY[aboutOf(book).every].perMonth * 12, countries: about.countries, main: about.main, both: about.countries === 'both', everyText: PAY[about.every].text, week: { from: toDate(monday), to: toDate(monday + 6), limit: base + over.carry + over.extra, base, spent: spent(counts, monday + 7), counts: toDate(counts), days: monday + 7 - counts, start: toDate(weeks.start), ...over },
    fx: n(book.value('fx')), pay: n(book.value('pay')), living: n(book.value('living')), livingCurrency: s(book.value('living_cur')), payCurrency: s(book.value('pay_cur')),
    balance: { amount: round(n(book.value('cash_now')) + bank.change), currency: s(book.value('cash_now_cur')), date: day(book.value('cash_date')), checked: n(book.value('cash_now')), since: bank.since, usd: found.start + bank.usd, checks: notesOf(book).checks ?? [], ...bankParts(book, bank) },
    results: { ...found, worth: found.worth + bank.usd + newer.usd }, future: futureOf(book), subs: subscriptions(entries, notesOf(book).subs ?? {}, canceled, today), once: onceRows(book), upcoming: oneByOne(items), since: sinceBalance(book, now).map((x) => x.row),
    debts: debtsOf(book).map((d) => ({
      name: d.name, kind: d.kind, currency: d.currency, start: n(book.get('Debts', `D${d.row}`)), rate: n(book.get('Debts', `E${d.row}`)), owed: n(book.get('Debts', `F${d.row}`)), usd: n(book.get('Debts', `G${d.row}`)),
      free: typeof book.get('Debts', `I${d.row}`) === 'number' ? day(book.get('Debts', `I${d.row}`)) : s(book.get('Debts', `I${d.row}`)),
      months: Array.from({ length: 12 }, (_, i) => { const c = columnLetters(4 + i), p = book.get('Debts', `${c}${d.block + 3}`); return { plan: p === 'all' ? 'all' : n(p), fixed: book.formula('Debts', `${c}${d.block + 3}`) !== undefined, pays: n(book.get('Debts', `${c}${d.block + 4}`)), left: n(book.get('Debts', `${c}${d.block + 5}`)), interest: n(book.get('Debts', `${c}${d.block + 2}`)) }; }),
    })),
    assets: assets(book).map((a) => {
      if (a.row === 5) return { ...a, amount: round(a.amount + bank.change), usd: a.usd + bank.usd, retirement: false, investment: false, each: 0, held: null };
      const h = holds.get(a.row)!, x = more(a);
      return { ...a, amount: round(a.amount + x.own), usd: a.usd + x.usd, retirement: h.retirement, investment: h.investment, each: h.each, held: h.held ? { symbol: h.held.symbol ?? null, shares: h.held.shares ?? null, funds: h.now!.funds, base: h.held.base, pay: h.held.pay ?? null, added: h.now!.added, checks: h.now!.checks, market: h.now!.market, days: h.each ? days.filter((d) => d > h.held!.base.date && d <= today).map((d) => ({ date: d, skip: !!h.held!.skip?.includes(d) })) : [] } : null };
    }),
    goals: {
      main: [5, 6, 7].map((r) => ({ name: s(book.get('Goals', `A${r}`)), target: n(book.get('Goals', `B${r}`)), have: n(book.get('Goals', `C${r}`)), when: typeof book.get('Goals', `G${r}`) === 'number' ? day(book.get('Goals', `G${r}`)) : s(book.get('Goals', `G${r}`)) })),
      retire: ((r) => ({ ...r, ...retiredWith(r, newer.retired) }))({ age: n(goal('Your age')), at: n(goal('Age you want to retire')), monthly: n(goal('Monthly costs then')), goingIn: n(goal('Going in each month now')), have: n(goal('You have now')), need: n(goal('You need')), reach: n(goal('You would reach, at what goes in now')), add: n(goal('Add each month to get there')), times: n(goal('Years of costs to save')), growth: n(goal('Growth a year above inflation')) }),
      own: Array.from({ length: GOALS.last - GOALS.first + 1 }, (_, i) => GOALS.first + i).filter((r) => s(book.get('Goals', `A${r}`))).map((r) => ({ row: r, name: s(book.get('Goals', `A${r}`)), target: n(book.get('Goals', `B${r}`)), saved: n(book.get('Goals', `C${r}`)), currency: s(book.get('Goals', `E${r}`)), by: day(book.get('Goals', `G${r}`)), each: n(book.get('Goals', `H${r}`)) })),
    },
    left: (notesOf(book).left ?? []).flatMap((g) => { const row = g.ask && leftRow(book, g); return row ? [{ row, from: g.from, card: g.card ?? null }] : []; }),
    segments: notesOf(book).segments ?? {}, entries, twins: twins(book).map((p) => ({ typed: p.typed.row, line: p.line.row, why: p.fit.why })), categories: list('A'), accounts: list('D'),
  };
}

/** Rows of all-transactions.csv. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let field = '', quoted = false;
  text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) { if (c !== '"') field += c; else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1)!.push(field); field = ''; }
    else if (c === '\n') { rows.at(-1)!.push(field); field = ''; rows.push([]); }
    else if (c !== '\r') field += c;
  }
  if (field || rows.at(-1)!.length) rows.at(-1)!.push(field); else rows.pop();
  const [head = [], ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/**
 * New statement lines for Entries. A line that surely is something typed is joined to it, not added again. The others that may be
 * the same are added, and the app asks about them (see twins).
 */
export function statementEdits(book: Workbook, csv: string, mine: (what: string) => string | null = () => null): { edits: Edit[]; added: number; matched: number } {
  const items = itemsOf(book), known = new Set(items.map((x) => x.id)), removed = noted(book, REMOVED), fx = n(book.value('fx'));
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const rows = parseCsv(csv).filter((l) => l.Date! >= aboutOf(book).entriesFrom).sort((a, b) => compare(a.Date!, b.Date!) || compare(a.Account!, b.Account!) || compare(a.Description!, b.Description!) || Number(a.Amount) - Number(b.Amount));
  const seen = new Map<string, number>(), edits: Edit[] = [], ids = new Set<string>();
  const lines = rows.map((l, row) => {
    const key = [l.Date, l.Account, l.Description, l.Amount].join('|'), times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    const id = createHash('sha1').update(`${key}|${times}`).digest('hex').slice(0, 12), amount = Number(l.Amount), usd = Math.abs(Number(l.USD));
    ids.add(id);
    const type = l.Type === 'earning' ? 'Income' : l.Type !== 'expense' ? 'Not counted' : amount > 0 ? 'Money back' : l.Category!.startsWith('Mortgage') || l.Category === 'Car payment' || l.Category === 'Loan payment' ? 'Loan payment' : 'Spending';
    return {
      row, id, day: toSerial(l.Date!), what: l.Description!.replace(/\s+/g, ' ').trim().replace(/^[=+\-@]+/, ''), type, category: l.Category!, account: l.Account!, amount: Math.abs(amount), currency: l.Currency!,
      usd: l.Currency === 'MXN' ? usd || Math.abs(amount) / fx : Math.abs(amount), rate: usd >= 1 ? Math.round((Math.abs(Number(l.MXN)) / usd) * 1e4) / 1e4 : null,
    };
  });
  let fresh = lines.filter((l) => !known.has(l.id) && !removed.has(l.id));
  // A renamed account, or another file of the same days with other words, gives a line a new id. It is still the same line.
  const old = items.filter((x) => x.id && !ids.has(x.id));
  fresh = fresh.filter((l) => {
    const i = old.findIndex((x) => x.currency === l.currency && Math.abs(x.amount - l.amount) < 0.005 && side(x.type) === side(l.type) && (x.account === l.account ? Math.abs(x.day - l.day) <= 4 : x.day === l.day && x.what === l.what));
    if (i < 0) return true;
    edits.push({ sheet: ENTRIES, cell: `O${old.splice(i, 1)[0]!.row}`, value: l.id });
    return false;
  });
  const joined = pairs(items.filter((x) => !x.id), fresh, noted(book, DIFFERENT), (f) => f.certain), done = new Set(joined.map((p) => p.line));
  for (const { typed, line } of joined) {
    edits.push({ sheet: ENTRIES, cell: `N${typed.row}`, value: JOINED }, { sheet: ENTRIES, cell: `O${typed.row}`, value: line.id });
    if (!typed.account) edits.push({ sheet: ENTRIES, cell: `E${typed.row}`, value: line.account });
  }
  let row = nextEntry(book);
  const add = fresh.filter((l) => !done.has(l));
  for (const l of add) if (l.type === 'Spending' && LOOSE.has(l.category)) l.category = mine(l.what) ?? l.category; // What the person chose for that store.
  for (const l of add) edits.push(...newEntry(row++, { ...l, date: l.day, from: LINE }));
  edits.push(...listed(book, add.map((l) => l.category)));
  return { edits, added: add.length, matched: joined.length };
}

export type PictureLine = { date: string; what: string; type: string; category: string; account: string; amount: number; currency: Currency };
/** Lines read in screenshots, kept like typed ones, so the statement joins them later. `fills` are typed entries whose account is known now. */
export function pictureEdits(book: Workbook, lines: PictureLine[], fills: { row: number; account: string }[]): Edit[] {
  const items = itemsOf(book), fx = n(book.value('fx'));
  let row = nextEntry(book);
  return [
    ...fills.map(({ row: r, account }) => { const item = items.find((x) => x.row === r); if (!item || item.account) throw new Problem('Those entries changed. Read the screenshot again.'); return { sheet: ENTRIES, cell: `E${r}`, value: textOf(account, 'the account') }; }),
    ...listed(book, lines.map((l) => l.category)),
    ...lines.flatMap((l) => {
      if (!['Income', 'Spending', 'Money back', 'Loan payment', 'Not counted'].includes(l.type)) throw new Problem('Pick a type.');
      return newEntry(row++, { date: dateOf(l.date), what: textOf(String(l.what).replace(/^[\s=+\-@]+/, ''), 'what it was for'), type: l.type, category: textOf(l.category, 'a category'), account: String(l.account ?? '').slice(0, 80), amount: amountOf(l.amount), currency: currencyOf(l.currency), rate: fx, from: 'Screenshot' });
    }),
  ];
}

type Entry = Line & { from: string };
function itemsOf(book: Workbook): Entry[] {
  return entryRows(book).map((row) => {
    const c = (column: string) => book.get(ENTRIES, `${column}${row}`);
    return { row, day: n(c('A')), what: s(c('B')), type: s(c('C')), category: s(c('D')), account: s(c('E')), amount: n(c('F')), currency: s(c('G')), usd: n(c('I')), from: s(c('N')), id: s(c('O')) };
  });
}

/** Typed entries that may already be on a statement. Until there is an answer, both count. */
function twins(book: Workbook) {
  const items = itemsOf(book).filter((x) => x.day && side(x.type) !== 'moved');
  return pairs(items.filter((x) => !x.id), items.filter((x) => x.id && x.from === LINE), noted(book, DIFFERENT), () => true);
}
function twin(book: Workbook, typed: number, line: number) {
  const pair = twins(book).find((p) => p.typed.row === typed && p.line.row === line);
  if (!pair) throw new Problem('Those entries changed. Look at them again.');
  return pair;
}

/** Answers are kept in the hidden column of Entries, above the list, so undo and backups cover them. */
const noted = (book: Workbook, cell: string): Set<string> => new Set(s(book.get(ENTRIES, cell)).split(' ').filter(Boolean));
function note(book: Workbook, cell: string, text: string): Edit {
  const list = [...noted(book, cell).add(text)];
  while (list.join(' ').length > 32000) list.shift(); // A cell holds 32,767 characters.
  return { sheet: ENTRIES, cell, value: list.join(' ') };
}
