// Makes the Excel workbook of a new plan from setup.json. The app reads it, and calculates with its formulas.
import type { Currency } from '../src/types.ts';
import { addDays } from '../src/text.ts';
import { type AboutBook, PLAN_CATEGORIES, LIVING_CATEGORIES } from './categories.ts';
import { planCards } from './planner.ts';
import { both, dayIn, monthly, PAY, paydays, type Setup, sinceOf } from './setup.ts';
import { columnLetters as L, toSerial } from './workbook.ts';
import { Sheet, type Style, writeXlsx } from './xlsx.ts';

const FIRST = 5, LAST = 3000;
const MONEY = '$#,##0;-$#,##0;"-"', CENTS = '$#,##0.00;-$#,##0.00;"-"', DAY = 'mmm d, yyyy', MONTH = 'mmm yyyy', PERCENT = '0.0%;-0.0%;"-"';
const GRAY = '6B7280', WHITE = 'FFFFFF', NAVY = '1F3A5F', INPUT = 'FFF9C4', BAND = 'EAF0F7', RED = 'FDE2E1';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const TYPES = ['Income', 'Spending', 'Money back', 'Loan payment', 'Not counted'];
/** Free rows at the end of a list, for what the person adds. */
const SPARE = 80, SPARE_ASSETS = 8;

export type CalendarLine = { date: string; what: string; kind: 'Income' | 'Bill' | 'Debt payment'; amount: string | number; currency: string; link?: string; category: string };
export type Layout = { calendar: CalendarLine[]; debts: Map<string, { row: number; block: number }>; assets: Map<string, number>; bills: Map<string, number>; once: Map<string, number>; worth: number };

export function buildWorkbook(setup: Setup, accounts: string[] = []): { bytes: Uint8Array; layout: Layout } {
  const { year: YEAR, from: START } = setup, TWO = both(setup), ONE = TWO ? 'USD' : setup.main;
  const names = new Map<string, string>(), book: Sheet[] = [];
  const sheet = (name: string, tab: string) => { const s = new Sheet(name, tab); book.push(s); return s; };
  const BLUE = '2A78D6', GOLD = 'E8B923', QUIET = '9CA3AF';
  const summary = sheet('Summary', BLUE), entries = sheet('Entries', GOLD), weeksSheet = sheet('Weeks', BLUE), yearSheet = sheet('Year', BLUE), calendar = sheet('Calendar', GOLD), debtSheet = sheet('Debts', GOLD), worthSheet = sheet('Net worth', GOLD), goals = sheet('Goals', GOLD), numbers = sheet('Your numbers', GOLD), cashSheet = sheet('Cash by day', QUIET), lists = sheet('Lists', QUIET);

  /** A calculated cell or a label. */
  const put = (ws: Sheet, ref: string, value: string | number | null, format?: string, more: Style = {}) => {
    const label = typeof value === 'string' && !more.align && !more.wrap && !format && (more.size ?? 10) <= 10;
    ws.put(ref, value, { ...(format ? { format } : {}), ...(label ? { align: 'left', indent: true } : (format === DAY || format === MONTH) && !more.align ? { align: 'left' } : {}), ...more });
  };
  /** A cell the person fills in: yellow, blue text. What they wrote is never a formula. */
  const typed = (ws: Sheet, ref: string, value: string | number | null, format?: string, more: Style = {}) => put(ws, ref, typeof value === 'string' && !value.startsWith('=') ? `'${value}` : value, format, { color: '0000FF', fill: INPUT, border: 'line', ...more });
  /** Text from the setup that is shown as it is. */
  const plain = (ws: Sheet, ref: string, value: string, more: Style = {}) => put(ws, ref, `'${value}`, undefined, more);
  const title = (ws: Sheet, text: string, note: string) => { put(ws, 'A1', text, undefined, { bold: true, size: 16 }); put(ws, 'A2', note, undefined, { color: GRAY }); ws.heights.set(1, 26); };
  const header = (ws: Sheet, row: number, labels: (string | number)[], height = 30, format?: string) => { labels.forEach((l, i) => put(ws, `${L(1 + i)}${row}`, l, typeof l === 'number' ? format : undefined, { bold: true, color: WHITE, fill: NAVY, align: 'center', wrap: true })); ws.heights.set(row, height); };
  const choose = (ws: Sheet, cells: string, formula: string, strict = true) => ws.lists.push({ cells, formula, strict });
  const edge = (ws: Sheet, refs: string[], border: 'line' | 'top') => { for (const ref of refs) ws.restyle(ref, { border }); };
  const name = (label: string, ref: string) => names.set(label, ref);
  const months = Array.from({ length: 12 }, (_, m) => toSerial(`${YEAR}-${String(m + 1).padStart(2, '0')}-01`));
  const DECEMBER = `DATE(${YEAR},12,31)`, START_CELL = `DATE(${Number(START.slice(0, 4))},${Number(START.slice(5, 7))},${Number(START.slice(8))})`;

  // ---------- Lists
  title(lists, 'Lists', 'These fill the drop-down menus. Add your own at the bottom of each list.');
  header(lists, 4, ['Category', 'Counts toward your weekly limit?', '', 'Account', '', 'Type', '', 'Kind', '', 'Currency']);
  const own = [...new Set([...setup.bills, ...setup.incomes].map((b) => b.category))].filter((c) => ![...LIVING_CATEGORIES, ...PLAN_CATEGORIES].includes(c));
  const categories = [...LIVING_CATEGORIES, ...own, ...PLAN_CATEGORIES];
  for (let i = 0; i < 60; i++) { const c = categories[i] ?? null; typed(lists, `A${5 + i}`, c); typed(lists, `B${5 + i}`, c === null ? null : LIVING_CATEGORIES.includes(c) ? 'Yes' : 'No', undefined, { align: 'center' }); }
  const known = [...new Set([...accounts, ...setup.debts.flatMap((d) => d.account ?? []), 'Cash'])].sort();
  for (let i = 0; i < 30; i++) typed(lists, `D${5 + i}`, known[i] ?? null);
  TYPES.forEach((t, i) => put(lists, `F${5 + i}`, t));
  ['Income', 'Bill', 'Debt payment'].forEach((t, i) => put(lists, `H${5 + i}`, t));
  (TWO ? ['USD', 'MXN'] : [ONE]).forEach((t, i) => put(lists, `J${5 + i}`, t));
  const CURRENCIES = TWO ? 'Lists!$J$5:$J$6' : 'Lists!$J$5:$J$5';
  choose(lists, 'B5:B64', '"Yes,No"');
  lists.widths = [36, 20, 3, 32, 3, 16, 3, 16, 3, 12];
  const about: AboutBook = { every: setup.pay.every, countries: setup.countries, main: setup.main, monthly: [...setup.bills, ...setup.incomes].map((b) => b.name), keep: setup.keep, entriesFrom: addDays(START, -183) };
  // The app's own notes: the cards, what the person chose for the projections, and the facts above.
  lists.text('N1', JSON.stringify({ cards: setup.debts.filter((d) => d.kind === 'card').map((d) => ({ debt: d.name, ...(d.account ? { account: d.account } : {}), ...(d.closes ? { closes: d.closes } : {}), due: d.day })), plans: [], gone: [], names: {} }));
  lists.text('N3', JSON.stringify(about));
  lists.hiddenColumns.add('N');

  // ---------- Your numbers
  title(numbers, 'Your numbers', 'Change the yellow cells. Every other sheet uses them.');
  header(numbers, 4, ['What', 'Amount', 'Currency', 'About']);
  const inputs: [key: string, label: string, value: number, format: string, currency: Currency | '', note: string][] = [
    ['cash_now', 'Cash in the bank', setup.cash, CENTS, setup.main, 'All your accounts together. Type it again whenever you check your bank, with the date below.'],
    ['cash_date', 'Date of that balance', toSerial(START), DAY, '', 'The plan counts cash from this day on.'],
    ['fx', 'Pesos per dollar', setup.rate, '0.00', '', 'Used for anything without its own rate.'],
    ['pay', 'Each paycheck', setup.pay.amount, CENTS, setup.pay.currency, `What reaches your bank, after taxes, ${PAY[setup.pay.every].text}.`],
    ['living', 'Living costs a month', setup.living, CENTS, setup.main, 'Food, gas, shopping and subscriptions. It sets your weekly limit.'],
  ];
  const paid = paydays(setup), steady = setup.pay.every === 'week' || setup.pay.every === '2weeks';
  if (steady && paid[0]) inputs.splice(4, 0, ['payday', 'First payday', toSerial(paid[0]), DAY, '', `One paycheck ${PAY[setup.pay.every].text} from here.`]);
  let r = 5;
  for (const [key, label, value, format, currency, note] of inputs) {
    put(numbers, `A${r}`, label, undefined, { border: 'line' });
    typed(numbers, `B${r}`, value, format);
    if (currency) typed(numbers, `C${r}`, currency, undefined, { align: 'center' }); else put(numbers, `C${r}`, null, undefined, { border: 'line' });
    put(numbers, `D${r}`, note, undefined, { color: GRAY, border: 'line' });
    name(key, `'Your numbers'!$B$${r}`);
    if (currency) name(`${key}_cur`, `'Your numbers'!$C$${r}`);
    if (key === 'fx' && !TWO) numbers.hiddenRows.add(r);
    r++;
  }
  const billRow = new Map<string, number>(), onceRow = new Map<string, number>();
  for (const b of [...setup.bills, ...setup.incomes]) {
    plain(numbers, `A${r}`, `${b.name}, a month`, { border: 'line' });
    typed(numbers, `B${r}`, b.amount, CENTS); typed(numbers, `C${r}`, b.currency, undefined, { align: 'center' });
    put(numbers, `D${r}`, `${setup.incomes.includes(b) ? 'Arrives' : 'Paid'} on day ${b.day}.`, undefined, { color: GRAY, border: 'line' });
    billRow.set(b.name, r++);
  }
  r++;
  header(numbers, r, ['Money that comes once', 'Amount', 'Currency', 'Count it?']); r++;
  for (const x of setup.once) {
    const [, m, d] = x.date.split('-').map(Number) as [number, number, number], label = `${x.name}, ${MONTHS[m - 1]!.slice(0, 3)} ${d}`;
    if (onceRow.has(label)) continue;
    plain(numbers, `A${r}`, label, { border: 'line' });
    typed(numbers, `B${r}`, x.amount, CENTS); typed(numbers, `C${r}`, x.currency, undefined, { align: 'center' });
    typed(numbers, `D${r}`, x.count ? 'Yes' : 'No'); choose(numbers, `D${r}`, '"Yes,No"');
    if (x.out) put(numbers, `E${r}`, 'Money out', undefined, { color: GRAY });
    onceRow.set(label, r++);
  }
  choose(numbers, `C5:C${r}`, CURRENCIES);
  put(numbers, `A${r + 1}`, 'How these sheets count', undefined, { bold: true });
  ['A purchase on a card counts as spending on the day you buy. Paying the card later is "Not counted", so nothing counts twice.', 'The plan adds what you pay toward what you owe on cards, because that money leaves your bank.', 'Interest here is added once a month, so it can differ a little from your bank.'].forEach((t, i) => { numbers.merged.push(`A${r + 2 + i}:D${r + 2 + i}`); put(numbers, `A${r + 2 + i}`, `• ${t}`, undefined, { wrap: true, top: true }); });
  numbers.widths = [34, 16, 12, 78, 24, 12];
  put(numbers, 'E1', `Living costs a day, ${ONE}:`, undefined, { size: 8, color: QUIET, align: 'right' });
  put(numbers, 'F1', '=IF(living_cur="MXN",living/fx,living)*12/365', CENTS, { size: 8, color: QUIET });
  name('living_day', "'Your numbers'!$F$1");

  // ---------- Entries
  title(entries, 'Entries', 'Type each income and expense in the yellow columns, on the next empty row. Always use positive amounts. Your statements are added here by the app.');
  header(entries, 4, ['Date', 'What for', 'Type', 'Category', 'Account', 'Amount', 'Currency', 'Pesos per dollar (optional)', ONE, 'MXN', 'Week of', 'Counts toward weekly limit', 'Check', 'From', 'Statement line'], 44);
  put(entries, 'G3', 'Next empty row:', undefined, { color: GRAY, align: 'right' });
  const next = `(${FIRST}+COUNT(A${FIRST}:A${LAST}))`;
  put(entries, 'H3', `=HYPERLINK("#Entries!A"&${next},"Go to row "&${next})`, undefined, { color: BLUE });
  const entryStyle = (c: number): Style => ({ color: c <= 8 ? '0000FF' : '1F2937', ...(c <= 8 ? { fill: INPUT } : {}), border: 'line', ...({ 1: { format: DAY }, 6: { format: CENTS }, 8: { format: '0.00' }, 9: { format: CENTS }, 10: { format: CENTS }, 11: { format: DAY }, 12: { format: CENTS } }[c] ?? {}), ...(c === 1 || c === 11 ? { align: 'left' } : c === 7 ? { align: 'center' } : {}), ...([2, 3, 4, 5, 13, 14].includes(c) ? { align: 'left', indent: true } : {}) });
  const entryStyles = Array.from({ length: 16 }, (_, c) => entryStyle(c));
  for (let row = FIRST; row <= LAST; row++) {
    const done = `OR(A${row}="",F${row}="")`;
    const formulas: Record<number, string> = {
      9: `=IF(${done},"",IF(G${row}="MXN",F${row}/IF(H${row}="",fx,H${row}),F${row}))`,
      10: `=IF(${done},"",IF(G${row}="MXN",F${row},F${row}*IF(H${row}="",fx,H${row})))`,
      11: `=IF(A${row}="","",A${row}-WEEKDAY(A${row},3))`,
      12: `=IF(${done},"",IF(IFERROR(INDEX(Lists!$B$5:$B$64,MATCH(D${row},Lists!$A$5:$A$64,0)),"Yes")="No",0,IF(C${row}="Spending",I${row},IF(C${row}="Money back",-I${row},0))))`,
      13: `=IF(COUNTA(A${row}:G${row})=0,"",IF(OR(A${row}="",C${row}="",F${row}="",G${row}=""),"Add the date, type, amount and currency",IF(NOT(AND(ISNUMBER(A${row}),ISNUMBER(F${row}))),"Date and amount must be numbers",IF(F${row}<0,"Use a positive amount",""))))`,
    };
    for (let c = 1; c <= 15; c++) entries.put(`${L(c)}${row}`, formulas[c] ?? null, entryStyles[c]);
  }
  const span = (c: string) => `${c}${FIRST}:${c}${LAST}`, E = (c: string) => `Entries!$${c}$${FIRST}:$${c}$${LAST}`;
  choose(entries, span('C'), 'Lists!$F$5:$F$9'); choose(entries, span('D'), 'Lists!$A$5:$A$64', false); choose(entries, span('E'), 'Lists!$D$5:$D$34', false); choose(entries, span('G'), CURRENCIES);
  entries.rules.push({ cells: `A${FIRST}:N${LAST}`, formula: `$C${FIRST}="Not counted"`, style: { color: QUIET } }, { cells: span('M'), formula: `LEN($M${FIRST})>0`, style: { fill: RED } });
  entries.freeze = `C${FIRST}`; entries.filter = `A4:N${LAST}`;
  entries.widths = [13, 44, 14, 32, 30, 13, 10, 13, 13, 14, 13, 14, 26, 22];
  entries.hiddenColumns.add('O');
  if (!TWO) for (const c of ['H', 'J']) entries.hiddenColumns.add(c);

  // ---------- Debts
  title(debtSheet, 'Debts', 'Type a new "Real balance" when a statement arrives, and change what you plan to pay each month. Write all to pay a debt off. Amounts are in each debt\'s own currency.');
  header(debtSheet, 4, ['Debt', 'Kind', 'Currency', 'Owed at the start', 'Interest a year', 'Owed now', `Owed now, ${ONE}`, 'Owed now, MXN', 'Paid off in']);
  const { debts } = setup, D1 = 5, D2 = 4 + debts.length, layoutDebts = new Map(debts.map((d, i) => [d.name, { row: 5 + i, block: 9 + debts.length + i * 8 }]));
  const firstMonth = (d: (typeof debts)[number]) => Array.from({ length: 12 }, (_, i) => i).find((i) => dayIn(YEAR, i, d.day) >= sinceOf(START, d)) ?? 12;
  const plans = planCards(setup);
  const C0 = 4; // January is column D.
  debts.forEach((d) => {
    const { row, block: b } = layoutDebts.get(d.name)!, reals = `$D$${b + 6}:$O$${b + 6}`, lefts = `$D$${b + 5}:$O$${b + 5}`, first = firstMonth(d);
    plain(debtSheet, `A${row}`, d.name, { border: 'line', bold: true }); put(debtSheet, `B${row}`, d.kind === 'card' ? 'Card' : 'Loan', undefined, { border: 'line' }); put(debtSheet, `C${row}`, d.currency, undefined, { border: 'line', align: 'center' });
    typed(debtSheet, `D${row}`, d.owed, CENTS); typed(debtSheet, `E${row}`, d.rate / 100, '0.00%;-0.00%;"-"');
    // The latest month that is over by the cash date, or has a real balance typed.
    const latest = `MAX(IF(YEAR(cash_date)=${YEAR},MONTH(cash_date)-1,IF(YEAR(cash_date)>${YEAR},12,0)),IFERROR(MATCH(9E+99,${reals}),0))`;
    put(debtSheet, `F${row}`, `=IF(${latest}=0,D${row},IF(INDEX(${reals},MAX(1,${latest}))<>"",INDEX(${reals},MAX(1,${latest})),INDEX(${lefts},MAX(1,${latest}))))`, CENTS, { border: 'line' });
    put(debtSheet, `G${row}`, `=IF(C${row}="MXN",F${row}/fx,F${row})`, MONEY, { border: 'line' }); put(debtSheet, `H${row}`, `=G${row}*fx`, MONEY, { border: 'line' });
    if (d.kind === 'card') put(debtSheet, `I${row}`, `=IF(COUNTIF(${lefts},"<0.5")=0,"After ${YEAR}",INDEX($D$${b}:$O$${b},13-COUNTIF(${lefts},"<0.5")))`, MONTH, { border: 'line', align: 'right' });
    else {
      const pays = `(O${b + 3}-${d.fee})`, rate = `E${row}/12`;
      put(debtSheet, `I${row}`, `=IF(O${b + 5}<0.5,"${YEAR}",IF(${pays}<=O${b + 5}*${rate},"Payment is too low",EDATE($O$${b},ROUNDUP(IF(E${row}=0,O${b + 5}/${pays},NPER(${rate},-${pays},O${b + 5})),0))))`, MONTH, { border: 'line', align: 'right' });
    }
    plain(debtSheet, `A${b}`, d.name, { bold: true, fill: BAND });
    for (let c = 2; c <= 15; c++) debtSheet.restyle(`${L(c)}${b}`, { fill: BAND });
    put(debtSheet, `B${b}`, d.currency, undefined, { bold: true, fill: BAND, align: 'center' });
    ['Owed when the month starts', 'Interest and fees', 'You plan to pay', 'You pay', 'Left when the month ends', 'Real balance (type it)'].forEach((label, k) => put(debtSheet, `A${b + 1 + k}`, label, undefined, k === 4 ? { bold: true } : { color: GRAY }));
    for (let m = 0; m < 12; m++) {
      const c = L(C0 + m), before = L(C0 + m - 1), due = `${c}${b + 1}+${c}${b + 2}`;
      put(debtSheet, `${c}${b}`, months[m]!, 'mmm', { bold: true, fill: BAND, align: 'right' });
      put(debtSheet, `${c}${b + 1}`, m === 0 ? `=$D$${row}` : `=IF(${before}${b + 6}<>"",${before}${b + 6},${before}${b + 5})`, CENTS);
      // A card that is paid in full has no interest. Before the first payment, the balance does not move.
      put(debtSheet, `${c}${b + 2}`, m < first || d.full ? 0 : `=IF(${c}${b + 1}<0.5,0,${c}${b + 1}*$E$${row}/12+${d.fee})`, CENTS);
      typed(debtSheet, `${c}${b + 3}`, m < first ? 0 : d.kind === 'loan' ? d.payment : plans.get(d.name)![m]!, CENTS, { align: 'right' });
      put(debtSheet, `${c}${b + 4}`, `=IF(${c}${b + 3}="all",${due},MIN(${c}${b + 3},${due}))`, CENTS);
      put(debtSheet, `${c}${b + 5}`, `=${due}-${c}${b + 4}`, CENTS, { bold: true });
      typed(debtSheet, `${c}${b + 6}`, null, CENTS);
    }
  });
  const T = D2 + 1, sumDebts = (what: string) => (debts.length ? what : '0');
  put(debtSheet, `A${T}`, 'Total', undefined, { bold: true, border: 'top' });
  edge(debtSheet, ['B', 'C', 'D', 'E', 'F', 'I'].map((c) => `${c}${T}`), 'top');
  put(debtSheet, `G${T}`, `=${sumDebts(`SUM(G${D1}:G${D2})`)}`, MONEY, { bold: true, border: 'top' }); put(debtSheet, `H${T}`, `=G${T}*fx`, MONEY, { bold: true, border: 'top' });
  put(debtSheet, `A${T + 1}`, 'Cards only', undefined, { border: 'line' });
  put(debtSheet, `G${T + 1}`, `=${sumDebts(`SUMIF(B${D1}:B${D2},"Card",G${D1}:G${D2})`)}`, MONEY); put(debtSheet, `H${T + 1}`, `=G${T + 1}*fx`, MONEY);
  name('cards_now', `Debts!$G$${T + 1}`);
  debtSheet.freeze = 'B5'; debtSheet.widths = [30, 9, 10, ...Array<number>(12).fill(14)];
  const inOne = (ref: string, currency: string) => `${ref}${currency === 'MXN' ? '/fx' : ''}`;

  // ---------- Calendar
  title(calendar, 'Calendar', 'Every paycheck and payment of the plan. Change a date if you pay on another day. Add your own at the bottom, such as a trip or a repair. Pick "Yes" under Done when it is already in the bank balance you typed.');
  header(calendar, 4, ['Date', 'What', 'Kind', 'Amount', 'Currency', ONE, 'MXN', 'Done?', `Cash at the end of that day, ${ONE}`, 'Category'], 44);
  const lines: (CalendarLine & { order: number })[] = [];
  paid.forEach((date) => lines.push({ order: 0, date, what: 'Paycheck', kind: 'Income', amount: '=pay', currency: '=pay_cur', category: 'Salary', ...(steady ? { link: `=payday+${toSerial(date) - toSerial(paid[0]!)}` } : {}) }));
  const from = (row: number, column = 'B') => `'Your numbers'!$${column}$${row}`;
  for (const b of setup.incomes) for (const date of monthly(b.day, sinceOf(START, b), YEAR)) lines.push({ order: 0, date, what: b.name, kind: 'Income', amount: `=${from(billRow.get(b.name)!)}`, currency: `=${from(billRow.get(b.name)!, 'C')}`, category: b.category });
  for (const b of setup.bills) for (const date of monthly(b.day, sinceOf(START, b), YEAR)) lines.push({ order: 1, date, what: b.name, kind: 'Bill', amount: `=${from(billRow.get(b.name)!)}`, currency: `=${from(billRow.get(b.name)!, 'C')}`, category: b.category });
  for (const x of setup.once) {
    const [, m, d] = x.date.split('-').map(Number) as [number, number, number], row = onceRow.get(`${x.name}, ${MONTHS[m - 1]!.slice(0, 3)} ${d}`)!;
    if (x.date >= START) lines.push({ order: x.out ? 1 : 0, date: x.date, what: x.name, kind: x.out ? 'Bill' : 'Income', amount: `=IF(${from(row, 'D')}="Yes",${from(row)},0)`, currency: `=${from(row, 'C')}`, category: x.out ? 'Other' : /bonus|aguinaldo/i.test(x.name) ? 'Bonus' : /stock|acciones|\brsus?\b/i.test(x.name) ? 'Stock plan sale' : 'Other income' });
  }
  for (const d of debts) for (let m = firstMonth(d); m < 12; m++) lines.push({ order: 2, date: dayIn(YEAR, m, d.day), what: d.name, kind: 'Debt payment', amount: `=Debts!${L(C0 + m)}$${layoutDebts.get(d.name)!.block + 4}`, currency: d.currency, category: d.kind === 'card' ? 'Card payment' : loanCategory(d.name) });
  lines.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || (a.what < b.what ? -1 : 1));
  const CAL = 4 + lines.length + SPARE, K = (c: string) => `Calendar!$${c}$5:$${c}$${CAL}`;
  for (let i = 0; i < lines.length + SPARE; i++) {
    const row = 5 + i, x = lines[i];
    if (x?.link) put(calendar, `A${row}`, x.link, DAY, { border: 'line' }); else typed(calendar, `A${row}`, x ? toSerial(x.date) : null, DAY, { align: 'left' });
    if (x) { plain(calendar, `B${row}`, x.what, { border: 'line' }); put(calendar, `C${row}`, x.kind, undefined, { border: 'line' }); put(calendar, `D${row}`, x.amount, CENTS, { border: 'line' }); put(calendar, `E${row}`, x.currency, undefined, { align: 'center', border: 'line' }); }
    else { typed(calendar, `B${row}`, null); typed(calendar, `C${row}`, null); typed(calendar, `D${row}`, null, CENTS); typed(calendar, `E${row}`, null, undefined, { align: 'center' }); }
    put(calendar, `F${row}`, `=IF(OR(A${row}="",D${row}=""),"",IF(E${row}="MXN",D${row}/fx,D${row}))`, CENTS, { border: 'line' });
    put(calendar, `G${row}`, `=IF(F${row}="","",F${row}*fx)`, CENTS, { border: 'line' });
    typed(calendar, `H${row}`, null, undefined, { align: 'center' });
    put(calendar, `I${row}`, `=IF(OR(F${row}="",A${row}<cash_date),"",IFERROR(INDEX('Cash by day'!$E$5:$E$404,MATCH(A${row},'Cash by day'!$A$5:$A$404,0)),""))`, MONEY, { border: 'line' });
    plain(calendar, `J${row}`, x?.category ?? '');
  }
  choose(calendar, `C5:C${CAL}`, 'Lists!$H$5:$H$7'); choose(calendar, `E5:E${CAL}`, CURRENCIES); choose(calendar, `H5:H${CAL}`, '"Yes"');
  calendar.rules.push({ cells: `A5:I${CAL}`, formula: '$H5="Yes"', style: { color: QUIET, strike: true } }, { cells: `I5:I${CAL}`, formula: 'AND(ISNUMBER($I5),$I5<0)', style: { fill: RED, color: 'B42318', bold: true } }, { cells: `B5:C${CAL}`, formula: '$C5="Income"', style: { color: '15803D', bold: true } });
  calendar.freeze = 'C5'; calendar.filter = `A4:I${CAL}`; calendar.widths = [14, 32, 15, 14, 10, 14, 14, 9, 18, 14]; calendar.hiddenColumns.add('J');
  const plan = (kind: string, a: string, b: string) => `SUMIFS(${K('F')},${K('C')},"${kind}",${K('A')},">="&${a},${K('A')},"<="&${b})`;
  const actual = (type: string, a: string, b: string, column = 'I') => `SUMIFS(${E(column)},${E('C')},"${type}",${E('A')},">="&${a},${E('A')},"<="&${b})`;
  /** How many days of a stretch the plan covers. */
  const planned = (a: string, b: string) => `MAX(0,MIN(${b},${DECEMBER})-MAX(${a},${START_CELL})+1)`;

  // ---------- Cash by day
  title(cashSheet, 'Cash by day', 'What the plan leaves in the bank at the end of each day. Nothing to type here.');
  header(cashSheet, 4, ['Day', 'In', 'Bills and debts', 'Living costs', 'Cash at the end']);
  for (let i = 0; i < 400; i++) {
    const row = 5 + i;
    put(cashSheet, `A${row}`, i === 0 ? '=cash_date' : `=IF(A${row - 1}="","",IF(A${row - 1}>=${DECEMBER},"",A${row - 1}+1))`, DAY);
    put(cashSheet, `B${row}`, `=IF(A${row}="","",SUMIFS(${K('F')},${K('C')},"Income",${K('A')},A${row},${K('H')},"<>Yes"))`, CENTS);
    put(cashSheet, `C${row}`, `=IF(A${row}="","",SUMIFS(${K('F')},${K('A')},A${row},${K('H')},"<>Yes")-B${row})`, CENTS);
    put(cashSheet, `D${row}`, `=IF(A${row}="","",living_day)`, CENTS);
    put(cashSheet, `E${row}`, `=IF(A${row}="","",${i === 0 ? 'IF(cash_now_cur="MXN",cash_now/fx,cash_now)' : `E${row - 1}`}+B${row}-C${row}-D${row})`, CENTS);
  }
  cashSheet.rules.push({ cells: 'E5:E404', formula: 'AND(ISNUMBER($E5),$E5<0)', style: { fill: RED } });
  cashSheet.freeze = 'A5'; cashSheet.widths = [16, 14, 16, 14, 18, 12, 14, 14];
  put(cashSheet, 'G5', 'Lowest cash'); put(cashSheet, 'H5', '=MIN(E5:E404)', CENTS); put(cashSheet, 'G6', 'On'); put(cashSheet, 'H6', '=INDEX(A5:A404,MATCH(H5,E5:E404,0))', DAY);
  name('low_cash', "'Cash by day'!$H$5"); name('low_day', "'Cash by day'!$H$6");
  const cashAt = (d: string) => `IFERROR(INDEX('Cash by day'!$E$5:$E$404,MATCH(${d},'Cash by day'!$A$5:$A$404,0)),"")`;

  // ---------- Weeks
  title(weeksSheet, 'Weeks', 'What happened comes from Entries. The plan comes from Calendar and Your numbers. Nothing to type here.');
  for (const [cells, text] of [['A3:B3', 'Week, Monday to Sunday'], ['C3:H3', 'What happened'], ['I3:K3', 'Weekly limit for living costs'], ['L3:S3', 'The plan']] as const) { weeksSheet.merged.push(cells); put(weeksSheet, cells.split(':')[0]!, text, undefined, { bold: true, fill: BAND, align: 'center' }); }
  header(weeksSheet, 4, ['From', 'To', `Income ${ONE}`, 'Income MXN', `Money out ${ONE}`, 'Money out MXN', `Left ${ONE}`, 'Left MXN', 'Limit', 'Spent', 'Still yours', `Income ${ONE}`, 'Income MXN', `Money out ${ONE}`, 'Money out MXN', `Left ${ONE}`, 'Left MXN', `Cash at end ${ONE}`, 'Cash at end MXN'], 32);
  // It starts two months before the plan, so the first statements show too.
  const monday = toSerial(addDays(START, -56 - ((new Date(`${START}T00:00:00Z`).getUTCDay() + 6) % 7))), weeks = Math.floor((toSerial(`${YEAR}-12-31`) - monday) / 7) + 1, W = 4 + weeks;
  for (let i = 0; i < weeks; i++) {
    const row = 5 + i, a = `$A${row}`, b = `$B${row}`, cellsOf = (column: string, f: string, format = MONEY) => put(weeksSheet, `${column}${row}`, `=${f}`, format, { border: 'line' });
    if (i) cellsOf('A', `A${row - 1}+7`, DAY); else put(weeksSheet, `A${row}`, monday, DAY, { border: 'line' });
    cellsOf('B', `A${row}+6`, DAY);
    for (const [c, unit] of [['C', 'I'], ['D', 'J']] as const) cellsOf(c, actual('Income', a, b, unit));
    for (const [c, unit] of [['E', 'I'], ['F', 'J']] as const) cellsOf(c, `${actual('Spending', a, b, unit)}+${actual('Loan payment', a, b, unit)}-${actual('Money back', a, b, unit)}`);
    cellsOf('G', `C${row}-E${row}`); cellsOf('H', `D${row}-F${row}`);
    cellsOf('I', `IF(${b}<${START_CELL},"",living_day*7)`);
    cellsOf('J', `SUMIFS(${E('L')},${E('A')},">="&${a},${E('A')},"<="&${b})`);
    cellsOf('K', `IF(I${row}="","",I${row}-J${row})`);
    cellsOf('L', plan('Income', a, b)); cellsOf('N', `${plan('Bill', a, b)}+${plan('Debt payment', a, b)}+${planned(a, b)}*living_day`); cellsOf('P', `L${row}-N${row}`);
    cellsOf('R', `IF(${b}<cash_date,"",${cashAt(`MIN(${b},${DECEMBER})`)})`);
    for (const [to, of] of [['M', 'L'], ['O', 'N'], ['Q', 'P']]) cellsOf(to!, `${of}${row}*fx`);
    cellsOf('S', `IF(R${row}="","",R${row}*fx)`);
  }
  weeksSheet.rules.push({ cells: `A5:B${W}`, formula: 'AND(TODAY()>=$A5,TODAY()<=$B5)', style: { fill: 'BFDBFE', bold: true } }, { cells: `K5:K${W}`, formula: 'AND(ISNUMBER($K5),$K5<0)', style: { fill: RED } }, { cells: `R5:S${W}`, formula: 'AND(ISNUMBER(R5),R5<0)', style: { fill: RED } });
  weeksSheet.freeze = 'C5'; weeksSheet.widths = [14, 14, ...Array<number>(17).fill(12.5)];
  if (!TWO) for (const c of ['D', 'F', 'H', 'M', 'O', 'Q', 'S']) weeksSheet.hiddenColumns.add(c);

  // ---------- Net worth
  title(worthSheet, 'Net worth', 'What you have minus what you owe. Update the yellow amounts when they change.');
  header(worthSheet, 4, ['What you have', 'Amount', 'Currency', ONE, 'MXN', 'Growth a year', 'Added each paycheck', 'Retirement or investment?', 'About'], 32);
  const A2 = 5 + setup.assets.length + SPARE_ASSETS, layoutAssets = new Map(setup.assets.map((a, i) => [a.name, 6 + i]));
  put(worthSheet, 'A5', 'Cash in the bank', undefined, { border: 'line' }); put(worthSheet, 'B5', '=cash_now', CENTS, { border: 'line' }); put(worthSheet, 'C5', '=cash_now_cur', undefined, { border: 'line', align: 'center' }); put(worthSheet, 'I5', 'Change it in "Your numbers"', undefined, { color: GRAY });
  for (let row = 5; row <= A2; row++) {
    if (row > 5) {
      const a = setup.assets[row - 6];
      typed(worthSheet, `A${row}`, a?.name ?? null); typed(worthSheet, `B${row}`, a?.amount ?? null, CENTS); typed(worthSheet, `C${row}`, a?.currency ?? null, undefined, { align: 'center' });
      typed(worthSheet, `F${row}`, a?.growth ? a.growth / 100 : null, PERCENT); typed(worthSheet, `G${row}`, a?.each || null, CENTS); typed(worthSheet, `H${row}`, a && a.kind !== 'Other' ? a.kind : null, undefined, { align: 'center' }); typed(worthSheet, `I${row}`, null);
    }
    put(worthSheet, `D${row}`, `=IF(C${row}="MXN",B${row}/fx,B${row})`, MONEY, { border: 'line' }); put(worthSheet, `E${row}`, `=D${row}*fx`, MONEY, { border: 'line' });
  }
  choose(worthSheet, `C6:C${A2}`, CURRENCIES); choose(worthSheet, `H6:H${A2}`, '"Retirement,Investment"');
  r = A2 + 1;
  ([['You have', `=SUM(D5:D${A2})`], ['You owe (from Debts)', `=-Debts!G${T}`], ['Net worth today', `=D${r}+D${r + 1}`]] as const).forEach(([label, f], i) => { const q = r + i; edge(worthSheet, ['B', 'C'].map((c) => `${c}${q}`), 'top'); put(worthSheet, `A${q}`, label, undefined, { bold: true, border: 'top' }); put(worthSheet, `D${q}`, f, MONEY, { bold: true, border: 'top' }); put(worthSheet, `E${q}`, `=D${q}*fx`, MONEY, { bold: true, border: 'top' }); });
  name('worth_now', `'Net worth'!$D$${r + 2}`);
  const g = r + 5;
  put(worthSheet, `A${g - 1}`, `Month by month in ${YEAR}, ${ONE}`, undefined, { bold: true, size: 12 });
  header(worthSheet, g, ['At the end of', ...months], 20, 'mmm');
  for (let k = 5; k <= A2; k++) {
    const q = g + k - 4;
    put(worthSheet, `A${q}`, `=IF(A${k}="","",A${k})`, undefined, { border: 'line' });
    for (let m = 0; m < 12; m++) {
      const c = L(2 + m), before = m === 0 ? `$D${k}` : `${L(1 + m)}${q}`, end = `EOMONTH(${c}$${g},0)`;
      const checks = `COUNTIFS(${K('B')},"Paycheck",${K('A')},">"&MAX(${c}$${g}-1,cash_date-1),${K('A')},"<="&${end})`;
      put(worthSheet, `${c}${q}`, k === 5 ? `=${cashAt(end)}` : `=IF($A${k}="","",IF(${end}<cash_date,$D${k},${before}*(1+$F${k})^(1/12)+${checks}*IF($C${k}="MXN",$G${k}/fx,$G${k})))`, MONEY, { border: 'line' });
    }
  }
  const q = g + A2 - 3, WORTH = q + 1;
  put(worthSheet, `A${q}`, 'You owe', undefined, { border: 'line' }); put(worthSheet, `A${q + 1}`, 'Net worth, plan', undefined, { bold: true, border: 'top' }); put(worthSheet, `A${q + 2}`, 'Net worth, plan in MXN', undefined, { border: 'line' }); put(worthSheet, `A${q + 3}`, 'Net worth, real (type it)', undefined, { bold: true });
  if (!TWO) { worthSheet.hiddenRows.add(q + 2); worthSheet.hiddenColumns.add('E'); }
  const leftOf = (list: typeof debts, m: number) => list.map((d) => inOne(`Debts!${L(C0 + m)}${layoutDebts.get(d.name)!.block + 5}`, d.currency)).join('+') || '0';
  for (let m = 0; m < 12; m++) {
    // Column E of the first table is hidden with one currency, so the months skip it.
    const c = L(2 + m);
    put(worthSheet, `${c}${q}`, `=-(${leftOf(debts, m)})`, MONEY, { border: 'line' });
    put(worthSheet, `${c}${q + 1}`, `=IF(${c}${g + 1}="","",SUM(${c}${g + 1}:${c}${q}))`, MONEY, { bold: true, border: 'top' });
    put(worthSheet, `${c}${q + 2}`, `=IF(${c}${q + 1}="","",${c}${q + 1}*fx)`, MONEY, { border: 'line' });
    typed(worthSheet, `${c}${q + 3}`, null, MONEY);
  }
  if (!TWO) worthSheet.hiddenColumns.delete('E'); // It also holds a month.
  name('worth_end', `'Net worth'!$M$${WORTH}`);
  worthSheet.widths = [30, ...Array<number>(8).fill(14), 12, 12, 12, 12]; worthSheet.freeze = 'B5';

  // ---------- Year
  title(yearSheet, String(YEAR), 'The plan, and what really happened from your Entries. Nothing to type here.');
  yearSheet.put('A1', `'${YEAR}`, { bold: true, size: 16 });
  const yearTable = (top: number, unit: string, factor: number) => {
    yearSheet.merged.push(`B${top}:H${top}`, `I${top}:L${top}`);
    put(yearSheet, `A${top}`, unit, undefined, { bold: true, size: 12 }); put(yearSheet, `B${top}`, 'The plan', undefined, { bold: true, fill: BAND, align: 'center' }); put(yearSheet, `I${top}`, 'What happened', undefined, { bold: true, fill: BAND, align: 'center' });
    header(yearSheet, top + 1, ['Month', 'Income', 'Rent and other bills', 'Living costs', 'Debt payments', 'You save', 'Cash at end', 'Card debt at end', 'Income', 'Spending', 'Loan payments', 'Left'], 32);
    for (let m = 0; m < 12; m++) {
      const row = top + 2 + m, a = `$A${row}`, b = `EOMONTH($A${row},0)`, set = (c: string, f: string) => put(yearSheet, `${c}${row}`, `=${f}`, MONEY, { border: 'line', bold: !factor && (c === 'F' || c === 'L') });
      put(yearSheet, `A${row}`, months[m]!, MONTH, { border: 'line' });
      const real = factor ? 'J' : 'I'; // Pesos use the rate of each day.
      set('I', actual('Income', a, b, real)); set('J', `${actual('Spending', a, b, real)}-${actual('Money back', a, b, real)}`); set('K', actual('Loan payment', a, b, real)); set('L', `I${row}-J${row}-K${row}`);
      if (factor) { for (const c of 'BCDEFH') set(c, `${c}${row - factor}*fx`); set('G', `IF(G${row - factor}="","",G${row - factor}*fx)`); continue; }
      set('B', plan('Income', a, b)); set('C', plan('Bill', a, b)); set('D', `${planned(a, b)}*living_day`); set('E', plan('Debt payment', a, b)); set('F', `B${row}-C${row}-D${row}-E${row}`); set('G', cashAt(b)); set('H', leftOf(debts.filter((d) => d.kind === 'card'), m));
    }
    const row = top + 14;
    put(yearSheet, `A${row}`, 'Whole year', undefined, { bold: true, border: 'top' });
    for (const c of 'BCDEFIJKL') put(yearSheet, `${c}${row}`, `=SUM(${c}${top + 2}:${c}${row - 1})`, MONEY, { bold: true, border: 'top' });
    edge(yearSheet, [`G${row}`, `H${row}`], 'top');
  };
  yearTable(4, ONE === 'USD' ? 'In US dollars' : 'In Mexican pesos', 0);
  yearTable(21, 'In Mexican pesos', 17);
  if (!TWO) for (let row = 21; row <= 35; row++) yearSheet.hiddenRows.add(row);
  yearSheet.rules.push({ cells: 'F6:G17', formula: 'AND(ISNUMBER(F6),F6<0)', style: { fill: RED } });
  name('saved_plan', 'Year!$F$18'); name('saved_real', 'Year!$L$18');
  put(yearSheet, 'A39', 'Spending by category', undefined, { bold: true, size: 12 });
  header(yearSheet, 40, ['Category', toSerial(`${YEAR - 1}-11-01`), toSerial(`${YEAR - 1}-12-01`), ...months, `'${YEAR}`], 20, 'mmm yy');
  for (let i = 0; i < 60; i++) {
    const row = 41 + i;
    put(yearSheet, `A${row}`, `=IF(Lists!A${5 + i}="","",Lists!A${5 + i})`, undefined, { border: 'line' });
    for (let m = 0; m < 14; m++) { const c = L(2 + m), sum = (t: string) => `SUMIFS(${E('I')},${E('C')},"${t}",${E('D')},$A${row},${E('A')},">="&${c}$40,${E('A')},"<="&EOMONTH(${c}$40,0))`; put(yearSheet, `${c}${row}`, `=IF($A${row}="","",${sum('Spending')}+${sum('Loan payment')}-${sum('Money back')})`, MONEY, { border: 'line' }); }
    put(yearSheet, `P${row}`, `=IF($A${row}="","",SUM(D${row}:O${row}))`, MONEY, { bold: true, border: 'line' });
  }
  yearSheet.widths = [34, ...Array<number>(15).fill(14)]; yearSheet.freeze = 'B4';
  put(yearSheet, 'P4', 'For the chart', undefined, { color: QUIET, size: 8 });
  ['Month', 'Money in', 'Money out'].forEach((t, i) => put(yearSheet, `${L(16 + i)}5`, t, undefined, { color: QUIET, size: 8 }));
  for (let m = 0; m < 12; m++) { const row = 6 + m; put(yearSheet, `P${row}`, `=TEXT(A${row},"mmm")`, undefined, { color: QUIET, size: 8 }); put(yearSheet, `Q${row}`, `=B${row}`, MONEY, { color: QUIET, size: 8 }); put(yearSheet, `R${row}`, `=C${row}+D${row}+E${row}`, MONEY, { color: QUIET, size: 8 }); }

  // ---------- Goals
  title(goals, 'Goals', 'Change the yellow cells to test a goal. "Progress" fills up as your balances change.');
  header(goals, 4, ['Goal', `Target ${ONE}`, `You have ${ONE}`, `Still missing ${ONE}`, 'Still missing MXN', 'Progress', 'When, on this plan']);
  const starts = (list: typeof debts) => list.map((d) => inOne(`Debts!D${layoutDebts.get(d.name)!.row}`, d.currency)).join('+') || '0', loans = debts.filter((d) => d.kind === 'loan');
  const bills = [...setup.bills.map((b) => { const row = billRow.get(b.name)!; return `IF(${from(row, 'C')}="MXN",${from(row)}/fx,${from(row)})`; }), ...loans.map((d) => inOne(`Debts!$O$${layoutDebts.get(d.name)!.block + 3}`, d.currency))].join('+') || '0';
  const goalRows: [label: string, target: string, have: string, when: string][] = [
    ['No card debt', `=${starts(debts.filter((d) => d.kind === 'card'))}`, '=B5-cards_now', `=IF(COUNTIF(Year!$H$6:$H$17,"<0.5")=0,"After ${YEAR}",INDEX(Year!$A$6:$A$17,13-COUNTIF(Year!$H$6:$H$17,"<0.5")))`],
    ['Three months of costs in savings', `=3*(${bills}+living_day*365/12)`, "='Net worth'!D5", `=IF(COUNTIF(Year!$G$6:$G$17,">="&B6)=0,"After ${YEAR}",INDEX(Year!$A$6:$A$17,MATCH(1,INDEX((Year!$G$6:$G$17>=B6)*ISNUMBER(Year!$G$6:$G$17),0),0)))`],
    ['No debt at all', `=${starts(debts)}`, `=B7-Debts!G${T}`, loans.length ? `=MAX(${loans.map((d) => `Debts!I${layoutDebts.get(d.name)!.row}`).join(',')})` : '=G5'],
  ];
  goalRows.forEach(([label, target, have, when], i) => { const row = 5 + i; put(goals, `A${row}`, label, undefined, { bold: true, border: 'line' }); put(goals, `B${row}`, target, MONEY, { border: 'line' }); put(goals, `C${row}`, have, MONEY, { border: 'line' }); put(goals, `G${row}`, when, MONTH, { border: 'line', align: 'right' }); });
  put(goals, 'A9', 'Retirement', undefined, { bold: true, size: 12 });
  const perMonth = PAY[setup.pay.every].perMonth, kept = `'Net worth'!$H$6:$H$${A2}="Retirement"`;
  ([['Your age', setup.retire.age, '0'], ['Age you want to retire', setup.retire.at, '0'], ['Monthly costs then', (both(setup) && setup.main === 'MXN' ? Math.round((setup.retire.monthly / setup.rate) * 100) / 100 : setup.retire.monthly) || null, MONEY], ['Years of costs to save', 25, '0'], ['Growth a year above inflation', 0.04, PERCENT]] as const).forEach(([label, value, format], i) => { const row = 10 + i; put(goals, `A${row}`, label, undefined, { border: 'line' }); typed(goals, `C${row}`, value, format); edge(goals, [`B${row}`], 'line'); });
  put(goals, 'A15', 'Going in each month now', undefined, { border: 'line' }); edge(goals, ['B15'], 'line');
  put(goals, 'C15', `=SUMPRODUCT((${kept})*IF('Net worth'!$C$6:$C$${A2}="MXN",1/fx,1)*'Net worth'!$G$6:$G$${A2})*${perMonth}`, MONEY, { border: 'line' });
  put(goals, 'D15', 'From "Added each paycheck" in Net worth', undefined, { color: GRAY });
  ([['Years left', '=IF(C10="",0,MAX(0,C11-C10))', '0'], ['You have now', `=SUMIF('Net worth'!$H$6:$H$${A2},"Retirement",'Net worth'!$D$6:$D$${A2})`, MONEY], ['You need', '=C12*12*C13', MONEY],
    ['You would reach, at what goes in now', '=IF(C10="",C17,IF(C14=0,C17+C15*C16*12,-FV(C14/12,C16*12,C15,C17)))', MONEY],
    ['Add each month to get there', '=IF(C10="",0,IF(C16=0,MAX(0,C18-C17),MAX(0,IF(C14=0,(C18-C17)/(C16*12),-PMT(C14/12,C16*12,-C17,C18))-C15)))', MONEY]] as const).forEach(([label, f, format], i) => {
    const row = 16 + i;
    put(goals, `A${row}`, label, undefined, { bold: true, border: 'line' }); put(goals, `C${row}`, f, format, { bold: true, border: 'line' }); edge(goals, [`B${row}`], 'line');
    if (format === MONEY && TWO) put(goals, `D${row}`, `=C${row}*fx`, '$#,##0" MXN";-$#,##0" MXN";"-"', { color: GRAY });
  });
  put(goals, 'A21', "In today's money. It is a guide, not a promise.", undefined, { color: GRAY });
  put(goals, 'A8', '=("Retire at "&C11)', undefined, { bold: true, border: 'line' }); put(goals, 'B8', '=C18', MONEY, { border: 'line' }); put(goals, 'C8', '=C17', MONEY, { border: 'line' });
  put(goals, 'G8', '=IF(C10="","Type your age below",IF(C20<1,"On track","Add "&TEXT(C20,"$#,##0")&" a month"))', undefined, { border: 'line', align: 'right' });
  for (let row = 5; row <= 8; row++) { put(goals, `D${row}`, `=MAX(0,B${row}-C${row})`, MONEY, { border: 'line' }); put(goals, `E${row}`, `=D${row}*fx`, MONEY, { border: 'line' }); put(goals, `F${row}`, `=IF(B${row}<=0,1,MAX(0,MIN(1,C${row}/B${row})))`, '0%', { border: 'line' }); }
  put(goals, 'A23', 'Your own goals', undefined, { bold: true, size: 12 });
  header(goals, 24, ['Goal', 'Target', 'Saved so far', 'Still missing', 'Currency', 'Progress', 'By when', 'Save each paycheck']);
  for (let i = 0; i < 12; i++) {
    const row = 25 + i, example = i === 0;
    typed(goals, `A${row}`, example ? 'Example: a trip (write over it)' : null); typed(goals, `B${row}`, example ? 1000 : null, CENTS); typed(goals, `C${row}`, example ? 100 : null, CENTS);
    put(goals, `D${row}`, `=IF(B${row}="","",MAX(0,B${row}-C${row}))`, CENTS, { border: 'line' }); typed(goals, `E${row}`, example ? setup.main : null, undefined, { align: 'center' });
    put(goals, `F${row}`, `=IF(B${row}="","",MIN(1,C${row}/B${row}))`, '0%', { border: 'line' }); typed(goals, `G${row}`, example ? toSerial(`${YEAR}-12-01`) : null, DAY, { align: 'left' });
    put(goals, `H${row}`, `=IF(OR(B${row}="",G${row}=""),"",D${row}/MAX(1,INT((G${row}-TODAY())/${PAY[setup.pay.every].days})))`, CENTS, { border: 'line' });
  }
  choose(goals, 'E25:E36', CURRENCIES);
  goals.rules.push({ cells: 'F5:F8', bar: '34A878' }, { cells: 'F25:F36', bar: '34A878' });
  goals.widths = [44, 15, 15, 20, 17, 16, 24, 18];

  // ---------- Summary
  put(summary, 'A1', 'All-in finance', undefined, { bold: true, size: 18 }); summary.heights.set(1, 30);
  put(summary, 'A2', `="Today is "&TEXT(TODAY(),"mmmm d, yyyy")&"."${TWO ? '&" One dollar is "&TEXT(fx,"0.00")&" pesos."' : ''}`, undefined, { color: GRAY });
  header(summary, 4, ['', ONE, 'MXN', ''], 20);
  const inWeek = (c: string) => `=IFERROR(INDEX(Weeks!$${c}$5:$${c}$${W},MATCH(TODAY()-WEEKDAY(TODAY(),3),Weeks!$A$5:$A$${W},0)),0)`;
  const summaryRows: [label: string, f: string | null, note: string | null][] = [
    ['This week', null, null], ['Limit for living costs', inWeek('I'), 'Food, gas, shopping and subscriptions'], ['Spent so far', inWeek('J'), 'From Entries'], ['Still yours to spend', '=B6-B7', null],
    [`'${YEAR}`, null, null], ['You can save, on this plan', '=saved_plan', 'After every bill, card and loan payment'], ['Income minus spending so far', '=saved_real', 'From Entries. Cards count when you buy'], ['Lowest cash ahead', '=low_cash', '="On "&TEXT(low_day,"mmmm d, yyyy")&IF(low_cash<0,", so you would run short","")'],
    ['Net worth', null, null], ['Today', '=worth_now', 'What you have minus what you owe'], [`On December 31, ${YEAR}`, '=worth_end', 'If you follow the plan'], ['Card debt now', '=cards_now', '=IF(cards_now<0.5,"Nothing owed",IF(ISNUMBER(Goals!G5),"Gone in "&TEXT(Goals!G5,"mmmm yyyy"),Goals!G5))'],
    ['Extra each month to retire on time', '=Goals!C20', '=IF(Goals!C10="","Type your age in Goals","To retire at "&Goals!C11&" on "&TEXT(Goals!C12,"$#,##0")&" a month")'],
  ];
  summaryRows.forEach(([label, f, note], i) => {
    const row = 5 + i;
    if (f === null) { for (const c of 'ABCD') summary.restyle(`${c}${row}`, { fill: BAND }); put(summary, `A${row}`, label, undefined, { bold: true, fill: BAND }); return; }
    put(summary, `A${row}`, label, undefined, { border: 'line' }); put(summary, `B${row}`, f, MONEY, { bold: true, size: 12, border: 'line' }); put(summary, `C${row}`, `=B${row}*fx`, MONEY, { border: 'line' }); put(summary, `D${row}`, note, undefined, { color: GRAY, border: 'line' });
    summary.heights.set(row, 20);
  });
  summary.rules.push({ cells: 'B8:C8', formula: 'B8<0', style: { fill: RED } }, { cells: 'B12:C12', formula: 'B12<0', style: { fill: RED } });
  put(summary, 'A19', 'How to use it', undefined, { bold: true, size: 12 });
  ([['Every day or week', 'Type what you spend and earn in Entries. Yellow cells are yours to fill in. The rest is calculated.', 'Entries!A5'], ['Every payday', 'Type your bank balance and its date in Your numbers.', "'Your numbers'!B5"], ['When a statement arrives', 'Close this file and upload the statement in the app.', 'Debts!A5'], ['When a payment changes', 'Change it in Debts, or its date in Calendar.', 'Calendar!A5'], ['Once a month', 'Update what you have in Net worth, and look at Goals.', "'Net worth'!A5"]] as const).forEach(([a, b, to], i) => { put(summary, `A${20 + i}`, a, undefined, { bold: true, color: BLUE, underline: true }); summary.links.push({ cell: `A${20 + i}`, to }); put(summary, `B${20 + i}`, b); });
  summary.widths = [36, 16, 18, 48, 3];
  if (!TWO) { summary.hiddenColumns.add('C'); debtSheet.widths[7] = 14; calendar.hiddenColumns.add('G'); }
  summary.charts.push({ title: `Planned money in and out, ${YEAR} (${ONE})`, at: [5, 3], labels: 'Year!$P$6:$P$17', series: [{ name: 'Year!$Q$5', values: 'Year!$Q$6:$Q$17', color: BLUE }, { name: 'Year!$R$5', values: 'Year!$R$6:$R$17', color: 'EB6834' }] },
    { title: `Planned net worth at the end of each month (${ONE})`, at: [5, 19], labels: 'Year!$P$6:$P$17', series: [{ name: `'Net worth'!$A$${WORTH}`, values: `'Net worth'!$B$${WORTH}:$M$${WORTH}`, color: '1BAF7A' }] });

  return { bytes: writeXlsx(book, names), layout: { calendar: lines, debts: layoutDebts, assets: layoutAssets, bills: billRow, once: onceRow, worth: WORTH } };
}

/** The category of a loan payment, from its name. */
export const loanCategory = (name: string): string => (/house|home|mortgage|hipoteca|casa|infonavit|fovissste/i.test(name) ? 'Mortgage' : /\b(car|truck|auto|vehicle|coche|carro|camioneta)\b/i.test(name) ? 'Car payment' : 'Loan payment');
