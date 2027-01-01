import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { carryOver, closeWeeks, readWeeks, writeWeeks } from '../app/carry.ts';
import { fit } from '../app/match.ts';
import { app } from '../app/server.ts';
import { Rate, transfers } from '../app/rate.ts';
import { moveFormula, Workbook, writeCells } from '../app/workbook.ts';
import { Store } from '../app/store.ts';
import { open } from './plan.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

test('app: repeated formulas move like in Excel', () => {
  assert.equal(moveFormula('SUMIFS($F5,A$1:B2,"A1")+\'Q1 A1\'!C3+LOG10(D4)+fx1', 2, 1), 'SUMIFS($F7,B$1:C4,"A1")+\'Q1 A1\'!D5+LOG10(E6)+FX3'.replace('+FX3', '+fx1'));
});

test('app: only the changed cell is rewritten, and shared formulas survive', () => {
  const xml = '<sheetData><row r="1" ht="20"><c r="A1" s="3"><f t="shared" ref="A1:A3" si="0">B1*2</f><v>2</v></c><c r="C1"/></row><row r="2"><c r="A2" s="3"><f t="shared" si="0"/><v>4</v></c></row></sheetData>';
  const next = writeCells(xml, new Map<string, string | number | null>([['A1', 7], ['B1', 'a <b> & "c"'], ['B4', 1]]));
  assert.equal(next, '<sheetData><row r="1" ht="20"><c r="A1" s="3"><v>7</v></c><c r="B1" t="inlineStr"><is><t xml:space="preserve">a &lt;b&gt; &amp; &quot;c&quot;</t></is></c><c r="C1"/></row><row r="2"><c r="A2" s="3"><f>B2*2</f><v>4</v></c></row><row r="4"><c r="B4"><v>1</v></c></row></sheetData>');
});

test('app: spending shows at once, is in the file, and can be undone', () => {
  const { store, file, folder } = open(), before = readFileSync(file);
  const start = store.state();
  const after = store.change({ do: 'add', date: '2027-01-05', what: '=1+1 tacos', type: 'Spending', category: 'Eating out', account: '', amount: 180, currency: 'MXN' });
  near(after.week.spent - start.week.spent, 10);
  const saved = new Workbook(readFileSync(file)), row = after.entries.at(-1)!.row;
  assert.equal(saved.get('Entries', `B${row}`), '=1+1 tacos');
  assert.equal(saved.formula('Entries', `B${row}`), undefined);
  near(saved.get('Entries', `I${row}`) as number, 10);
  assert.equal(readdirSync(join(folder, 'backups')).length, 1);
  assert.equal(store.undo().entries.length, start.entries.length);
  assert.deepEqual(readFileSync(file), before);
});

test('app: rent is not in the weekly limit, and bad input saves nothing', () => {
  const { store, file } = open(), start = store.state(), before = readFileSync(file);
  for (const amount of [0, -5, NaN, 1e12]) assert.throws(() => store.change({ do: 'add', date: '2027-01-05', what: 'x', type: 'Spending', category: 'Other', account: '', amount, currency: 'USD' }));
  assert.throws(() => store.change({ do: 'add', date: 'soon', what: 'x', type: 'Spending', category: 'Other', account: '', amount: 5, currency: 'USD' }), /date/);
  assert.deepEqual(readFileSync(file), before);
  near(store.change({ do: 'add', date: '2027-01-05', what: 'Rent', type: 'Spending', category: 'Rent', account: '', amount: 700, currency: 'USD' }).week.spent, start.week.spent);
});

test('app: marking a payment changes cash once, writes an entry, and can be taken back', () => {
  const { store } = open('2026-12-28'), start = store.state(), rent = start.upcoming.find((u) => u.what === 'Rent')!;
  const paid = store.change({ do: 'paid', row: rent.row, paid: true });
  near(paid.balance.amount, start.balance.amount - 700);
  near(paid.results.low.cash, start.results.low.cash); // The plan counted it already.
  assert.equal(paid.entries.at(-1)!.category, 'Rent');
  const back = store.change({ do: 'paid', row: rent.row, paid: false });
  near(back.balance.amount, start.balance.amount);
  assert.equal(back.entries.length, start.entries.length);
  const more = store.change({ do: 'paid', row: rent.row, paid: true, amount: 750 });
  near(more.balance.amount, start.balance.amount - 750);
});

test('app: a new balance asks about payments since the last one', () => {
  const { store } = open('2027-01-05'), start = store.state();
  assert.equal(start.since.length, 2); // Rent and the house loan, both on January 1.
  const [rent, house] = start.since as [number, number];
  const next = store.change({ do: 'balance', amount: 500, paid: [rent], notPaid: [house] });
  assert.deepEqual([next.balance.amount, next.balance.date], [500, '2027-01-05']);
  assert.equal(next.upcoming.find((u) => u.row === house)!.date, '2027-01-05');
  near(next.results.cash[0]!.cash, 500 - 8000 / 18 - 500 * 12 / 365);
});

test('app: trying numbers saves nothing', () => {
  const { store, file } = open(), before = readFileSync(file), start = store.state();
  near(store.tryOut([{ do: 'number', name: 'living', value: 1000 }]).saved, start.results.saved - 6000);
  assert.ok(store.tryOut([{ do: 'once', row: start.once[0]!.row, count: false }]).saved < start.results.saved - 2999.99);
  assert.deepEqual(store.state(), start);
  assert.deepEqual(readFileSync(file), before);
});

test('app: a debt balance goes to the month it belongs to', () => {
  const pays = (today: string) => { const { store } = open(today); for (const [i, amount] of [3000, 3000, 'all' as const].entries()) store.change({ do: 'plan', debt: 'Gold card', month: i + 1, amount }); return store; };
  const early = pays('2027-02-10').change({ do: 'owed', debt: 'Gold card', amount: 20000 }).debts[0]!; // February is not paid yet.
  near(early.owed, 20000); near(early.months[1]!.left, 20000 * 1.04 - 3000);
  const later = pays('2027-02-27'), after = later.change({ do: 'owed', debt: 'Gold card', amount: 17000 }).debts[0]!; // February is paid.
  near(after.owed, 17000); near(after.months[2]!.pays, 17000 * 1.04);
  assert.equal(later.change({ do: 'plan', debt: 'Gold card', month: 3, amount: 500 }).debts[0]!.months[2]!.pays, 500);
});

test('app: money that comes once has an amount and a day that can change', () => {
  const { store } = open(), item = store.state().once[0]!, start = store.state().results.saved, year = item.date!.slice(0, 4);
  assert.match(item.date!, /^\d{4}-\d\d-\d\d$/);
  const s = store.change({ do: 'once', row: item.row, count: true, amount: item.amount + 100, date: `${year}-03-20` }), now = s.once[0]!;
  assert.deepEqual([now.date, now.amount, now.name.endsWith(', Mar 20')], [`${year}-03-20`, item.amount + 100, true]); near(s.results.saved, start + 100);
  assert.ok(s.upcoming.some((u) => u.date === `${year}-03-20` && Math.abs(u.amount - now.amount) < 0.01));
  assert.ok(store.change({ do: 'once', row: item.row, count: false }).results.saved < start - 2000);
  assert.throws(() => store.change({ do: 'once', row: item.row, count: true, date: `${Number(year) + 1}-03-20` }), /The plan covers/);
});

test('app: goals and entries can be changed and removed', () => {
  const { store } = open();
  const goal = { do: 'goal' as const, row: null, name: 'Trip', target: 1000, saved: 250, currency: 'USD' as const, by: null };
  const added = store.change(goal).goals.own;
  assert.deepEqual(added.map((g) => [g.name, g.saved]), [['Trip', 250]]); // 
  assert.equal(store.change({ do: 'dropGoal', row: added[0]!.row }).goals.own.length, 0);
  for (const what of ['First', 'Second']) store.change({ do: 'add', date: '2027-01-05', what, type: 'Spending', category: 'Other', account: '', amount: 5, currency: 'USD' });
  const start = store.state().entries, first = start[0]!, next = store.change({ do: 'delete', row: first.row }).entries;
  assert.equal(next.length, start.length - 1);
  assert.deepEqual({ ...next[0]!, row: 0 }, { ...start[1]!, row: 0 });
});

test('app: balances from screenshots are saved and undone together', () => {
  const { store } = open(), before = store.state(), card = before.debts.find((d) => d.kind === 'Card')!, fund = before.assets.find((a) => a.row > 5)!;
  const after = store.addPictures([{ do: 'balance', amount: 777, paid: [], notPaid: [] }, { do: 'owed', debt: card.name, amount: 1234.5 }, { do: 'asset', row: fund.row, amount: 4321 }]);
  assert.deepEqual([after.balance.amount, after.debts.find((d) => d.name === card.name)!.owed, after.assets.find((a) => a.row === fund.row)!.amount], [777, 1234.5, 4321]);
  // One wrong amount, and none is saved.
  assert.throws(() => store.addPictures([{ do: 'balance', amount: 1, paid: [], notPaid: [] }, { do: 'owed', debt: 'Nobody', amount: 5 }]), /not in the Debts/);
  assert.equal(store.state().balance.amount, 777);
  const back = store.undo();
  assert.deepEqual([back.balance.amount, back.debts.find((d) => d.name === card.name)!.owed], [before.balance.amount, card.owed]);
});

test('app: transactions from a screenshot are kept, and the statement joins them later', () => {
  const { store } = open('2027-01-12'), start = store.state().entries.length;
  store.change({ do: 'add', date: '2027-01-09', what: 'Tacos', type: 'Spending', category: 'Eating out', account: '', amount: 12.5, currency: 'USD' });
  const typed = store.state().entries.find((e) => e.what === 'Tacos')!, line = { date: '2027-01-10', what: '=COFFEE', type: 'Spending', category: 'Eating out', account: 'US - Bank', amount: 4, currency: 'USD' as const };
  const after = store.addPictures([], [line, { ...line, what: 'CARD PAYMENT', type: 'Not counted', category: 'Card payment', amount: 50 }], [{ row: typed.row, account: 'US - Bank' }]);
  assert.equal(after.entries.length, start + 3);
  assert.deepEqual(after.entries.filter((e) => ['COFFEE', 'Tacos'].includes(e.what)).map((e) => [e.account, e.from]).sort(), [['US - Bank', 'App'], ['US - Bank', 'Screenshot']]);
  const csv = 'Date,Account,Description,Type,Category,Amount,Currency,USD,MXN,Check,File\r\n2027-01-10,US - Bank,COFFEE SHOP 12,expense,Eating out,-4,USD,-4,-72,,a.pdf\r\n2027-01-10,US - Bank,TACOS,expense,Eating out,-12.5,USD,-12.5,-225,,a.pdf\r\n2027-01-11,US - Bank,PAYMENT,transfer,Card payment,50,USD,50,900,,a.pdf\r\n';
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 3 });
  assert.throws(() => store.addPictures([], [{ ...line, amount: 0 }]), /amount/);
  assert.throws(() => store.addPictures([], [], [{ row: typed.row, account: 'US - Other' }]), /changed/);
  store.undo(); assert.equal(store.undo().entries.length, start + 1);
});

test('app: statement lines are added once, and typed ones are matched', () => {
  const { store } = open('2027-01-12');
  store.change({ do: 'add', date: '2027-01-08', what: 'Lunch', type: 'Spending', category: 'Eating out', account: '', amount: 12.5, currency: 'USD' });
  const csv = '\ufeffDate,Account,Description,Type,Category,Amount,Currency,USD,MXN,Check,File\r\n2027-01-10,US - Bank,"TACOS, THE ""BEST""",expense,Eating out,-12.5,USD,-12.5,-225,,a.pdf\r\n2027-01-10,US - Bank,ACME PAYROLL,earning,Salary,2100,USD,2100,37800,,a.pdf\r\n2027-01-10,US - Bank,COFFEE,expense,Eating out,-4,USD,-4,-72,,a.pdf\r\n2027-01-10,US - Bank,COFFEE,expense,Eating out,-4,USD,-4,-72,,a.pdf\r\n';
  assert.deepEqual(store.addStatements(csv), { added: 3, matched: 1 });
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 0 });
  assert.equal(store.state().entries.filter((e) => e.what === 'COFFEE').length, 2);
  const many = Array.from({ length: 90 }, (_, i) => `2027-01-11,US - Bank,SHOP ${i},expense,Shopping,-1,USD,-1,-18,,b.pdf`).join('\r\n');
  assert.equal(store.addStatements(`${csv}${many}\r\n`).added, 90); // More rows than were being calculated.
  near(store.state().entries.at(-1)!.usd, 1);
});

test('app: nothing is saved while Excel has the workbook open, and outside changes are read', () => {
  const { store, folder, file } = open(), action = { do: 'number' as const, name: 'pay' as const, value: 2200 };
  writeFileSync(join(folder, '~$All-in finance.xlsx'), '');
  assert.equal(store.state().openInExcel, true);
  assert.throws(() => store.change(action), /open in Excel/);
  const other = open();
  other.store.change(action);
  writeFileSync(file, readFileSync(other.file));
  assert.equal(store.state().pay, 2200);
});

test('app: other websites cannot use it', async (t) => {
  const { folder } = open(), server = app(folder, () => '2027-01-05', async () => ({ rates: { '2027-01-05': 20 } }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const status = (path: string, method: string, headers: Record<string, string>) => new Promise<number>((done, fail) => { const r = request({ port, host: '127.0.0.1', path, method, headers }, (x) => { x.resume(); done(x.statusCode!); }); r.on('error', fail); r.end(); });
  const host = `localhost:${port}`;
  assert.equal(await status('/', 'GET', { host }), 200);
  assert.equal(await status('/api/state', 'POST', { host, 'x-all-in-finance': '1' }), 200);
  assert.equal(await status('/api/state', 'POST', { host }), 403);
  assert.equal(await status('/api/state', 'POST', { host, 'x-all-in-finance': '1', origin: 'https://example.com' }), 403);
  assert.equal(await status('/', 'GET', { host: 'example.com' }), 403);
  assert.equal(await status('/api/upload', 'POST', { host, 'x-all-in-finance': '1', 'x-file': '..%2F..%2Fx.sh' }), 409);
});

const csv = (lines: string[]) => `Date,Account,Description,Type,Category,Amount,Currency,USD,MXN,Check,File\n${lines.map((l) => `${l},,,,`).join('\n')}\n`;
test('app: rate from past transfers', () => {
  const rates = { '2027-01-04': 20, '2027-01-18': 20.5 };
  const text = csv(['2027-01-05,US,Payment sent rmtly* a,transfer,x,-501.99,USD', '2027-01-04,MX,Remitly Inc. R1,transfer,x,9850,MXN', '2027-01-19,MX,Remitly Inc. R2,transfer,x,5000,MXN', '2027-01-06,US,Payment sent rmtly* b,transfer,x,-90,USD']);
  assert.deepEqual(transfers(text, rates, 1.99), [{ date: '2027-01-04', rate: 19.7 }]); // The other lines have no pair.
});

test('app: the rate of the day is estimated, typed or fixed', async () => {
  const { folder } = open();
  let today = '2027-01-05', rates: Record<string, number> = { '2027-01-05': 20 };
  const make = () => new Rate(folder, () => today, async () => ({ rates }));
  const rate = make();
  await rate.refresh();
  assert.equal(rate.wanted(), 20); // Nothing known about the service yet.
  rate.type(19.6);
  assert.equal(rate.wanted(), 19.6);
  assert.throws(() => rate.type(1.96), /pesos you get/);
  assert.throws(() => rate.type(25), /far from the market/);
  today = '2027-01-08'; rates = { ...rates, '2027-01-08': 21 };
  const later = make();
  await later.refresh();
  assert.equal(later.wanted(), 20.58); // Still 2% under the market.
  later.fix();
  assert.equal(make().wanted(), null);
  later.estimate();
  assert.equal(later.wanted(), 20.58);
});

test('app: without internet the last rate stays', async () => {
  const { folder } = open(), rate = new Rate(folder, () => '2027-01-05', async () => ({ rates: {}, problem: 'offline' }));
  await rate.refresh();
  assert.deepEqual([rate.wanted(), rate.info().problem], [null, true]);
});

test('app: a new rate changes the plan, not past entries, and is not an undo step', () => {
  const { store } = open();
  store.change({ do: 'add', date: '2027-01-05', what: 'Tacos', type: 'Spending', category: 'Eating out', account: '', amount: 180, currency: 'MXN' });
  store.setRate(20);
  const state = store.state();
  assert.equal(state.fx, 20);
  near(state.entries.at(-1)!.usd, 10);
  assert.equal(store.undo().canUndo, false);
});

const typed = (what: string, amount: number, more: object = {}) => ({ do: 'add' as const, date: '2027-01-08', what, type: 'Spending' as const, category: 'Eating out', account: '', amount, currency: 'USD' as const, ...more });
const bank = (...lines: [date: string, what: string, amount: number, more?: { currency?: string; type?: string; category?: string; account?: string; usd?: number }][]) => `Date,Account,Description,Type,Category,Amount,Currency,USD,MXN,Check,File\n${lines.map(([date, what, amount, m = {}]) => [date, m.account ?? 'US - Bank', what, m.type ?? 'expense', m.category ?? 'Eating out', amount, m.currency ?? 'USD', m.usd ?? amount, (m.usd ?? amount) * 18, '', 'a.pdf'].join(',')).join('\n')}\n`;
const counted = (store: Store) => store.state().entries.filter((e) => e.type === 'Spending').reduce((sum, e) => sum + e.usd, 0);

test('match: two real purchases both count, however they arrive', () => {
  const { store } = open('2027-01-12'), start = counted(store);
  store.change(typed('Coffee', 4)); store.change(typed('Coffee', 4));
  const csv = bank(['2027-01-09', 'CAFE', -4], ['2027-01-09', 'CAFE', -4]);
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 2 });
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 0 }); // The same statement again.
  near(counted(store) - start, 8);
  const other = open('2027-01-12').store;
  other.change(typed('Coffee', 4));
  assert.deepEqual(other.addStatements(csv), { added: 1, matched: 1 });
  near(counted(other) - start, 8);
  assert.equal(other.state().twins.length, 0);
});

test('match: money in, transfers and other accounts are not joined to a purchase', () => {
  const { store } = open('2027-01-12');
  store.change(typed('Dinner', 50, { account: 'US - Bank' }));
  assert.deepEqual(store.addStatements(bank(['2027-01-08', 'TRANSFER', -50, { type: 'transfer' }], ['2027-01-08', 'REFUND', 50])), { added: 2, matched: 0 });
  assert.equal(store.state().twins.length, 0);
  store.addStatements(bank(['2027-01-08', 'BISTRO', -50, { account: 'US - Other' }]));
  assert.match(store.state().twins[0]!.why, /another account/);
});

test('match: typing after the statement asks, and the answer lasts', () => {
  const { store } = open('2027-01-12'), csv = bank(['2027-01-08', 'BISTRO 22', -30]), start = counted(store);
  store.addStatements(csv);
  const [pair] = store.change(typed('Dinner with Ana', 30, { category: 'Gifts' })).twins;
  const joined = store.change({ do: 'same', typed: pair!.typed, line: pair!.line });
  assert.deepEqual([joined.twins.length, joined.entries.at(-1)!.what, joined.entries.at(-1)!.category, joined.entries.at(-1)!.account], [0, 'Dinner with Ana', 'Gifts', 'US - Bank']);
  near(counted(store) - start, 30);
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 0 });
  const [second] = store.undo().twins;
  assert.equal(store.change({ do: 'different', typed: second!.typed, line: second!.line }).twins.length, 0);
  near(counted(store) - start, 60);
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 0 });
  assert.throws(() => store.change({ do: 'same', typed: second!.typed, line: second!.line }), /changed/);
});

test('match: tips, rounding, late charges and the other currency are asked, not joined', () => {
  const cases: [string, object, Parameters<typeof bank>[0], RegExp][] = [
    ['tip', { amount: 40 }, ['2027-01-10', 'BISTRO', -47.2], /tip/],
    ['rounded', { amount: 25 }, ['2027-01-09', 'SHOP', -24.63, { category: 'Shopping' }], /close/],
    ['late', { amount: 33 }, ['2027-01-16', 'BISTRO', -33], /8 days apart/],
    ['pesos', { amount: 360, currency: 'MXN' }, ['2027-01-10', 'TACOS MX', -20.35], /other currency/],
    ['paycheck', { amount: 2100, type: 'Income', category: 'Salary' }, ['2027-01-09', 'PAYROLL', 2055.12, { type: 'earning', category: 'Salary' }], /close/],
  ];
  for (const [name, action, line, why] of cases) {
    const { store } = open('2027-01-20');
    store.change(typed(name, 1, action));
    assert.deepEqual(store.addStatements(bank(line)), { added: 1, matched: 0 }, name);
    const [pair] = store.state().twins;
    assert.match(pair!.why, why);
    const last = store.change({ do: 'same', typed: pair!.typed, line: pair!.line }).entries.at(-1)!;
    assert.deepEqual([last.what, last.amount], [name, Math.abs(line[2])]);
  }
  const base = { row: 1, day: 100, what: 'Socks', type: 'Spending', category: 'Shopping', account: '', amount: 20, currency: 'USD', usd: 20 };
  assert.equal(fit(base, { ...base, what: 'GAS', category: 'Gas and car', day: 104, amount: 20.5, usd: 20.5 }), null); // Nothing in common but a close amount.
  assert.equal(fit(base, { ...base, day: 111 }), null);
  assert.equal(fit(base, { ...base, amount: 25, usd: 25 }), null); // Shops have no tips.
});

test('match: a removed line stays removed, and a renamed account adds nothing', () => {
  const { store } = open('2027-01-12'), csv = bank(['2027-01-08', 'BISTRO', -30], ['2027-01-09', 'BAKERY', -7]);
  store.addStatements(csv);
  const size = store.state().entries.length;
  store.change({ do: 'delete', row: store.state().entries.find((e) => e.what === 'BISTRO')!.row });
  assert.deepEqual(store.addStatements(csv), { added: 0, matched: 0 });
  assert.equal(store.state().entries.length, size - 1);
  const renamed = bank(['2027-01-09', 'BAKERY', -7, { account: 'My bank' }]);
  assert.deepEqual(store.addStatements(renamed), { added: 0, matched: 0 });
  assert.deepEqual(store.addStatements(renamed), { added: 0, matched: 0 });
});

test('match: a wrong join can be separated', () => {
  const { store } = open('2027-01-12'), csv = bank(['2027-01-09', 'BISTRO', -30]);
  store.change(typed('Lunch', 30));
  assert.equal(store.addStatements(csv).matched, 1);
  store.change({ do: 'unmatch', row: store.state().entries.at(-1)!.row });
  assert.deepEqual(store.addStatements(csv), { added: 1, matched: 0 });
  assert.equal(store.state().twins.length, 0);
});

test('carry: leftovers cover the low day once, then move on', () => {
  const run = (weeks: { spent: number; low: number; balance: number }[], now: { low: number; balance: number; spent?: number }) => {
    const all = [...weeks.map((w) => w.spent), now.spent ?? 0], spent = (from: number, before: number) => all.reduce((sum, x, i) => { const day = 100 + i * 7 + 6; return day >= from && day < before ? sum + x : sum; }, 0); // Spent on Sundays.
    return carryOver({ start: 100, closed: weeks.map((w, i) => ({ week: 100 + i * 7, limit: 70, low: w.low, balance: w.balance })) }, spent, { monday: 100 + weeks.length * 7, limit: 70, low: now.low, balance: now.balance });
  };
  const first = { spent: 20, low: -80, balance: 100 }; // 50 left, all of it needed.
  const a = run([first], { low: -80, balance: 100 });
  near(a.carry, 0); near(a.covered, 50); near(a.next!.covers, 30); near(a.next!.carry, 40);
  // A new bank balance on Monday already has the 50, so 30 is still missing.
  const b = run([first], { low: -30, balance: 107 });
  near(b.next!.covers, 30); near(b.next!.carry, 40);
  // A balance in the middle of a week holds part of what that week saves.
  const c = run([first], { low: -30 + 30, balance: 110 });
  near(c.next!.covers, 30); near(c.next!.carry, 40);
  // Carried money that is still in the bank balance does not hide a new low day.
  const d = run([{ spent: 20, low: 10, balance: 100 }], { low: 20, balance: 107, spent: 70 });
  near(d.carry, 50); near(d.next!.covers, 30); near(d.next!.carry, 20);
  // Going over takes from the next week, and earlier leftovers do not come back when the low day has passed.
  const e = run([first, { spent: 100, low: 500, balance: 107 }], { low: 500, balance: 107 });
  near(e.carry, -30); near(e.covered, 50);
});

test('carry: extra income raises its week, and covers the low day first', () => {
  const run = (spent: number, low: number, balance = 99) => carryOver({ start: 100, closed: [] }, (from, before) => (102 >= from && 102 < before ? spent : 0), { monday: 100, limit: 70, low, balance }, (from, before) => (101 >= from && 101 < before ? 60 : 0));
  near(run(90, 500).extra, 60); near(run(90, 500).next!.carry, 40);
  // 50 are missing on the low day. The forecast does not have the 60 yet, or has them already when the balance came after them.
  near(run(70, -50).extra, 10); near(run(70, -50).next!.covers, 50); near(run(70, -50, 101).extra, 0);
  const closed = carryOver({ start: 100, closed: [{ week: 100, limit: 70, low: 500, balance: 99 }] }, () => 0, { monday: 107, limit: 70, low: 500, balance: 99 }, (from, before) => (101 >= from && 101 < before ? 60 : 0));
  near(closed.carry, 130); near(closed.extra, 0);
});

test('app: income above the plan can be spent, and a bonus only when the person says so', () => {
  const { store } = open('2027-01-05'), week = () => store.state().week, start = week(), pay = store.state().payCurrency === 'MXN' ? store.state().pay / store.state().fx : store.state().pay;
  const earn = (what: string, category: string, amount: number) => { store.change({ do: 'add', date: '2027-01-05', what, type: 'Income', category, account: '', amount, currency: 'USD' }); return store.state().entries.at(-1)!; };
  const prize = earn('Prize', 'Other', 90); near(week().limit, start.limit + 90); near(prize.extra!.usd, 90);
  const edit = (e: typeof prize, extra?: boolean, amount = e.amount) => store.change({ do: 'edit', row: e.row, date: e.date!, what: e.what, type: 'Income', category: e.category, amount, currency: 'USD', ...(extra === undefined ? {} : { extra }) });
  edit(prize, false); near(week().limit, start.limit); edit(prize, undefined, 95); near(week().limit, start.limit); edit(store.state().entries.at(-1)!, true); near(week().limit, start.limit + 95);
  const bonus = earn('Bonus', 'Bonus', 1000); near(week().limit, start.limit + 95); edit(bonus, true); near(week().limit, start.limit + 1095); edit(bonus, false);
  const salary = earn('Job', 'Salary', pay + 120); near(salary.extra!.usd, 120); near(week().limit, start.limit + 215);
  store.change({ do: 'delete', row: bonus.row }); near(week().limit, start.limit + 215);
  const gift = earn('Gift', 'Other', 30); edit(gift, false); store.change({ do: 'delete', row: gift.row }); earn('Gift', 'Other', 30); near(week().limit, start.limit + 245);
  near(week().spent, start.spent);
});

test('carry: weeks close once, and the first is a full one', () => {
  const now = { monday: 100, limit: 70, low: -5, balance: 90 };
  assert.deepEqual(closeWeeks(null, 103, now), { start: 107, closed: [] });
  assert.equal(closeWeeks(null, 100, now).start, 100);
  const weeks = closeWeeks({ start: 100, closed: [] }, 115, { ...now, monday: 114 });
  assert.equal(weeks.closed.length, 2);
  assert.deepEqual(readWeeks(writeWeeks(weeks)), weeks);
  assert.deepEqual(closeWeeks(weeks, 116, { ...now, monday: 114, limit: 10 }), weeks);
});

test('app: a week closes in the workbook, and late spending corrects it', () => {
  const { store, file, folder } = open('2027-01-04'); // Monday
  store.closeWeeks();
  const base = store.state().week.base;
  assert.equal(store.state().week.carry, 0);
  const next = new Store(file, join(folder, 'backups'), () => '2027-01-11');
  next.closeWeeks();
  assert.equal(next.state().canUndo, false);
  const { week } = next.state();
  near(week.carry + week.covered, base);
  near(week.limit, week.base + week.carry);
  const later = next.change({ do: 'add', date: '2027-01-06', what: 'Late', type: 'Spending', category: 'Groceries', account: '', amount: base + 40, currency: 'USD' }).week;
  near(later.carry, -40); near(later.covered, 0);
});

test('app: payments on the same day show what is left after each one', () => {
  const list = open('2026-12-28').store.state(), day = '2027-01-01', same = list.upcoming.filter((u) => u.date === day && !u.done), end = list.results.cash.find((c) => c.date === day)!.cash;
  assert.ok(same.length > 1);
  near(same.at(-1)!.cash!, end);
  same.slice(1).forEach((u, i) => near(u.cash!, same[i]!.cash! + (u.kind === 'Income' ? u.usd : -u.usd)));
});
