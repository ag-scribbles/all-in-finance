import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('history: three parts that add up, where a card purchase and its payment count once', () => {
  const page = readFileSync(new URL('../app/page.html', import.meta.url), 'utf8'), at = page.indexOf('function segmentsOf('), split = new Function(`${page.slice(at, page.indexOf('\n}\n', at) + 2)}; return segmentsOf;`)() as (list: unknown[], moved?: Record<string, string>, asDebt?: boolean) => { total: number; bought: number; old: number; parts: { key: string; usd: number; pct: number; rows: { name: string; usd: number }[] }[] };
  const e = (type: string, category: string, usd: number, bank = 0, account = 'Card') => ({ type, category, usd, bank, account });
  const list = [e('Spending', 'Rent', 1000, -1, 'Bank'), e('Spending', 'Eating out', 300), e('Money back', 'Eating out', 50), e('Loan payment', 'Car payment', 400, -1, 'Bank'), e('Not counted', 'Card payment', 600, -1, 'Bank'), e('Not counted', 'Card payment', 600), e('Income', 'Salary', 5000, 1, 'Bank')];
  const x = split(list, {}, false), part = (k: string, from = x) => from.parts.find((p) => p.key === k)!;
  assert.deepEqual(x.parts.map((p) => [p.key, p.usd]), [['fixed', 1000], ['wants', 250], ['debt', 750]]);
  assert.equal(x.old, 350); // 600 paid to the card, and 250 of it was for purchases of the same month.
  assert.deepEqual([x.total, x.parts.reduce((n, p) => n + p.pct, 0)], [2000, 100]);
  assert.deepEqual(part('debt').rows.map((r) => [r.name, r.usd]), [['Car payment', 400], ['Credit cards', 350]]);
  assert.equal(part('fixed', split(list, { 'Eating out': 'fixed' }, false)).usd, 1250);
  assert.equal(split([e('Spending', 'Shopping', 100), e('Not counted', 'Card payment', 80, -1, 'Bank')], {}, false).old, 0);
  assert.deepEqual(split([]).parts.map((p) => p.pct), [0, 0, 0]);
  // All that was paid to the cards is debt, and what was bought with them is not added again.
  const y = split(list);
  assert.deepEqual(y.parts.map((p) => [p.key, p.usd]), [['fixed', 1000], ['wants', 0], ['debt', 1000]]);
  assert.deepEqual(part('debt', y).rows.map((r) => [r.name, r.usd]), [['Credit cards', 600], ['Car payment', 400]]);
  assert.equal(y.bought, 250);
  const thirds = split([e('Spending', 'Rent', 1), e('Spending', 'Gifts', 1), e('Loan payment', 'Mortgage', 1)], {}, false);
  assert.equal(thirds.parts.reduce((n, p) => n + p.pct, 0), 100);
});
