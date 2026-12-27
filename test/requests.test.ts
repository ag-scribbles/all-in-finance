import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { changeRequests, loadRequests, promptFor, REQUESTS } from '../app/requests.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'all-in-'));

test('requests: they are saved, solved, opened again and removed', () => {
  const root = folder(), day = '2027-01-05';
  assert.deepEqual(loadRequests(root), []);
  changeRequests(root, { do: 'add', text: '  Show my dog costs\nby month ', page: 'History' }, day);
  changeRequests(root, { do: 'add', text: 'Bigger letters', page: 'somewhere else' }, day);
  assert.deepEqual(loadRequests(root), [{ id: 1, date: day, page: 'History', text: 'Show my dog costs\nby month' }, { id: 2, date: day, page: 'Today', text: 'Bigger letters' }]);
  assert.equal(changeRequests(root, { do: 'done', id: 1 }, '2027-01-09')[0]!.done, '2027-01-09');
  assert.equal(changeRequests(root, { do: 'reopen', id: 1 }, day)[0]!.done, undefined);
  assert.deepEqual(changeRequests(root, { do: 'remove', id: 1 }, day).map((r) => r.id), [2]);
  assert.throws(() => changeRequests(root, { do: 'done', id: 1 }, day), /not in the list/);
  assert.throws(() => changeRequests(root, { do: 'add', text: '  ' }, day), /Write what you need/);
  assert.throws(() => changeRequests(root, { do: 'add', text: 'x'.repeat(2001) }, day), /too long/);
});

test('requests: a broken file is not written over', () => {
  const root = folder(), file = join(root, REQUESTS);
  writeFileSync(file, '[{');
  assert.throws(() => changeRequests(root, { do: 'add', text: 'Hello' }, '2027-01-05'), /cannot be read/);
  assert.equal(readFileSync(file, 'utf8'), '[{');
});

test('requests: the prompt has only the open ones, in their own words', () => {
  const list = [{ id: 1, date: '2027-01-05', page: 'Plan', text: 'Two\nlines' }, { id: 2, date: '2027-01-05', page: 'Plan', text: 'Solved', done: '2027-01-06' }], prompt = promptFor(list, 'MX');
  assert.match(prompt, /CLAUDE\.md/);
  assert.match(prompt, /accounts in Mexico\./);
  assert.match(prompt, / {3}> Two\n {3}> lines/);
  assert.doesNotMatch(prompt, /Solved/);
  assert.equal(promptFor([list[1]!], 'MX'), '');
});
