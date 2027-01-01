import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sortStores, choose, chosen } from '../app/sorting.ts';
import { subscriptions, type SubNote } from '../app/subs.ts';
import { bankMonths } from '../src/import.ts';
import { matchTransfers } from '../src/classify.ts';
import { bestCategory } from '../src/stores.ts';
import { open } from './plan.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
const buy = (what: string, account: string, amount: number, more = {}) => ({ do: 'add' as const, date: '2027-01-05', what, type: 'Spending' as const, category: 'Shopping', account, amount, currency: 'USD' as const, ...more });

test('live: a card purchase is owed at once in every total, and removing it takes it back', () => {
  const { store } = open(); store.settle();
  store.change({ do: 'card', debt: 'Gold card', account: 'MX - Card', closes: 3, due: 25 });
  const owed = () => store.state().debts.find((d) => d.name === 'Gold card')!.owed, start = owed(), worth = store.state().results.worth, fx = store.state().fx;
  store.change(buy('Lamp', 'MX - Card', 360, { currency: 'MXN' }));
  near(owed(), start + 360); near(store.state().results.worth, worth - 360 / fx); near(store.cards([]).find((c) => c.debt === 'Gold card')!.owed, start + 360);
  const row = store.state().entries.at(-1)!.row;
  store.change({ do: 'edit', row, date: '2027-01-05', what: 'Lamp', type: 'Spending', category: 'Shopping', amount: 180, currency: 'MXN' });
  near(owed(), start + 180);
  store.change({ do: 'delete', row }); near(owed(), start); near(store.state().results.worth, worth);
  store.change(buy('Rug', 'MX - Card', 90, { currency: 'MXN' })); store.undo(); store.settle(); near(owed(), start);
});

test('live: a new balance starts again, with what was typed before it', () => {
  const { store } = open(); store.settle();
  store.change({ do: 'card', debt: 'Gold card', account: 'MX - Card', closes: 3, due: 25 });
  store.change(buy('Lamp', 'MX - Card', 360, { currency: 'MXN' }));
  store.change({ do: 'owed', debt: 'Gold card', amount: 20000 });
  const owed = () => store.state().debts.find((d) => d.name === 'Gold card')!.owed;
  near(owed(), 20000); store.settle(); near(owed(), 20000);
  store.change(buy('Vase', 'MX - Card', 50, { currency: 'MXN' })); near(owed(), 20050);
});

test('live: the bank goes down with a debit purchase, not with a card one, and the forecast does not count it twice', () => {
  const { store } = open(); store.settle();
  const bank = () => store.state().balance.amount, start = bank(), low = store.state().results.low.cash, worth = store.state().results.worth;
  store.change(buy('Lamp', 'US - Bank', 40)); near(bank(), start - 40); near(store.state().results.worth, worth - 40); near(store.state().results.low.cash, low);
  store.change(buy('No account', '', 10)); store.change(buy('Coffee', 'Cash', 5)); near(bank(), start - 40);
  store.change({ do: 'balance', amount: 500, paid: [], notPaid: [] }); near(bank(), 500);
  store.change(buy('Book', 'US - Bank', 20)); near(bank(), 480); store.undo(); near(bank(), 500);
});

test('live: a payment marked in the plan leaves the bank once', () => {
  const { store } = open(); store.settle();
  const item = store.state().upcoming.find((u) => u.kind !== 'Income' && u.currency === 'USD' && u.date >= '2026-12-28' && u.date <= '2027-01-31')!, start = store.state().balance.amount;
  store.change({ do: 'paid', row: item.row, paid: true });
  near(store.state().balance.amount, start - item.amount);
});

const line = (row: number, date: string, what: string, amount: number, more = {}) => ({ row, date, what, type: 'Spending', category: 'Subscriptions', account: 'US - Blue card', amount, currency: 'USD', usd: amount, from: 'Statement', ...more });
const today = '2027-01-10';
test('subscriptions: the card, the next charge and the price now', () => {
  const s = subscriptions([line(1, '2026-10-14', 'NETFLIX.COM', 11), line(2, '2026-11-14', 'NETFLIX.COM', 11), line(3, '2026-12-14', 'NETFLIX.COM', 13)], {}, [], today);
  assert.deepEqual(s.map((x) => [x.name, x.account, x.amount, x.every, x.next, x.state, x.charges.length]), [['Netflix', 'US - Blue card', 13, 'month', '2027-01-14', 'active', 3]]);
});
test('subscriptions: one company with two prices is two, and a restaurant is none', () => {
  const list = [['2026-11-02', 4], ['2026-11-20', 9], ['2026-12-02', 4], ['2026-12-20', 9]].map(([d, a], i) => line(i, d as string, 'APPLE.COM/BILL 555', a as number));
  const lunch = ['2026-10-05', '2026-11-05', '2026-12-05'].map((d, i) => line(10 + i, d, 'Sample Noodles', 12, { category: 'Eating out' }));
  assert.deepEqual(subscriptions([...list, ...lunch], {}, [], today).map((x) => [x.name, x.amount, x.next]), [['Apple', 9, '2027-01-20'], ['Apple', 4, '2027-02-02']]);
});
test('subscriptions: canceled ones wait, and a charge after that is a warning', () => {
  const list = [line(1, '2026-11-14', 'NETFLIX.COM', 11), line(2, '2026-12-14', 'NETFLIX.COM', 11)], key = subscriptions(list, {}, [], today)[0]!.key, notes: Record<string, SubNote> = { [key]: { ended: '2026-12-20' } };
  assert.equal(subscriptions(list, notes, [], today)[0]!.state, 'canceled');
  const more = subscriptions([...list, line(3, '2027-01-09', 'NETFLIX.COM', 11)], notes, [], today)[0]!;
  assert.deepEqual([more.state, more.again], ['active', '2027-01-09']);
  assert.equal(subscriptions([line(9, '2026-12-14', 'Nintendo 5', 50)], {}, [], today)[0]!.maybe, true);
  assert.equal(subscriptions(list, { [key]: { no: true } }, [], today).length, 0);
  assert.equal(subscriptions([...list, line(4, '2027-02-20', 'Lamp', 5, { category: 'Shopping' })], {}, [], '2027-02-21')[0]!.state, 'stopped');
});

test('stores: known names, and the longest one wins', () => {
  assert.deepEqual(['REGAL CINEMAS 0001', 'COSTCO GAS #0001', 'COSTCO WHSE #0001', 'Nobody Knows LLC'].map((w) => bestCategory(w, 'Other')), ['Entertainment', 'Gas and car', 'Groceries', 'Other']);
  assert.equal(bestCategory('REGAL CINEMAS', 'Gifts'), 'Gifts');
});
test('stores: each unknown one is asked once, offline ones again, and the person decides', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stores-')), entries = [line(1, today, 'Zebra Kitchen 22', 5, { category: 'Other' }), line(2, today, 'Zebra Kitchen 40', 6, { category: 'Other' }), line(3, today, 'Cinemark', 7, { category: 'Other' })];
  const all = () => entries, categories = () => ['Eating out', 'Other']; let asked = 0;
  assert.deepEqual((await sortStores(root, all, categories, async () => { throw new Error('offline'); })).map((x) => x.row), [3]);
  const find = async () => { asked++; return 'Eating out'; };
  assert.deepEqual((await sortStores(root, all, categories, find)).map((x) => [x.row, x.category]), [[1, 'Eating out'], [2, 'Eating out'], [3, 'Entertainment']]);
  await sortStores(root, all, categories, find); assert.equal(asked, 1);
  choose(root, ['Zebra Kitchen 22'], 'Other'); assert.deepEqual((await sortStores(root, all, categories, find)).map((x) => x.row), [3]);
  choose(root, ['Zebra Kitchen 22'], 'Gifts'); assert.equal(chosen(root)('ZEBRA KITCHEN 9'), 'Gifts');
});
test('stores: sorting is one save, and adds the new category to the list', () => {
  const { store } = open(); store.change(buy('Cinemark', 'US - Bank', 9, { category: 'Other' }));
  const row = store.state().entries.at(-1)!.row, after = store.change({ do: 'sort', list: [{ row, category: 'Entertainment' }] });
  assert.equal(after.entries.at(-1)!.category, 'Entertainment'); assert.ok(after.categories.includes('Entertainment')); assert.ok(after.entries.at(-1)!.limit > 0);
  assert.equal(store.undo().entries.at(-1)!.category, 'Other');
});

const payments = () => { const { store } = open(); store.settle(); store.change({ do: 'card', debt: 'Gold card', account: 'MX - Card', closes: 3, due: 25 }); const owed = () => store.state().debts.find((d) => d.name === 'Gold card')!.owed; return { store, owed, now: store.state().balance.amount, fx: store.state().fx }; };
const down = (amount: number) => ({ do: 'balance' as const, amount, paid: [], notPaid: [] });

test('live: a debit purchase reaches the bank after another one of that day is removed, and an earlier one when the person says so', () => {
  const { store } = open(); store.settle();
  const bank = () => store.state().balance.amount, day = store.state().today, A = 'US - Sample Bank checking', last = () => store.state().entries.at(-1)!, edit = (more: object) => { const e = last(); store.change({ do: 'edit', row: e.row, date: e.date!, what: e.what, type: 'Spending', category: e.category, amount: e.amount, currency: 'USD', ...more }); };
  store.change(buy('Lamp', A, 40)); store.change(down(500)); near(bank(), 500);
  store.change({ do: 'delete', row: last().row }); near(bank(), 500); // The balance was checked after it.
  store.change(buy('Lamp', A, 40)); near(bank(), 460); // The same purchase again is new.
  const early = new Date(Date.parse(day) - 2 * 864e5).toISOString().slice(0, 10);
  store.change({ ...buy('Rug', A, 30), date: early }); near(bank(), 460); assert.equal(last().since, false);
  edit({ inBank: false }); near(bank(), 430); assert.equal(last().since, true);
  edit({ amount: 50 }); near(bank(), 410); // It is still one that the balance did not have.
  edit({ account: 'MX - Sample card' }); near(bank(), 460);
  edit({ account: A, inBank: false }); near(bank(), 410);
  store.change({ do: 'delete', row: last().row }); near(bank(), 460);
  store.change({ ...buy('Vase', A, 20), inBank: true }); near(bank(), 460);
  store.change({ ...buy('Pan', A, 15), date: early, inBank: false }); near(bank(), 445);
  store.change(down(445)); near(bank(), 445); // A new balance has them all.
});
test('live: a card purchase counts after another one of that day is removed', () => {
  const { store, owed } = payments(), card = 'MX - Card';
  store.change(buy('Lamp', card, 360, { currency: 'MXN' })); store.change({ do: 'owed', debt: 'Gold card', amount: 20000 });
  store.change({ do: 'delete', row: store.state().entries.at(-1)!.row }); near(owed(), 20000);
  store.change(buy('Vase', card, 50, { currency: 'MXN' })); near(owed(), 20050);
});
test('left: money that leaves the bank is spending, less what the entries say', () => {
  const { store, now } = payments(), spent = store.state().week.spent;
  store.change(buy('Lamp', 'US - Bank', 40));
  const s = store.change(down(now - 100)), e = s.entries.at(-1)!;
  assert.deepEqual([e.what, e.type, e.category], ['Paid or transferred', 'Spending', 'Paid or transferred']); near(e.amount, 60); near(s.balance.amount, now - 100); near(s.week.spent, spent + 100); assert.equal(s.left.length, 1);
  near(store.change(down(now - 130)).entries.at(-1)!.amount, 90); assert.equal(store.state().left.length, 1); // The same day is one amount.
  assert.equal(store.change({ do: 'keep', row: e.row }).left.length, 0);
  assert.equal(store.change(down(now + 500)).entries.length, s.entries.length); // More money is not spending.
});
test('left: a payment of the plan that is ticked is not left over', () => {
  const { store } = open(); store.settle();
  const s = store.state(), due = s.upcoming.filter((u) => s.since.includes(u.row) && u.kind !== 'Income');
  if (!due.length) return;
  const sum = due.reduce((n, u) => n + u.usd, 0);
  assert.equal(store.change({ do: 'balance', amount: s.balance.amount - sum, paid: due.map((u) => u.row), notPaid: [] }).left.length, 0);
});
test('left: what paid a card lowers its debt and is not spending', () => {
  const { store, owed, now, fx } = payments(), was = owed(), spent = store.state().week.spent, bank = () => store.state().balance.amount;
  const row = store.change(down(now - 100)).entries.at(-1)!.row;
  store.change({ do: 'toCard', row, debt: 'Gold card', amount: 70 });
  near(owed(), was - 70 * fx); near(store.state().week.spent, spent + 30); near(bank(), now - 100); near(store.state().entries.find((e) => e.row === row)!.amount, 30);
  store.change({ do: 'toCard', row, debt: 'Gold card', amount: 30 });
  near(owed(), was - 100 * fx); near(store.state().week.spent, spent); assert.equal(store.state().left.length, 0);
  assert.throws(() => store.change({ do: 'toCard', row, debt: 'House', amount: 1 })); store.undo(); store.undo(); near(owed(), was);
});
test('left: a card that went down by the same is suggested, and is not lowered twice', () => {
  const { store, owed, now, fx } = payments(), was = owed();
  const row = store.change(down(now - 100)).entries.at(-1)!.row;
  assert.equal(store.change({ do: 'owed', debt: 'Gold card', amount: was - 100 * fx }).left[0]!.card, 'Gold card');
  store.change({ do: 'toCard', row, debt: 'Gold card', amount: 100, included: true }); near(owed(), was - 100 * fx);
  store.change(buy('Vase', 'MX - Card', 50, { currency: 'MXN' })); near(owed(), was - 100 * fx + 50);
});
test('left: a planned card payment is ticked and the bank does not move', () => {
  const { store, now } = payments(), plan = store.state().upcoming.find((u) => u.kind === 'Debt payment' && u.what === 'Gold card' && !u.done)!;
  const row = store.change(down(now - 100)).entries.at(-1)!.row, s = store.change({ do: 'toCard', row, debt: 'Gold card', amount: 100, plan: plan.row });
  assert.equal(s.upcoming.find((u) => u.row === plan.row)?.done ?? true, true); near(s.balance.amount, now - 100);
});
test('left: a line that arrives later takes its place, once', () => {
  const { store, now } = payments(), spent = store.state().week.spent;
  store.change(down(now - 100));
  store.change(buy('Sent to Zed', 'US - Bank', 35)); // Typed after the balance, so it is a new one.
  const lines = [{ date: '2027-01-04', what: 'Zed rent', type: 'Spending', category: 'Sent to someone', account: 'US - Bank', amount: 60, currency: 'USD' }];
  store.addPictures([], lines as never); store.settle();
  near(store.state().entries.find((e) => e.what === 'Paid or transferred')!.amount, 40); near(store.state().week.spent, spent + 135);
  store.addPictures([], [{ ...lines[0]!, what: 'Zed two', amount: 40 }] as never); assert.equal(store.state().entries.some((e) => e.what === 'Paid or transferred'), false);
});

test('transfers: a store purchase is never a transfer, also when a payment of that size arrived', () => {
  const t = (account: string, description: string, amount: number, currency: 'USD' | 'MXN', usd: number) => ({ date: '2026-11-10', account, description, amount, currency, usd, mxn: 0 }) as never;
  const buy = t('US - A', 'Card purchase 11/10 zebra cinema', -50, 'USD', -50) as { kind?: string }, sent = t('US - A', 'Payment sent rmtly', -80, 'USD', -80) as { kind?: string };
  matchTransfers([buy, sent, t('MX - B', 'Transferencia recibida', 1000, 'MXN', 50.5), t('MX - B', 'SPEI recibido', 1600, 'MXN', 80)] as never, { transferWords: ['transferencia', 'spei', 'rmtly'] } as never);
  assert.deepEqual([buy.kind, sent.kind], [undefined, 'transfer']);
});

const LOAN = 'House loan';
const paying = (day = '2027-01-05') => {
  const { store } = open(); store.settle();
  store.change({ do: 'card', debt: 'Gold card', account: 'MX - Card', closes: 3, due: 25 });
  const see = () => { const s = store.state(), d = (name: string) => s.debts.find((x) => x.name === name)!.owed; return { bank: s.balance.amount, gold: d('Gold card'), house: d(LOAN), worth: s.results.worth, spent: s.week.spent, low: s.results.low.cash, entries: s.entries.length }; };
  const next = (what: string) => store.state().upcoming.find((u) => u.what === what && u.kind === 'Debt payment' && !u.done && u.date >= day)!;
  const pay = (debt: string, amount: number, more = {}) => store.change({ do: 'pay', debt, account: 'US - Bank', amount, currency: 'MXN', date: day, ...more });
  return { store, see, next, pay, fx: store.state().fx };
};
const same = (a: Record<string, number>, b: Record<string, number>) => { for (const k of Object.keys(b)) near(a[k]!, b[k]!); };

test('pay: a card payment leaves the bank and lowers the card, once, and removing it takes it all back', () => {
  const { store, see, pay, fx } = paying(), was = see();
  pay('Gold card', 1000);
  same(see(), { ...was, bank: was.bank - 1000 / fx, gold: was.gold - 1000, low: see().low, entries: was.entries + 1 });
  const row = store.state().entries.at(-1)!.row;
  assert.throws(() => store.change({ do: 'edit', row, date: '2027-01-05', what: 'Gold card', type: 'Not counted', category: 'Card payment', amount: 5, currency: 'MXN' }), /Remove it/);
  store.change({ do: 'delete', row }); same(see(), was);
  assert.throws(() => pay('Gold card', 10, { account: 'MX - Card' }), /not a card/); assert.throws(() => pay('Gold card', 10, { date: '2027-01-06' }), /Pick today/);
});
test('pay: the planned payment is ticked, does not come again, and can be unticked', () => {
  const { store, see, next, pay, fx } = paying(), was = see(), plan = next('Gold card');
  pay('Gold card', 2900, { plan: plan.row, as: 'planned' });
  same(see(), { ...was, bank: was.bank - 2900 / fx, gold: was.gold - 2900, low: see().low, entries: was.entries + 1 });
  near(store.state().debts[0]!.owed, was.gold - 2900); assert.ok(store.state().upcoming.find((u) => u.row === plan.row)!.done);
  store.change({ do: 'paid', row: plan.row, paid: false }); same(see(), was); assert.equal(next('Gold card').row, plan.row);
});
test('pay: less than planned comes off the planned payment', () => {
  const { store, see, next, pay } = paying(), was = see(), plan = next(LOAN);
  pay(LOAN, 500, { plan: plan.row, as: 'less' }); near(next(LOAN).amount, plan.amount - 500); near(see().house, was.house - 500);
  store.undo(); same(see(), was); near(next(LOAN).amount, plan.amount);
});
test('pay: a loan goes down by the payment less its interest', () => {
  const { store, see, next, pay } = paying(), was = see(), plan = next(LOAN), month = Number(plan.date.slice(5, 7)) - 1, interest = store.state().debts.find((d) => d.name === LOAN)!.months[month]!.interest;
  const s = pay(LOAN, plan.amount, { plan: plan.row, as: 'planned' });
  near(see().house, was.house - (plan.amount - interest)); assert.equal(s.entries.at(-1)!.type, 'Loan payment');
  store.change({ do: 'delete', row: s.entries.at(-1)!.row }); same(see(), was);
});
test('pay: a balance that already has it does not go down twice, and explains the money that left', () => {
  const { store, see, pay, fx } = paying(); let was = see();
  store.change({ do: 'balance', amount: was.bank - 100, paid: [], notPaid: [] }); assert.equal(store.state().left.length, 1);
  store.change({ do: 'owed', debt: 'Gold card', amount: was.gold - 100 * fx });
  pay('Gold card', 100 * fx, { inBank: true, inOwed: true }); near(see().bank, was.bank - 100); near(see().gold, was.gold - 100 * fx); assert.equal(store.state().left.length, 0); near(see().spent, was.spent);
  was = see(); pay('Gold card', 300, { account: 'Cash' }); near(see().bank, was.bank); near(see().gold, was.gold - 300);
});
test('pay: an installment counts one part less, or leaves when it is paid whole', () => {
  const { store, see, pay } = paying(); const plan = () => store.cards([]).find((c) => c.debt === 'Gold card')!.plans[0];
  store.change({ do: 'addPlan', debt: 'Gold card', name: 'Lamp', amount: 1200, of: 6, left: 4, monthly: 200, next: '2027-02-02' });
  const was = see(), first = plan()!; assert.equal(first.billed, 2);
  const row = pay('Gold card', 200, { part: first.id }).entries.at(-1)!.row; near(see().gold, was.gold - 200); assert.deepEqual([plan()!.billed, plan()!.owed, plan()!.next], [3, 600, '2027-03-02']);
  store.change({ do: 'delete', row }); assert.deepEqual([plan()!.billed, plan()!.next], [2, '2027-02-02']);
  pay('Gold card', 800, { part: first.id, whole: true }); assert.equal(plan(), undefined); near(see().gold, was.gold - 800);
});
test('pay: when the statement brings the same payment, it counts once', () => {
  const { store, see, pay } = paying(); const was = see();
  pay('Gold card', 90, { currency: 'USD' });
  const r = store.addStatements('Date,Account,Description,Amount,Currency,USD,MXN,Type,Category\n2027-01-05,US - Bank,PAYMENT TO GOLD CARD,-90,USD,-90,-1620,transfer,Card payment\n');
  assert.equal(r.matched, 1); near(see().bank, was.bank - 90); near(store.state().entries.length, was.entries + 1);
});

const byAccount = (accounts: { name: string; currency: 'USD' | 'MXN'; amount: number }[], more = {}) => ({ do: 'balance' as const, amount: 0, paid: [], notPaid: [], accounts, ...more });
test('accounts: the bank balance is their sum, and each one follows its own entries', () => {
  const { store } = open(); store.settle();
  const fx = store.state().fx, it = () => store.state().balance, of = (name: string) => it().accounts.find((a) => a.name === name)!;
  store.change(byAccount([{ name: 'US - Bank', currency: 'USD', amount: 900 }, { name: 'MX - Debit', currency: 'MXN', amount: 1800 }]));
  near(it().amount, 900 + Math.round(180000 / fx) / 100); near(it().loose, 0);
  store.change(buy('Lamp', 'US - Bank', 40)); near(of('US - Bank').amount, 860); near(of('MX - Debit').amount, 1800);
  store.change(buy('Tacos', 'MX - Debit', 200, { currency: 'MXN' })); near(of('MX - Debit').amount, 1600); near(of('US - Bank').amount, 860); near(it().loose, 0);
  store.change(buy('Fan', 'Cash', 30)); near(it().accounts.reduce((n, a) => n + a.own, 0), it().amount);
  store.change(buy('Hat', 'US - Other', 25)); near(it().loose, -25); // An account that was not in the list.
  store.undo(); near(it().loose, 0); store.settle(); near(of('US - Bank').amount, 860);
  // One balance for all of them forgets the split, but not their names.
  store.change(down(it().amount)); assert.equal(it().accounts.length, 0); assert.ok(it().known.some((a) => a.name === 'US - Bank'));
});
test('accounts: a payment comes out of the account that paid it, once', () => {
  const { store, now } = payments(), of = () => store.state().balance.accounts.map((a) => a.amount);
  const two = (first: number) => byAccount([{ name: 'US - Bank', currency: 'USD', amount: first }, { name: 'US - Savings', currency: 'USD', amount: 50 }]);
  store.change(two(now)); 
  const pay = { do: 'pay' as const, debt: 'Gold card', account: 'US - Bank', amount: 20, currency: 'USD' as const, date: store.state().today, plan: null, as: null, part: null, whole: false, inBank: false, inOwed: false };
  store.change(pay as never); near(of()[0]!, now - 20); near(of()[1]!, 50); near(store.state().balance.loose, 0);
  store.change(two(now - 20)); near(of()[0]!, now - 20); near(store.state().balance.loose, 0); // The new balance has it already.
});
test('accounts: names are checked, one alone has all the money, and a removed one stays out', () => {
  const { store } = open(); store.settle();
  store.change(buy('Lamp', 'US - Old', 1)); assert.ok(store.state().balance.known.some((a) => a.name === 'US - Old'));
  assert.throws(() => store.change(byAccount([{ name: ' ', currency: 'USD', amount: 1 }])), /name of each account/);
  assert.throws(() => store.change(byAccount([{ name: 'A', currency: 'USD', amount: 1 }, { name: 'A', currency: 'USD', amount: 2 }])), /twice/);
  store.change(byAccount([{ name: 'US - Bank', currency: 'USD', amount: 700 }], { gone: ['US - Old'] }));
  store.change(buy('Vase', 'US - Old', 5)); near(store.state().balance.accounts[0]!.amount, 695); near(store.state().balance.loose, 0);
  assert.ok(!store.state().balance.known.some((a) => a.name === 'US - Old'));
});
test('history: what each entry did to the bank, and the balances of the days it was checked', () => {
  const { store } = payments(), way = (what: string) => store.state().entries.filter((e) => e.what === what).at(-1)!.bank, day = store.state().today;
  assert.deepEqual(store.state().balance.checks.length, 1);
  store.change(buy('Debit lamp', 'US - Bank', 40)); store.change(buy('Card lamp', 'MX - Card', 40)); store.change(buy('Cash lamp', 'Cash', 40));
  store.change({ ...buy('Pay slip', 'US - Bank', 500), type: 'Income', category: 'Salary' } as never);
  assert.deepEqual([way('Debit lamp'), way('Card lamp'), way('Cash lamp'), way('Pay slip')], [-1, 0, 0, 1]);
  store.change({ do: 'pay', debt: 'Gold card', account: 'US - Bank', amount: 20, currency: 'USD', date: day, plan: null, as: null, part: null, whole: false, inBank: false, inOwed: false } as never);
  assert.equal(way('Gold card'), -1);
  const s = store.change(down(store.state().balance.amount - 60)); assert.equal(s.entries.at(-1)!.bank, -1); // Paid or transferred.
  store.settle(); const checks = store.state().balance.checks; assert.equal(checks.at(-1)!.date, day); near(checks.at(-1)!.usd, store.state().balance.usd);
});
test('history: a bank account in the statements says what it had when each month began', () => {
  const rows = [['2026-11-20', -30], ['2026-12-02', 100], ['2026-12-10', -25]].map(([date, amount]) => ({ date, amount, description: 'x', file: 'a' }));
  const one = { account: { name: 'US - Bank', type: 'bank', currency: 'USD' }, rows, from: '2026-11-15', through: '2026-12-31', closing: 245, days: 40 } as never;
  assert.deepEqual(bankMonths(one)!.starts, { '2026-11': 200, '2026-12': 170, '2027-01': 245 });
  assert.equal(bankMonths({ ...(one as object), closing: undefined } as never), undefined);
});
