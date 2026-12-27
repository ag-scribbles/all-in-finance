import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Facts, future, type Item, WISHES } from '../app/future.ts';
import { open as openPlan } from './plan.ts';

const open = (today = '2026-12-28') => openPlan(today).store;
const near = (a: number, b: number, by = 0.01) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

test('projections: the normal case is the plan of the workbook', () => {
  const store = open();
  const { year: y } = store.state().future.cases.worst;
  near(store.state().results.start + y.income + y.extra - y.bills - y.living - y.loans - y.cards, y.cash + y.invested);
  const { results: r, future: f, goals, debts } = store.change({ do: 'future', invest: 0 }), points = f.cases.normal.points;
  for (const [i, m] of r.months.entries()) {
    near(points[i + 1]!.cash, r.cash.filter((c) => c.date.startsWith(m.month.slice(0, 7))).at(-1)!.cash);
    near(points[i + 1]!.loans, debts.filter((d) => d.kind === 'Loan').reduce((n, d) => n + d.months[i]!.left / 18, 0));
  }
  near(points[0]!.worth, r.worth);
  near(points[12]!.worth, r.worthEnd);
  near(f.cases.normal.low.cash, r.low.cash);
  assert.equal(f.cases.normal.low.date, r.low.date);
  assert.equal(f.cases.normal.cardFree!.slice(0, 7), r.cardFree!.slice(0, 7));
  near(f.cases.normal.savings.at(-1)!.usd, goals.retire.reach);
});

/** A year of made-up numbers: 2,000 every two weeks, rent, and a card with interest. */
function facts(more: Partial<Facts> = {}): Facts {
  const items: Item[] = [];
  for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 14 * 864e5) items.push({ date: new Date(t).toISOString().slice(0, 10), what: 'Paycheck', kind: 'Income', amount: 2000, currency: 'USD', done: false });
  for (let m = 1; m <= 12; m++) items.push({ date: `2027-${String(m).padStart(2, '0')}-10`, what: 'Rent', kind: 'Bill', amount: 1000, currency: 'USD', done: false });
  items.push({ date: '2027-03-15', what: 'March bonus', kind: 'Income', amount: 6000, currency: 'USD', done: false });
  items.sort((a, b) => a.date.localeCompare(b.date));
  return {
    year: 2027, from: '2027-01-01', cash: 1000, fx: 20, monthly: ['Rent'], pay: '2weeks', living: { amount: 1500, currency: 'USD' }, items, assets: [],
    debts: [{ name: 'Blue', kind: 'Card', currency: 'USD', rate: 0.6, day: 25, months: Array.from({ length: 12 }, (_, i) => ({ start: i ? 0 : 3000, interest: i ? 0 : 150, plan: i ? 0 : 'all' as const, pays: i ? 0 : 3150 })) }],
    retire: { age: 60, at: 60, have: 0, need: 0, goingIn: 0, growth: 0.05 }, ...more,
  };
}

test('projections: a card with interest gets less when money is tight, and is still paid off', () => {
  const { points, cardFree, low } = future(facts(), WISHES).cases.normal;
  const first = points[1]!.cards;
  assert.ok(first > 100 && first <= 3150 - 3000 * 0.065, `${first}`);
  assert.ok(low.cash > -0.01, `${low.cash}`);
  assert.ok(cardFree! > '2027-01-31' && cardFree! <= '2027-04-30', String(cardFree));
  assert.ok(points[1]!.added === 0, 'nothing is invested before the card is paid');
});

test('projections: investing waits for the emergency savings, and every dollar of the year is counted once', () => {
  const f = facts(), room = future(f, WISHES);
  near(room.target, 6 * 2500);
  assert.deepEqual(room.costs.map((c) => c.what), ['Rent', 'Living costs']);
  for (const k of ['best', 'normal', 'worst'] as const) {
    const { fund, points, year: y } = room.cases[k];
    assert.ok(points.every((p) => p.added <= p.room && (p.added === 0 || (fund && p.date >= fund))));
    near(f.cash + y.income + y.extra - y.bills - y.living - y.loans - y.cards, y.cash + y.invested);
  }
  near(room.cases.normal.year.extra, 6000);
  near(room.cases.worst.year.extra, 0);
  const ends = (['best', 'normal', 'worst'] as const).map((k) => room.cases[k].points.at(-1)!.worth);
  assert.ok(ends[0]! > ends[1]! && ends[1]! > ends[2]!);
  assert.ok(future(f, { ...WISHES, invest: 50 }).cases.normal.points.every((p) => p.added <= 50));
});

test('projections: what the person changes is saved, checked and undone', () => {
  const store = open(), f = () => store.state().future;
  store.change({ do: 'future', months: 3, cost: 1000 });
  near(f().target, 3000);
  const worst = { ...WISHES.worst, bonus: 0.5 };
  store.change({ do: 'future', worst });
  assert.deepEqual([f().wishes.worst.bonus, f().wishes.months], [0.5, 3]);
  store.change({ do: 'future', reset: true });
  assert.deepEqual([f().wishes.worst.bonus, f().wishes.months], [0, 3]);
  store.undo();
  assert.equal(f().wishes.worst.bonus, 0.5);
  store.change({ do: 'future', cost: null });
  assert.ok(f().target !== 3000);
  assert.throws(() => store.change({ do: 'future', months: 0 }), /months/);
  assert.throws(() => store.change({ do: 'future', worst: { ...worst, fx: Number.NaN } }), /exchange/);
  const more = store.tryOut([{ do: 'number', name: 'living', value: 1700 }]);
  assert.ok(more.future.cases.normal.points[12]!.worth < f().cases.normal.points[12]!.worth);
});
