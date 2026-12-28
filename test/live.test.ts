import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sortStores, choose, chosen } from '../app/sorting.ts';
import { subscriptions, type SubNote } from '../app/subs.ts';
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
