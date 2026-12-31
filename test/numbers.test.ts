import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const page = readFileSync(new URL('../app/page.html', import.meta.url), 'utf8');
const readNumber = new Function(`${page.match(/const readNumber = [\s\S]*?\n};/)![0]} return readNumber;`)() as (text: string, exact?: boolean) => number;

test('amounts are read however people write them', () => {
  for (const [text, amount] of [['1,250.50', 1250.5], ['1.250,50', 1250.5], ['2.000', 2000], ['12.500', 12500], ['$1.250.000', 1250000], ['12,50', 12.5], ['2,000', 2000], ['12.5', 12.5], ['0.125', 0.125], ['-40', -40]] as const) assert.equal(readNumber(text), amount, text);
  for (const [text, amount] of [['6.125', 6.125], ['17.250', 17.25], ['6,5', 6.5], ['1,000', 1000]] as const) assert.equal(readNumber(text, true), amount, text);
  assert.ok(Number.isNaN(readNumber('')) && Number.isNaN(readNumber('abc')));
});
