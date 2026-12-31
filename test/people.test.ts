// Three made-up people do what a new person does: upload statements, check the plan, use it, change it.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Draft } from '../app/draft.ts';
import { app } from '../app/server.ts';
import { people, type Person } from '../sample/people.ts';
import { guess } from '../src/place.ts';

const today = '2026-12-27', near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
type Any = any; // eslint-disable-line

async function start(t: TestContext, load: Any = async () => { throw new Error('nothing should be downloaded'); }) {
  const root = mkdtempSync(join(tmpdir(), 'all-in-')), server = app(root, () => today, load);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const ask = async (path: string, data: unknown = null, name?: string): Promise<Any> => {
    const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, { method: 'POST', headers: { 'x-all-in-finance': '1', ...(name ? { 'x-file': encodeURIComponent(name) } : {}) }, body: data instanceof Uint8Array ? new Uint8Array(data) : JSON.stringify(data) });
    const answer = await r.json() as Any;
    if (!r.ok) throw new Error(answer.problem);
    return answer;
  };
  return { root, ask };
}
async function uploadAll(ask: Any, p: Person) {
  let asked = 0;
  await ask('who', p);
  for (const f of p.files) {
    let r = await ask('upload', f.data, f.name);
    if (r.state === 'ask') { asked++; r = await ask('whose', { id: r.id, answer: f.answer }); }
    assert.equal(r.state, 'filed', f.name);
    assert.equal(r.folder.slice(0, 7), f.name.match(/\d{4}-\d\d/)![0].replace('-', '/'));
    assert.notEqual(r.balance, 'off', f.name);
  }
  return asked;
}
const filled = (d: Draft, cash: number) => ({ ...d, cash: d.cash ?? cash, debts: d.debts.map((x) => ({ ...x, owed: x.owed ?? 9000, rate: x.rate ?? 7, day: x.day ?? 5 })) });

test('someone in the United States', async (t) => {
  const { root, ask } = await start(t), p = people(today).us;
  assert.equal(await uploadAll(ask, p), 3); // One question for each account, not for each file.
  assert.deepEqual(readdirSync(join(root, 'statements/2026')), ['10 - October', '11 - November', '12 - December']);
  assert.equal((await ask('upload', p.files[0]!.data, 'again.csv')).state, 'again');
  await assert.rejects(ask('upload', Buffer.from('hello'), 'notes.pdf'), /not a PDF/);
  await assert.rejects(ask('upload', Buffer.from('%PDF-1.4 broken'), 'broken.pdf'), /could not be read/);
  await assert.rejects(ask('upload', Buffer.from('hello'), 'photo.jpg'), /use a PDF, CSV/);

  const { draft, problems } = await ask('draft') as { draft: Draft; problems: string[] };
  assert.deepEqual(problems, []);
  assert.deepEqual([draft.pay.amount, draft.pay.every, draft.pay.next, draft.cash, draft.year], [2140, '2weeks', '2027-01-08', null, 2027]);
  assert.deepEqual(draft.bills.map((b) => [b.category, b.day]).sort(), [['Bills and utilities', 16], ['Bills and utilities', 9], ['Insurance', 22], ['Rent', 1]]);
  assert.deepEqual(draft.debts.map((d) => [d.kind, d.full, d.rate]), [['card', true, 21.5], ['card', false, 24.99], ['loan', false, null]]);
  assert.ok(draft.living! > 700 && draft.living! < 1500, String(draft.living));
  await assert.rejects(ask('create', draft), /money in your bank is missing/);
  // What the statements do not say stays empty. The app does not guess it.
  const typed = filled(draft, 2600), loan = (more: object) => ({ ...typed, debts: typed.debts.map((d) => (d.kind === 'loan' ? { ...d, ...more } : d)) });
  assert.equal(draft.debts.find((d) => d.kind === 'loan')!.day, 5); // Its payments are in the statements.
  assert.match(draft.notes.living!, /counts only .*If you also spend from another account/);
  await assert.rejects(ask('create', loan({ rate: null })), /interest of .* is missing/);
  await assert.rejects(ask('create', loan({ day: null })), /payment day of .* is missing|is missing/);

  const { state: s, added } = await ask('create', filled(draft, 2600));
  assert.equal(s.entries.length, added);
  assert.deepEqual([s.both, s.fx, s.year, s.newCards.length], [false, 1, 2027, 0]);
  assert.ok(s.results.cardFree && s.results.low.cash > 0);
  // Made on a Sunday, so the first week has the money for one day.
  assert.deepEqual([s.week.days, s.week.counts], [1, today]);
  near(s.week.base, s.living * 12 / 365);
  assert.equal(s.cards.find((c: Any) => /2222/.test(c.debt)).last.due, '2027-01-14');
  assert.ok(existsSync(join(root, 'All-in finance.xlsx')) && s.hasReport);
  assert.equal((await ask('statements')).added, 0);

  const { setup } = await ask('plan');
  near(setup.living, s.living);
  const next = await ask('replan', { setup: { ...setup, bills: setup.bills.filter((b: Any) => b.category !== 'Insurance'), incomes: [{ name: 'Room rent', amount: 300, currency: 'USD', day: 1, category: 'Other income' }] } });
  assert.equal(next.entries.length, added);
  assert.equal(next.upcoming.some((u: Any) => u.what === 'Room rent'), true);
  assert.ok(next.results.saved > s.results.saved + 3000);
  // An account in the other currency has to wait until the plan has both.
  const pesos = people(today).mx.files[0]!, q = await ask('upload', pesos.data, pesos.name);
  await assert.rejects(ask('whose', { id: q.id, answer: pesos.answer }), /in pesos.*both countries first/);
  assert.equal(readdirSync(join(root, 'statements'), { recursive: true }).some((f) => String(f).endsWith(pesos.name)), false);
});

test('someone in Mexico', async (t) => {
  const { ask } = await start(t), p = people(today).mx;
  assert.equal(await uploadAll(ask, p), 2);
  const { draft } = await ask('draft') as { draft: Draft };
  assert.deepEqual([draft.main, draft.rate, draft.pay.amount, draft.pay.every, draft.pay.days], ['MXN', 1, 14500, 'twice', [15, 31]]);
  assert.deepEqual(draft.debts.map((d) => [d.currency, d.rate, d.closes]), [['MXN', 58.4, 18]]);
  const { state: s } = await ask('create', filled(draft, 12000));
  assert.deepEqual([s.both, s.main, s.balance.amount], [false, 'MXN', 12000]);
  assert.ok(s.results.low.cash > 0);
});

test('someone with money in both countries', async (t) => {
  const { ask } = await start(t, async () => ({ rates: { '2026-09-15': 18.4, '2026-10-15': 18.2, '2026-11-16': 18.1, '2026-12-24': 18 } })), p = people(today).both;
  await uploadAll(ask, { ...p, countries: 'US' }); // The app sees the pesos and follows.
  const { draft } = await ask('draft') as { draft: Draft };
  assert.equal(draft.countries, 'both');
  assert.ok(draft.debts.some((d) => d.name === 'Home loan' && d.currency === 'MXN'));
  const { state: s } = await ask('create', { ...filled(draft, 5000), main: 'MXN', cash: 90000, living: 25000, keep: 5000 });
  assert.deepEqual([s.both, s.main], [true, 'MXN']);
  near(s.results.start, 90000 / s.fx);
  assert.equal(s.entries.filter((e: Any) => /REMITLY/.test(e.what)).every((e: Any) => e.type === 'Not counted'), true);
  const typed = await ask('rate', { value: 17.6, fee: 2 });
  assert.deepEqual([typed.fx, typed.rate.fee], [17.6, 2]);
  assert.equal((await ask('rate', { value: null })).rate.fee, 2);
});

test('no statements at all', async (t) => {
  const { ask } = await start(t);
  await ask('who', { name: 'Kim', owner: '', countries: 'US', main: 'USD' });
  const { draft } = await ask('draft') as { draft: Draft };
  assert.deepEqual([draft.living, draft.pay.amount, draft.debts], [null, null, []]);
  const { state } = await ask('create', { ...draft, cash: 1000, living: 900, pay: { ...draft.pay, amount: 1500, next: '2027-01-01' } });
  assert.deepEqual([state.entries.length, state.debts.length], [0, 0]);
});

test('whose file it is: a first guess', () => {
  assert.deepEqual(guess('Date,Description,Amount\n01/02/2026,CREDIT CARD PAYMENT 5200.00,-5', 'Wells Fargo 4321.csv'), { bank: 'Wells Fargo', type: 'checking', country: 'US', currency: 'USD', last4: '4321' });
  assert.deepEqual(guess('BANORTE Estado de cuenta tarjeta de crédito\nNúmero de tarjeta 1234 5678 9012 3456\nPago mínimo', 'estado.pdf'), { bank: 'Banorte', type: 'credit', country: 'MX', currency: 'MXN', last4: '3456' });
});
