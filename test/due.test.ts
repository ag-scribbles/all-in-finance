import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statementsDue } from '../app/due.ts';

test('due: the next statement of each account', () => {
  const list = statementsDue([{ account: 'B', through: '2026-12-08' }, { account: 'A', through: '2026-11-21' }, { account: 'C', through: '2026-09-30' }], '2026-12-23');
  assert.deepEqual(list, [
    { account: 'C', closes: '2026-10-30', from: '2026-11-01', missing: 2 },
    { account: 'A', closes: '2026-12-21', from: '2026-12-23', missing: 1 },
    { account: 'B', closes: '2027-01-08', from: '2027-01-10', missing: 0 },
  ]);
  assert.equal(statementsDue([{ account: 'A', through: '2026-11-21' }], '2026-12-22')[0]!.missing, 0);
  assert.equal(statementsDue([{ account: 'A', through: '2027-01-31' }], '2027-02-01')[0]!.closes, '2027-02-28');
});
