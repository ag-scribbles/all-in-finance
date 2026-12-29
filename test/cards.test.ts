import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardsOf, readNotes, type Around, type Notes } from '../app/cards.ts';
import { amexPlans, banamexPlans } from '../src/banks.ts';
import { open as openPlan } from './plan.ts';

const open = (today = '2026-12-28') => openPlan(today).store;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
const lines = (...texts: string[]) => texts.map((text) => ({ text, words: [] }));

test('installments: read from both kinds of statement', () => {
  const amex = amexPlans(lines(
    'TIENDA UNO 10 de May 1,200.00 0.00% 500.00 7 de 12 100.00',
    'PLAN DE PAGOS DIFERIDOS 08 de Sep 600.00 1.00% 300.00 3 de 6 106.96',
    'OTRA TIENDA 10 de May 1,200.00 0.00% 0.00 12 de 12 100.00',
  ), [{ date: '2026-11-09', description: 'TIENDA UNO CARGO 07 DE 12', amount: -100 }], '2026-12-08');
  assert.deepEqual(amex.map((p) => [p.owed, p.billed, p.of, p.monthly, p.fee, p.next]), [[500, 7, 12, 100, 0, '2026-12-09'], [300, 3, 6, 106.96, 6.96, '2027-01-08']]);
  const banamex = banamexPlans(lines('12-nov-2026 TIENDA DOS $1,500.00 $400.00 $100.00 11 de 15', '03-ago-2026 DIFERIMIENTO DE $1,000.00 $700.00 $20.00 $3.20 $83.00 4 de 12'), '2026-12-11');
  assert.deepEqual(banamex.map((p) => [p.name, p.owed, p.monthly, p.next]), [['TIENDA DOS', 400, 100, '2026-12-12'], ['DIFERIMIENTO DE', 700, 106.2, '2027-01-03']]);
});

const debt = { name: 'Blue', kind: 'Card', currency: 'MXN', owed: 1000, rate: 0.6 };
const plan = { name: 'Laptop', amount: 1200, owed: 600, billed: 6, of: 12, monthly: 100, fee: 0, next: '2027-01-08' };
const read = [{ account: 'MX - Blue', closes: '2026-12-08', due: '2026-12-28', full: 400, minimum: 50, owed: 1000, plans: [plan] }];
const notes = (paid?: number, more: Partial<Notes> = {}): Notes => ({ ...readNotes(''), cards: [{ debt: 'Blue', account: 'MX - Blue', closes: 8, due: 28, balance: { amount: 1000, date: '2026-12-08', same: 0 }, ...(paid === undefined ? {} : { paid: { closes: '2026-12-08', amount: paid } }) }], ...more });
const one = (n: Notes, more: Partial<Around> = {}) => cardsOf(n, { debts: [debt], read, bought: [], paid: [], planned: [], today: '2026-12-20', ...more })[0]!;

test('cards: a bill is due, covered or late, and the open bill is not asked twice', () => {
  const open = one(notes());
  assert.equal(open.last!.state, 'due');
  assert.equal(open.next!.due, '2027-01-28');
  near(open.next!.about, 100); // One installment. The 400 are on the open bill.
  assert.equal(one(notes(), { today: '2026-12-29' }).last!.state, 'late');
  assert.equal(one(notes(400)).last!.state, 'paid');
  const minimum = one(notes(50));
  assert.equal(minimum.last!.state, 'minimum');
  near(minimum.next!.about, 1000 - 500 + 1000 * 0.05); // Everything but five installments, and a month of interest.
});

test('cards: purchases and payments after the balance change what is owed', () => {
  const at = (date: string, amount: number, row = 1) => ({ debt: 'Blue', date, amount, row, typed: true });
  const c = one(notes(), { bought: [at('2026-12-10', 80), at('2026-12-01', 999)], paid: [at('2026-12-15', 400)] });
  assert.deepEqual([c.spent, c.sent, c.owed, c.last!.state], [80, 400, 680, 'paid']);
  near(c.next!.about, 180);
});

test('installments: they count down, and a statement replaces the one typed by hand', () => {
  const now = one(notes()).plans[0]!, later = one(notes(), { today: '2027-02-10' }).plans[0]!;
  assert.deepEqual([now.owed, now.billed, now.next, now.ends], [600, 6, '2027-01-08', '2027-06-28']);
  assert.deepEqual([later.owed, later.billed, later.next], [400, 8, '2027-03-08']);
  const typed = { ...plan, debt: 'Blue', name: 'My laptop' };
  const same = one(notes(undefined, { plans: [{ ...typed, next: '2026-12-08' }] })).plans;
  assert.deepEqual(same.map((p) => p.name), ['My laptop']);
  assert.equal(one(notes(undefined, { plans: [{ ...typed, amount: 300, owed: 300, billed: 0, of: 3 }] })).plans.length, 2);
  assert.equal(one(notes(undefined, { gone: [now.id] })).plans.length, 0);
});

test('installments: equal payments with interest pay off the balance', () => {
  const p = one(notes(), { read: [{ ...read[0]!, plans: [{ ...plan, monthly: 110 }] }] }).plans[0]!;
  near(p.pays.reduce((n, x) => n + x.amount, 0), 660);
  near(p.extra, 60);
});

test('installments: a monthly fee on the first amount counts as interest', () => {
  const of = (p: object) => one(notes(), { read: [{ ...read[0]!, plans: [{ ...plan, ...p }] }] }).plans[0]!;
  // 9,000 in 3 parts, with a fee of 2% and its tax each month: 3,000 + 208.80
  const p = of({ name: 'PLAN DE PAGOS DIFERIDOS', amount: 9000, owed: 6000, billed: 1, of: 3, monthly: 3208.8, fee: 208.8 });
  near(p.extra, 417.6);
  const monthly = p.rate / 12, worth = [1, 2, 3].reduce((n, i) => n + 3208.8 / (1 + monthly) ** i, 0);
  assert.ok(Math.abs(worth - 9000) < 1 && p.rate > .4 && p.rate < .42, String(p.rate));
  assert.equal(of({}).rate, 0);
});


test('app: the reasons add up to the totals', () => {
  const { results: r, assets, debts } = open('2026-12-28').state();
  for (const c of r.cash) {
    const days = Math.round((Date.parse(c.date) - Date.parse(r.cash[0]!.date)) / 864e5) + 1;
    near(r.start + r.flow.filter((x) => x.date <= c.date).reduce((n, x) => n + (x.in ? x.usd : -x.usd), 0) - r.livingDay * days, c.cash);
  }
  near(r.yearParts.reduce((n, p) => n + (p.kind === 'Income' ? p.usd : -p.usd), 0), r.saved);
  near(r.worthParts.reduce((n, p) => n + p.usd, 0), r.worthEnd);
  near(assets.reduce((n, a) => n + a.usd, 0) - debts.reduce((n, d) => n + d.usd, 0), r.worth);
});

test('app: card notes are saved, checked and undone', () => {
  const store = open('2026-12-28'), name = store.state().debts.find((d) => d.kind === 'Card')!.name, card = () => store.cards([]).find((c) => c.debt === name)!;
  store.change({ do: 'card', debt: name, account: null, closes: 20, due: 10 });
  store.change({ do: 'bill', debt: name, closes: '2026-12-20', due: '2027-01-10', full: 5000, minimum: 700, paid: 700 });
  assert.deepEqual([card().last!.state, card().next!.due], ['minimum', '2027-02-10']);
  store.change({ do: 'addPlan', debt: name, name: 'Phone', amount: 1200, of: 12, left: 12, monthly: 100, next: '2027-01-20' });
  const { id } = card().plans[0]!;
  store.change({ do: 'namePlan', id, name: 'New phone' });
  assert.equal(card().plans[0]!.name, 'New phone');
  store.change({ do: 'dropPlan', id });
  assert.equal(card().plans.length, 0);
  store.undo();
  assert.equal(card().plans.length, 1);
  assert.throws(() => store.change({ do: 'card', debt: name, account: null, closes: 40, due: 10 }));
  assert.throws(() => store.change({ do: 'addPlan', debt: name, name: 'Phone', amount: 1200, of: 3, left: 5, monthly: 100, next: '2027-01-20' }));
});
