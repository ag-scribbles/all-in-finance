import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { engine } from '../app/engine.ts';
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
