import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeOn, Market, type Prices, pricesFrom, worthOn } from '../app/market.ts';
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
