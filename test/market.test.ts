import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeOn, lastClose, Market, type Prices, pricesFrom, worthOn } from '../app/market.ts';
import { Store } from '../app/store.ts';
import { buildWorkbook } from '../app/build.ts';
import { plan } from './plan.ts';

function open(today: { day: string }): Store {
  const folder = mkdtempSync(join(tmpdir(), 'market-')), file = join(folder, 'All-in finance.xlsx');
  writeFileSync(file, buildWorkbook(plan(), ['US - Bank']).bytes);
  return new Store(file, join(folder, 'backups'), () => today.day);
}

const near = (a: number, b: number, by = 0.02) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const prices: Prices = { VTI: { '2026-12-31': 100, '2027-01-04': 110, '2027-01-15': 121 } };
const answer = (closes: Record<string, string>) => ({ 'Meta Data': {}, 'Time Series (Daily)': Object.fromEntries(Object.entries(closes).map(([d, c]) => [d, { '1. open': '1', '4. close': c, '5. volume': '9' }])) });

test('market: the last close counts on days without one', () => {
  assert.deepEqual(closeOn(prices, 'VTI', '2027-01-10'), { date: '2027-01-04', price: 110 });
  assert.equal(closeOn(prices, 'VTI', '2026-12-01'), null); assert.equal(closeOn(prices, 'NONE', '2027-01-10'), null);
});
test('market: the price moves the balance, and each paycheck buys at its own price', () => {
  const h = { symbol: 'VTI', base: { amount: 1000, date: '2027-01-01' } }, w = worthOn(h, 110, ['2027-01-01', '2027-01-08', '2027-01-22'], prices, '2027-01-16', '2027-01-05');
  near(w.amount, 1210); near(w.later, 121); near(w.added, 110); near(w.market, 221); assert.equal(w.checks, 1);
  near(worthOn({ base: h.base }, 110, ['2027-01-08'], prices, '2027-01-16').amount, 1110);
  near(worthOn({ ...h, shares: 3 }, 0, [], prices, '2027-01-16').amount, 363);
  near(worthOn({ ...h, symbol: 'NEW' }, 0, [], prices, '2027-01-16').amount, 1000);
});
test('market: only the symbol and the key are sent, prices are kept, and the key is not in them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'market-')), asked: string[] = [], get = async (url: string) => { asked.push(url); return url.includes('BAD') ? { 'Error Message': 'Invalid API call' } : answer({ '2027-01-15': '121.0000', '2027-01-14': '110.0000' }); };
  const m = new Market(root, get, 0);
  await m.refresh(['VTI']); assert.equal(asked.length, 0);
  assert.throws(() => m.setKey('no spaces please'), /key/); m.setKey('SAMPLEKEY123');
  await m.refresh(['VTI', 'VTI', 'BAD', 'x;y']); assert.equal(asked.length, 2);
  assert.equal(asked[0], 'https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=VTI&apikey=SAMPLEKEY123');
  const i = m.info(['VTI', 'BAD'], '2027-01-16'); near(i.symbols.VTI!.day!, 0.1, 1e-9); assert.match(i.symbols.BAD!.problem!, /No price/); assert.ok(!JSON.stringify(i).includes('SAMPLEKEY'));
  await m.refresh(['VTI']); assert.equal(asked.length, 2); // Not again so soon.
  assert.equal(closeOn(new Market(root, get, 0).prices, 'VTI', '2027-01-16')!.price, 121);
  m.setKey(null); assert.equal(existsSync(join(root, 'data', '.prices-key')), false);
  assert.throws(() => pricesFrom({ Information: 'Our standard API rate limit is 25 requests per day.' }, 'VTI'), /limit/);
});

const start = (today: { day: string }) => { const store = open(today); store.prices = () => prices; store.settle(); const it = () => store.state().assets.find((a) => a.name === 'Pension fund')!; return { store, it }; };
test('market: a paycheck adds the contribution once, in the balance, the net worth and the goal', () => {
  const today = { day: '2026-12-31' }, { store, it } = start(today), row = it().row;
  store.change({ do: 'asset', row, amount: 4000 });
  const s = store.change({ do: 'contribution', row, salary: 52000, mine: 5, match: 4 }), each = (52000 * 0.09) / s.payTimes;
  near(it().each, each); near(it().amount, 4000); near(s.goals.retire.goingIn, (52000 * 0.09) / 12, 0.1);
  const end = s.results.worthEnd, worth = s.results.worth, reach = s.goals.retire.reach;
  const days = s.upcoming.filter((u) => u.what === 'Paycheck' && u.date > '2026-12-31' && u.date <= '2027-01-16').length; assert.ok(days > 0);
  today.day = '2027-01-16'; store.settle(); const later = store.state();
  near(it().amount, 4000 + days * each); near(later.results.worth, worth + days * each); near(later.goals.retire.have, 4000 + days * each); near(later.results.worthEnd, end); assert.ok(later.goals.retire.reach > reach);
  const { age, at, growth, goingIn, have, add, need } = later.goals.retire, i = growth / 12, n = (at - age) * 12; let v = have; for (let k = 0; k < n; k++) v = v * (1 + i) + goingIn; near(later.goals.retire.reach, v, 1);
  v = have; for (let k = 0; k < n; k++) v = v * (1 + i) + goingIn + add; if (add > 0) near(v, need, 2);
  store.settle(); near(it().amount, 4000 + days * each); // It does not add again.
  store.change({ do: 'balance', amount: later.balance.amount, paid: [], notPaid: [] }); near(it().amount, 4000 + days * each);
  store.change({ do: 'asset', row, amount: 9000 }); near(it().amount, 9000); store.settle(); near(it().amount, 9000);
});
test('market: the goal moves with the price, and undo takes it back', () => {
  const today = { day: '2027-01-16' }, { store, it } = start(today), row = it().row, was = store.state();
  const s = store.change({ do: 'market', row, symbol: 'vti', amount: 5000, date: '2026-12-31' });
  // One payday fell after the balance: its 300 bought at 110.
  near(it().amount, 6380); assert.equal(it().held!.symbol, 'VTI'); near(it().held!.market, 1080); near(s.goals.retire.have, 6380); near(s.results.worth, was.results.worth - was.assets.find((a) => a.row === row)!.usd + 6380);
  store.undo(); near(it().amount, was.assets.find((a) => a.row === row)!.amount); assert.equal(it().held?.symbol ?? null, null);
  assert.throws(() => store.change({ do: 'market', row, symbol: 'not a symbol!' }), /symbol/); assert.throws(() => store.change({ do: 'contribution', row, salary: 1000, mine: 500, match: 0 }), /percentages/);
});

const two: Prices = { AAA: { '2026-12-31': 10, '2027-01-15': 12 }, BBB: { '2026-12-31': 50, '2027-01-15': 40 } };
const three = [{ name: 'aaa', shares: 60, amount: 600 }, { name: 'BBB', amount: 300 }, { name: 'Stable value', amount: 100, still: true }];
test('market: an account with several funds moves with each one, and a paycheck buys all of them', () => {
  const h = { funds: [{ name: 'AAA', symbol: 'AAA', shares: 60, amount: 600 }, { name: 'BBB', symbol: 'BBB', amount: 300 }, { name: 'Stable value', amount: 100 }], base: { amount: 1000, date: '2026-12-31' } };
  const w = worthOn(h, 100, ['2027-01-08'], two, '2027-01-16');
  // 60 x 12, 300 x 0.8, 100, and the paycheck: 60 x 1.2, 30 x 0.8, 10.
  near(w.amount, 720 + 240 + 100 + 72 + 24 + 10); near(w.added, 100); near(w.market, 66); assert.deepEqual(w.funds.map((f) => f.amount), [792, 264, 110]);
  near(worthOn(h, 100, [], {}, '2027-01-16').amount, 1000);
});
test('market: funds are saved with their sum, and a new balance keeps their parts', () => {
  const today = { day: '2026-12-31' }, { store, it } = start(today), row = it().row; store.prices = () => two;
  store.change({ do: 'contribution', row, salary: 52000, mine: 5, match: 4 });
  store.change({ do: 'market', row, symbol: null, funds: three, date: '2026-12-31' });
  near(it().amount, 1000); assert.deepEqual(store.symbols(), ['AAA', 'BBB']); assert.equal(it().held!.pay!.mine, 5); assert.equal(it().held!.funds.length, 3);
  store.change({ do: 'asset', row, amount: 2000 }); assert.deepEqual(it().held!.funds.map((f) => f.amount), [1200, 600, 200]);
  store.undo(); assert.deepEqual(it().held!.funds.map((f) => f.amount), [600, 300, 100]);
  assert.throws(() => store.change({ do: 'market', row, symbol: null, funds: [{ name: 'Stable value', amount: 5 }] }), /market symbol/);
  assert.throws(() => store.change({ do: 'market', row, symbol: null, funds: [{ name: '', amount: 5 }] }), /name of each/);
  store.change({ do: 'market', row, symbol: 'AAA', amount: 500, date: '2026-12-31' }); assert.equal(it().held!.funds.length, 0); assert.equal(it().held!.symbol, 'AAA');
});
test('market: a price that is already the last one is not asked for again', async () => {
  assert.equal(lastClose(new Date('2027-01-05T15:00:00Z')), '2027-01-04'); assert.equal(lastClose(new Date('2027-01-06T02:00:00Z')), '2027-01-05'); assert.equal(lastClose(new Date('2027-01-04T15:00:00Z')), '2027-01-01');
  const root = mkdtempSync(join(tmpdir(), 'market-')), old = { '2020-01-02': '5' }; let asked = 0, closes: Record<string, string> = { '2999-01-01': '5' };
  const make = () => new Market(root, async () => { asked++; return answer(closes); }, 0), m = make();
  m.setKey('SAMPLEKEY123'); await m.refresh(['AAA', 'BBB']); assert.equal(asked, 2);
  await m.refresh(['AAA', 'BBB'], true); assert.equal(asked, 2);
  m.setKey('SAMPLEKEY456'); await m.refresh(['AAA', 'BBB'], true); assert.equal(asked, 3); // One price shows that a new key works.
  closes = old; await m.refresh(['CCC']); assert.equal(asked, 4);
  await make().refresh(['CCC']); assert.equal(asked, 4); // Opening the app again does not use up the day.
  await make().refresh(['CCC'], true); assert.equal(asked, 5);
});

test('map: the boxes fill the space, each as large as its part', () => {
  const page = readFileSync(new URL('../app/page.html', import.meta.url), 'utf8'), at = page.indexOf('function treemap('), code = page.slice(at, page.indexOf('\n}\n', at) + 2);
  const map = new Function(`${code}; return treemap;`)() as (sizes: number[], w: number, h: number) => number[][];
  for (const [w, h] of [[340, 300], [1000, 380]] as const) {
    const sizes = [50, 20, 10, 10, 7, 3], boxes = map(sizes, w, h);
    boxes.forEach(([x, y, bw, bh], i) => { assert.ok(Math.abs(bw! * bh! - sizes[i]! / 100 * w * h) < .01); assert.ok(x! >= -.01 && y! >= -.01 && x! + bw! <= w + .01 && y! + bh! <= h + .01); });
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a[0]! + a[2]! <= b[0]! + .01 || b[0]! + b[2]! <= a[0]! + .01 || a[1]! + a[3]! <= b[1]! + .01 || b[1]! + b[3]! <= a[1]! + .01, 'two boxes overlap');
  }
  assert.equal(map([5], 100, 100).length, 1);
});
test('market: a paycheck that added nothing is taken out, and the next ones still count', () => {
  const today = { day: '2026-12-31' }, { store, it } = start(today), row = it().row;
  store.change({ do: 'asset', row, amount: 4000 }); store.change({ do: 'contribution', row, salary: 52000, mine: 5, match: 4 });
  const each = it().each, pays = store.state().upcoming.filter((u) => u.what === 'Paycheck' && u.date > '2026-12-31').map((u) => u.date), end = store.state().results.worthEnd;
  today.day = pays[1]!; store.settle(); near(it().amount, 4000 + 2 * each); const was = store.state();
  const s = store.change({ do: 'noAdd', row, date: pays[0]!, skip: true });
  near(it().amount, 4000 + each); assert.equal(it().held!.checks, 1); assert.deepEqual(it().held!.days.slice(0, 2).map((d) => d.skip), [true, false]);
  near(s.results.worth, was.results.worth - each); near(s.goals.retire.have, was.goals.retire.have - each); assert.ok(end - s.results.worthEnd >= each - 0.02 && end - s.results.worthEnd < each * 1.2);
  near(s.results.worthParts.reduce((n, x) => n + x.usd, 0), s.results.worthEnd, 1); assert.ok(JSON.stringify(s.future) !== JSON.stringify(was.future));
  store.change({ do: 'market', row, symbol: null, funds: three, date: '2026-12-31' }); store.prices = () => ({}); store.settle(); near(it().amount, 1000 + each);
  store.change({ do: 'noAdd', row, date: pays[0]!, skip: false }); near(it().amount, 1000 + 2 * each); near(store.state().results.worthEnd - s.results.worthEnd, each - 3000, each * 2);
  assert.throws(() => store.change({ do: 'noAdd', row, date: '2027-01-03', skip: true }), /no paycheck/);
});
test('market: what goes into a stock purchase plan is added on each payday too, apart from the retirement goal', () => {
  const today = { day: '2026-12-31' }, { store, it } = start(today), plan = () => store.state().assets.find((a) => a.name === 'Stock plan')!;
  store.change({ do: 'newAsset', name: 'Stock plan', amount: 600, currency: 'USD', retirement: false, date: '2026-12-31' });
  const s = store.change({ do: 'contribution', row: plan().row, salary: 52000, mine: 10, match: 0 }), each = (52000 * 0.1) / s.payTimes; near(plan().each, each); near(plan().amount, 600);
  const pays = s.upcoming.filter((u) => u.what === 'Paycheck' && u.date > '2026-12-31').map((u) => u.date), other = it().amount;
  today.day = pays[0]!; store.settle(); const later = store.state();
  near(plan().amount, 600 + each); near(later.results.worth, s.results.worth + each + it().amount - other); near(later.goals.retire.have - s.goals.retire.have, it().amount - other); near(later.results.worthEnd, s.results.worthEnd);
  store.settle(); near(plan().amount, 600 + each);
});
