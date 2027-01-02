import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { engine } from '../app/engine.ts';
import { pdf, type Row } from '../sample/pdf.ts';
import { people } from '../sample/people.ts';

const TODAY = '2026-12-10', none = async () => ({ rates: {} });
const fresh = () => { const root = mkdtempSync(join(tmpdir(), 'backup-')); return { root, app: engine(root, () => TODAY, none) }; };
const json = (x: unknown) => Buffer.from(JSON.stringify(x ?? null));
const ok = async (app: ReturnType<typeof engine>, path: string, data: unknown = null, name = '') => { const r = await app.handle(path, data instanceof Uint8Array ? Buffer.from(data) : json(data), encodeURIComponent(name)); assert.equal(r.status, 200, JSON.stringify(r.result)); return r.result as any; };

async function withPlan() {
  const made = fresh(), person = people(TODAY).us;
  await ok(made.app, 'who', person);
  for (const f of person.files) { const r = await ok(made.app, 'upload', f.data, f.name); if (r.state === 'ask') await ok(made.app, 'whose', { id: r.id, answer: f.answer }); }
  const { draft } = await ok(made.app, 'draft');
  await ok(made.app, 'create', { ...draft, cash: draft.cash ?? 2600, retire: { age: 34, at: 65, monthly: 2500 }, debts: draft.debts.map((d: any) => ({ ...d, owed: d.owed ?? 11200, rate: d.rate ?? 9 })) });
  return made;
}

test('a backup brings everything back in another place', async () => {
  const one = await withPlan(), two = fresh();
  const bytes = await ok(one.app, 'backup'), before = await ok(one.app, 'state');
  assert.equal(before.lastBackup, TODAY);
  const after = await ok(two.app, 'restore', bytes);
  assert.deepEqual({ ...after, lastBackup: 0, canUndo: 0 }, { ...before, lastBackup: 0, canUndo: 0 });
  assert.ok(two.app.report());
  assert.deepEqual([...(await ok(two.app, 'workbook'))].length, readFileSync(join(two.root, 'All-in finance.xlsx')).length);
  // Restoring over a plan keeps the one from before aside.
  await ok(two.app, 'restore', bytes);
  assert.ok(existsSync(join(two.root, 'data', 'before restore.zip')));
  // The same folder zipped by hand works too.
  const deeper = zipSync(Object.fromEntries(Object.entries(unzipSync(bytes)).map(([n, d]) => [`My finances/${n}`, d])));
  assert.equal((await ok(fresh().app, 'restore', deeper)).needsSetup, undefined);
});

test('a wrong or damaged backup changes nothing', async () => {
  const { root, app } = fresh();
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'settings.json'), '{"mine":true}');
  for (const bad of [strToU8('hello'), zipSync({ 'photo.txt': strToU8('x') }), zipSync({ 'settings.json': strToU8('{') }), zipSync({ 'settings.json': strToU8('{}'), 'All-in finance.xlsx': strToU8('no') })]) {
    assert.equal((await app.handle('restore', Buffer.from(bad))).status, 409);
    assert.equal(readFileSync(join(root, 'settings.json'), 'utf8'), '{"mine":true}');
  }
  await ok(app, 'restore', zipSync({ 'settings.json': strToU8('{}'), '../outside.json': strToU8('{}'), 'statements/../../outside.json': strToU8('{}'), 'app/server.ts': strToU8('x') }));
  assert.ok(!existsSync(join(root, '..', 'outside.json')) && !existsSync(join(root, 'app')));
});

test('nothing to save, and questions that do not exist', async () => {
  const { app } = fresh();
  assert.equal((await app.handle('backup', json(null))).status, 409);
  assert.equal((await app.handle('workbook', json(null))).status, 409);
  assert.equal((await app.handle('else', json(null))).status, 409);
});

const car = (owed: string, rate: string) => pdf([[[40, 'Toyota Financial Services']], [[40, 'Statement Date'], [200, 'Account Number']], [[40, '12/05/2026'], [200, '70 0000 4321']], [[40, 'Regular Payment Amount'], [300, 'Outstanding Balance']], [[40, '$310.00'], [300, owed]], [[40, `Annual Percentage Rate ${rate}%`]]] as Row[]);
const plan = pdf(([['RETIREMENT SAVINGS PLAN 401(K)'], ['Statement Period: 09/01/2026 to 11/30/2026'], ['Ending Balance $3,000.00'], ['EXAMPLE INDEX FUND (VTI) 10.000 $300.00 $3,000.00']]).map(([t]) => [[40, t]]) as Row[]);
test('a loan and a retirement plan start the plan, and their next statements update it', async () => {
  const made = fresh(), person = people(TODAY).us;
  await ok(made.app, 'who', person);
  for (const f of person.files) { const r = await ok(made.app, 'upload', f.data, f.name); if (r.state === 'ask') await ok(made.app, 'whose', { id: r.id, answer: f.answer }); }
  await ok(made.app, 'upload', car('$9,000.00', '5.5'), 'car.pdf'); await ok(made.app, 'upload', plan, 'plan.pdf');
  const { draft, problems } = await ok(made.app, 'draft'), loan = draft.debts.find((d: any) => d.name.startsWith('Toyota')); // eslint-disable-line
  assert.deepEqual(problems, []); assert.deepEqual([loan.owed, loan.rate, loan.payment, draft.assets[0].amount, draft.assets[0].kind], [9000, 5.5, 310, 3000, 'Retirement']);
  await ok(made.app, 'create', { ...draft, cash: 2600, retire: { age: 34, at: 65, monthly: 2500 }, debts: draft.debts.map((d: any) => ({ ...d, owed: d.owed ?? 11200, rate: d.rate ?? 9, day: d.day ?? 5 })) }); // eslint-disable-line
  assert.equal(draft.debts.filter((d: any) => d.kind === 'loan').length, 1); // eslint-disable-line
  const r = await ok(made.app, 'upload', car('$8,700.00', '5.25'), 'car 2.pdf'), p = r.papers[0]; assert.equal(p.to, `debt:${loan.name}`); assert.equal(p.loan.rate, 5.25);
  const s = await ok(made.app, 'accounts', { list: [{ do: 'owed', debt: loan.name, amount: p.amount }, { do: 'rate', debt: loan.name, rate: p.loan.rate }] }), d = s.debts.find((x: any) => x.name === loan.name); // eslint-disable-line
  assert.deepEqual([d.owed, d.rate], [8700, 0.0525]);
  assert.equal((await ok(made.app, 'upload', plan, 'plan copy.pdf')).papers[0].to, `asset:${draft.assets[0].name}`);
});
