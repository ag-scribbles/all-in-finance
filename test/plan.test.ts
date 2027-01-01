import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rhythm } from '../app/draft.ts';
import { payCards, planCards } from '../app/planner.ts';
import { rebuild, setupNow } from '../app/rebuild.ts';
import { checkSetup, paydays, type Setup } from '../app/setup.ts';
import { open, plan } from './plan.ts';

const near = (a: number, b: number, by = 0.01) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);
const usd = (more: Partial<Setup> = {}) => plan({ countries: 'US', rate: 1, debts: [{ name: 'Card', kind: 'card', owed: 1500, currency: 'USD', rate: 24, payment: 50, fee: 0, day: 25, full: false }], assets: [], ...more });

test('pay: how often it comes, from its dates', () => {
  assert.equal(rhythm(['2026-11-06', '2026-11-13', '2026-11-20'], 'US').every, 'week');
  assert.equal(rhythm(['2026-10-30', '2026-11-13', '2026-11-27'], 'US').every, '2weeks');
  assert.deepEqual(rhythm(['2026-10-15', '2026-10-30', '2026-11-13', '2026-11-30', '2026-12-15'], 'MX'), { every: 'twice', days: [15, 31], sure: true });
  assert.deepEqual(rhythm(['2026-09-30', '2026-10-30', '2026-11-30'], 'US'), { every: 'month', days: [31], sure: true });
});

test('pay: every payday of the plan', () => {
  const days = (pay: Partial<Setup['pay']>) => paydays(plan({ pay: { ...plan().pay, ...pay } }));
  assert.deepEqual(days({}).slice(0, 2), ['2027-01-08', '2027-01-22']);
  assert.deepEqual(days({ every: 'twice', days: [15, 31] }).slice(0, 5), ['2026-12-31', '2027-01-15', '2027-01-31', '2027-02-15', '2027-02-28']);
  assert.equal(days({ every: 'month', days: [31] }).length, 13);
});

test('setup: what is missing or wrong is said in words', () => {
  const today = '2026-12-27', wrong = (more: object, words: RegExp) => assert.throws(() => checkSetup({ ...plan(), ...more }, today), words);
  assert.deepEqual(checkSetup(plan(), today), plan({ pay: { ...plan().pay, days: [] } }));
  wrong({ cash: null }, /money in your bank is missing/);
  wrong({ living: 'lots' }, /Living costs is missing/);
  wrong({ debts: [{ ...plan().debts[0], rate: null }].map((d) => ({ ...d, rate: 'x' })) }, /interest of Gold card/);
  wrong({ bills: [plan().bills[0], plan().bills[0]] }, /Two things are called "rent"/);
  wrong({ countries: 'FR' }, /where you have accounts/);
  wrong({ year: 2031 }, /this year or the next/);
  assert.equal(checkSetup({ ...plan(), countries: 'MX', main: 'USD', rate: 18 }, today).main, 'MXN'); // One country has one currency.
});

test('cards: the least on each one, and what is left to the most expensive, never below the limit', () => {
  const card = (name: string, owed: number, rate: number) => ({ name, owed, rate, least: 40, day: 25, full: false, perUsd: 1 });
  const flows = Array.from({ length: 12 }, (_, i) => ({ date: `2027-${String(i + 1).padStart(2, '0')}-01`, usd: 2000 }));
  const pays = payCards({ year: 2027, from: '2027-01-01', cash: 0, keep: 300, livingDay: 1500 * 12 / 365, flows, cards: [card('Cheap', 1000, 10), card('Costly', 1000, 50)] });
  assert.ok((pays.get('Costly')![0] as number) > (pays.get('Cheap')![0] as number));
  assert.ok(pays.get('Costly')!.indexOf('all') < pays.get('Cheap')!.indexOf('all'));
  for (const more of [{}, { cash: 200 }, { living: 1500 }]) {
    const { store } = open('2026-12-27', usd(more)), { results: r } = store.state();
    assert.ok(r.low.cash >= 299.5 || r.low.cash >= store.tryOut([{ do: 'owed', debt: 'Card', amount: 0 }]).low.cash - 2000, String(r.low.cash));
  }
  assert.deepEqual(planCards(usd({ debts: [{ ...usd().debts[0]!, full: true }] })).get('Card')!.slice(0, 2), ['all', 'all']);
});

test('workbook: one currency, no debts, and a plan that starts in the middle of the year', () => {
  const mx = open('2027-06-20', plan({ countries: 'MX', main: 'MXN', rate: 1, from: '2027-06-20', cash: 20000, living: 9000, pay: { amount: 15000, currency: 'MXN', every: 'twice', next: '2027-06-20', days: [15, 31] }, bills: [{ name: 'Renta', amount: 7000, currency: 'MXN', day: 3, category: 'Rent' }], debts: [], once: [], assets: [], retire: { age: null, at: 65, monthly: 0 } })).store.state();
  assert.deepEqual([mx.fx, mx.both, mx.debts.length, mx.everyText], [1, false, 0, 'twice a month']);
  assert.equal(mx.upcoming.filter((u) => u.what === 'Paycheck').length, 13);
  near(mx.results.cash.at(-1)!.cash, 20000 + 13 * 15000 - 6 * 7000 - 9000 * 12 / 365 * 195);
  near(mx.results.worthEnd, mx.results.cash.at(-1)!.cash);
  const end = mx.future.cases.normal.points.find((p) => p.date === '2027-12-31')!;
  near(end.cash + end.invested, mx.results.cash.at(-1)!.cash, 50); // What is invested grows a little.
});

test('change of plan: what was typed and paid stays', () => {
  const { store } = open('2027-01-05'), rent = store.state().upcoming.find((u) => u.what === 'Rent')!;
  store.change({ do: 'paid', row: rent.row, paid: true });
  store.change({ do: 'add', date: '2027-01-04', what: 'Lunch', type: 'Spending', category: 'Eating out', account: '', amount: 12, currency: 'USD' });
  store.change({ do: 'goal', row: null, name: 'Trip', target: 1000, saved: 250, currency: 'USD', by: null });
  store.change({ do: 'plan', debt: 'Gold card', month: 1, amount: 1234 });
  store.change({ do: 'future', months: 4 });
  store.change({ do: 'card', debt: 'Gold card', account: null, closes: 3, due: 25 });
  const before = store.state(), old = setupNow(store.workbook, plan()), next = { ...old, bills: [...old.bills, { name: 'Phone', amount: 40, currency: 'USD' as const, day: 1, category: 'Bills and utilities', since: '2027-01-05' }], pay: { ...old.pay, amount: 2300 } };
  store.replace(rebuild(store.workbook, old, next).bytes);
  const after = store.state();
  assert.deepEqual(after.entries, before.entries);
  assert.deepEqual([after.balance, after.goals.own[0]!.name, after.debts[0]!.months[0]!.plan, after.future.wishes.months], [before.balance, 'Trip', 1234, 4]);
  assert.equal(after.upcoming.find((u) => u.what === 'Rent')!.done, true);
  assert.equal(store.cards([])[0]!.closesDay, 3);
  const phone = after.upcoming.filter((u) => u.what === 'Phone');
  assert.deepEqual([phone.length, phone[0]!.date], [11, '2027-02-01']); // Not the one before it was added.
  assert.equal(after.pay, 2300);
});

test('change of plan: a new year keeps the entries and starts again', () => {
  const { store } = open('2027-12-20');
  store.change({ do: 'add', date: '2027-12-19', what: 'Lunch', type: 'Spending', category: 'Eating out', account: '', amount: 12, currency: 'USD' });
  const old = setupNow(store.workbook, plan()), next = { ...old, year: 2028, from: '2027-12-20', once: [] };
  store.replace(rebuild(store.workbook, old, next, true).bytes);
  const s = store.state();
  assert.deepEqual([s.year, s.entries.length, s.upcoming.every((u) => !u.done)], [2028, 1, true]);
  near(s.debts.find((d) => d.name === 'House loan')!.owed, old.debts[1]!.owed);
});

test('change of plan: another main currency, and a second country', () => {
  const { store } = open('2027-01-05'), usd = setupNow(store.workbook, plan());
  const pesos = { ...usd, main: 'MXN' as const, living: 9000, keep: 5400, cash: 16200, retire: { ...usd.retire, monthly: 36000 } }, before = store.state();
  store.replace(rebuild(store.workbook, usd, pesos).bytes);
  const after = store.state();
  assert.deepEqual([after.main, after.balance.amount, after.balance.currency, after.livingCurrency], ['MXN', 16200, 'MXN', 'MXN']);
  near(after.results.start, before.results.start);
  near(after.results.low.cash, before.results.low.cash);
  near(after.goals.retire.monthly, 2000);
  assert.equal(setupNow(store.workbook, pesos).retire.monthly, 36000);

  const one = open('2027-01-05', plan({ countries: 'MX', main: 'MXN', rate: 1, cash: 20000, living: 9000, pay: { ...plan().pay, amount: 15000, currency: 'MXN' }, bills: [], once: [], debts: [], assets: [] })).store;
  one.change({ do: 'future', cost: 18000 });
  const mx = setupNow(one.workbook, plan({ ...plan(), countries: 'MX', main: 'MXN', rate: 1, pay: { ...plan().pay, currency: 'MXN' }, bills: [], once: [], debts: [], assets: [] }));
  one.replace(rebuild(one.workbook, mx, { ...mx, countries: 'both', rate: 18 }).bytes);
  const two = one.state();
  assert.deepEqual([two.both, two.fx, two.balance.amount, two.future.wishes.cost], [true, 18, 20000, 1000]);
});

test('change of plan: a new amount and day of money that comes once stay', () => {
  const { store } = open('2027-01-05'), item = store.state().once[0]!;
  store.change({ do: 'once', row: item.row, count: true, amount: 1234, date: '2027-06-20' });
  const now = setupNow(store.workbook, plan()).once[0]!;
  assert.deepEqual([now.amount, now.date], [1234, '2027-06-20']);
});
