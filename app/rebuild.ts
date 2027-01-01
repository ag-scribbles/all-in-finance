// Changes the plan of a workbook that is in use. The workbook is made again from the new setup, and everything the person typed is copied over.
import { aboutOf, assets, debtsOf, type Edit, entryRows, notesOf, onceRows } from './model.ts';
import { buildWorkbook } from './build.ts';
import { type Asset, both, type Setup } from './setup.ts';
import { columnLetters, toDate, toSerial, type Value, Workbook } from './workbook.ts';

const TYPED = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'N', 'O'];
const num = (v: Value): number => (typeof v === 'number' ? v : 0);

/** The setup with the numbers the workbook has now. */
export function setupNow(book: Workbook, before: Setup): Setup {
  const monthly = new Map<string, number>(), sheet = 'Your numbers';
  for (let r = 5; r <= book.rows(sheet); r++) { const label = String(book.get(sheet, `A${r}`) ?? ''); if (label.endsWith(', a month')) monthly.set(label.slice(0, -9), num(book.get(sheet, `B${r}`))); }
  const once = onceRows(book), goal = (row: number) => num(book.get('Goals', `C${row}`)), debts = debtsOf(book), rows = assets(book).filter((a) => a.row > 5);
  const cash = num(book.value('cash_now')), month = Math.min(11, Math.max(0, Number(toDate(num(book.value('cash_date'))).slice(5, 7)) - 1));
  return {
    ...before, rate: num(book.value('fx')) || before.rate, cash, living: num(book.value('living')) || before.living, pay: { ...before.pay, amount: num(book.value('pay')) },
    incomes: before.incomes.map((b) => ({ ...b, amount: monthly.get(b.name) ?? b.amount })), bills: before.bills.map((b) => ({ ...b, amount: monthly.get(b.name) ?? b.amount })),
    // Its day can change in Plan.
    once: before.once.map((o) => { const named = once.filter((x) => x.name.startsWith(`${o.name}, `)), row = named.find((x) => x.date === o.date) ?? (named.length === 1 ? named[0] : undefined) ?? named.find((x) => x.name.endsWith(` ${Number(o.date.slice(8))}`)); return row ? { ...o, amount: row.amount, count: row.count, date: row.date ?? o.date } : o; }),
    debts: before.debts.map((d) => {
      const at = debts.find((x) => x.name === d.name);
      if (!at) return d;
      const plan = book.get('Debts', `${columnLetters(4 + month)}${at.block + 3}`);
      return { ...d, owed: num(book.get('Debts', `F${at.row}`)), rate: Math.round(num(book.get('Debts', `E${at.row}`)) * 1e4) / 100, ...(d.kind === 'loan' && typeof plan === 'number' && plan > 0 ? { payment: plan } : {}) };
    }),
    assets: rows.map((a): Asset => { const kind = book.get('Net worth', `H${a.row}`); return { name: a.name, kind: kind === 'Retirement' || kind === 'Investment' ? kind : 'Other', amount: a.amount, currency: a.currency === 'MXN' ? 'MXN' : 'USD', growth: Math.round(num(book.get('Net worth', `F${a.row}`)) * 1e4) / 100, each: num(book.get('Net worth', `G${a.row}`)) }; }),
    retire: { age: goal(10) || null, at: goal(11) || before.retire.at, monthly: Math.round(goal(12) * (both(before) && before.main === 'MXN' ? num(book.value('fx')) : 1) * 100) / 100 },
  };
}

/** Makes the workbook again. `newYear` starts another year: entries and goals stay, and the plan begins again. */
export function rebuild(old: Workbook, before: Setup, next: Setup, newYear = false): { bytes: Uint8Array; replan: boolean } {
  const accounts: string[] = [];
  for (let r = 5; r <= 34; r++) { const v = old.get('Lists', `D${r}`); if (v) accounts.push(String(v)); }
  const made = buildWorkbook(next, accounts), was = buildWorkbook(before).layout, now = made.layout, edits: Edit[] = [];
  const set = (sheet: string, cell: string, value: Value) => edits.push({ sheet, cell, value });
  const copy = (sheet: string, cell: string, to = cell) => set(sheet, to, old.get(sheet, cell));
  const keepFrom = newYear ? `${next.year - 1}-10-01` : null, one = next.countries !== before.countries;

  // ---------- entries and lists
  let row = 5;
  for (const r of entryRows(old)) {
    const date = old.get('Entries', `A${r}`);
    if (keepFrom && typeof date === 'number' && toDate(date) < keepFrom) continue;
    // With another set of currencies, the old rates mean nothing.
    for (const c of TYPED) set('Entries', `${c}${row}`, c === 'H' && one ? null : old.get('Entries', `${c}${r}`));
    row++;
  }
  // Totals inside the workbook are in pesos for someone who only has pesos, and in dollars for everyone else.
  const rate = both(next) ? next.rate : num(old.value('fx')) > 1 ? num(old.value('fx')) : next.rate, pesos = (s: Setup) => s.countries === 'MX';
  const base = pesos(before) === pesos(next) ? 1 : pesos(next) ? rate : 1 / rate;
  for (const c of ['O1', 'O2']) copy('Entries', c);
  if (base === 1) copy('Entries', 'O3'); // Closed weeks have amounts of the old currency.
  const live: [Value, Value][] = [];
  for (let r = 5; r <= 64; r++) if (old.get('Lists', `A${r}`)) live.push([old.get('Lists', `A${r}`), old.get('Lists', `B${r}`)]);
  const mine = new Set(live.map(([c]) => c)), fresh = [...next.bills, ...next.incomes].map((b) => b.category).filter((c) => !mine.has(c));
  [...live, ...[...new Set(fresh)].map((c): [Value, Value] => [c, 'No'])].slice(0, 60).forEach(([c, yes], i) => { set('Lists', `A${5 + i}`, c); set('Lists', `B${5 + i}`, yes); });
  const notes = notesOf(old), names = new Set(next.debts.map((d) => d.name));
  const cards = next.debts.filter((d) => d.kind === 'card').map((d) => {
    const saved = notes.cards.find((c) => c.debt === d.name), then = before.debts.find((x) => x.name === d.name);
    // A date changed in the setup wins over the one the card had.
    return { ...saved, debt: d.name, ...(saved?.account ?? d.account ? { account: saved?.account ?? d.account } : {}), ...(d.closes !== then?.closes || !saved?.closes ? (d.closes ? { closes: d.closes } : {}) : {}), ...(d.day !== then?.day || !saved?.due ? { due: d.day } : {}) };
  });
  set('Lists', 'N1', JSON.stringify({ ...notes, cards, plans: notes.plans.filter((p) => names.has(p.debt)) }));
  const wishes = String(old.get('Lists', 'N2') ?? '');
  if (wishes && base !== 1) {
    const w = JSON.parse(wishes) as { cost?: number | null; invest?: number | null };
    for (const k of ['cost', 'invest'] as const) if (typeof w[k] === 'number') w[k] = Math.round(w[k] * base * 100) / 100;
    set('Lists', 'N2', JSON.stringify(w));
  } else copy('Lists', 'N2');
  const about = { ...JSON.parse(String(new Workbook(made.bytes).get('Lists', 'N3'))), entriesFrom: keepFrom ?? aboutOf(old).entriesFrom };
  set('Lists', 'N3', JSON.stringify(about));

  // ---------- goals
  for (const r of [13, 14]) copy('Goals', `C${r}`);
  for (let r = 25; r <= 36; r++) for (const c of ['A', 'B', 'C', 'E', 'G']) copy('Goals', `${c}${r}`);
  for (const [name, r] of now.assets) { const from = was.assets.get(name) ?? assets(old).find((a) => a.name === name)?.row; if (from) copy('Net worth', `I${from}`, `I${r}`); }

  let changed = newYear;
  if (!newYear) {
    const at = (name: string) => old.named(name), book = new Workbook(made.bytes);
    for (const name of ['cash_now', 'cash_date']) { const to = book.named(name), from = at(name); 
      const value = old.get(from.sheet, from.cell);
      set(to.sheet, to.cell, name === 'cash_now' && before.main !== next.main ? Math.round(num(value) * (next.main === 'MXN' ? rate : 1 / rate) * 100) / 100 : value);
    }
    book.close();
    for (let m = 0; m < 12; m++) copy('Net worth', `${columnLetters(2 + m)}${was.worth + 2}`, `${columnLetters(2 + m)}${now.worth + 2}`);

    // ---------- calendar: what was paid, moved or added by hand
    const places = new Map(now.calendar.map((x, i) => [`${x.what}|${x.date}`, 5 + i]));
    was.calendar.forEach((x, i) => {
      const from = 5 + i, to = places.get(`${x.what}|${x.date}`);
      if (!to) return;
      if (old.get('Calendar', `H${from}`) === 'Yes') set('Calendar', `H${to}`, 'Yes');
      const date = old.get('Calendar', `A${from}`);
      if (typeof date === 'number' && old.formula('Calendar', `A${from}`) === undefined && date !== toSerial(x.date)) set('Calendar', `A${to}`, date);
      if (old.formula('Calendar', `D${from}`) === undefined && typeof x.amount === 'string') copy('Calendar', `D${from}`, `D${to}`);
    });
    let free = 5 + now.calendar.length;
    for (let r = 5 + was.calendar.length; r <= old.rows('Calendar'); r++) {
      if (!old.get('Calendar', `B${r}`) && !old.get('Calendar', `A${r}`)) continue;
      for (const c of ['A', 'B', 'C', 'D', 'E', 'H']) copy('Calendar', `${c}${r}`, `${c}${free}`);
      free++;
    }

    // ---------- debts
    for (const d of next.debts) {
      const from = debtsOf(old).find((x) => x.name === d.name), to = now.debts.get(d.name)!, then = before.debts.find((x) => x.name === d.name);
      if (!from || !then) { changed ||= d.kind === 'card'; continue; }
      copy('Debts', `D${from.row}`, `D${to.row}`);
      const same = (['payment', 'day', 'full', 'rate', 'fee'] as const).every((k) => then[k] === d[k]), month = toDate(num(old.value('cash_date'))), first = Number(month.slice(0, 4)) < next.year ? 0 : Number(month.slice(5, 7)) - 1;
      if (!same && d.kind === 'card') changed = true;
      for (let m = 0; m < 12; m++) {
        const c = columnLetters(4 + m);
        if (same || m < first) copy('Debts', `${c}${from.block + 3}`, `${c}${to.block + 3}`);
        copy('Debts', `${c}${from.block + 6}`, `${c}${to.block + 6}`);
      }
    }
  }
  const book = new Workbook(made.bytes);
  book.set(edits);
  const bytes = book.bytes();
  book.close();
  return { bytes, replan: changed && !newYear && next.debts.some((d) => d.kind === 'card') };
}
