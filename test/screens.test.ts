// Balances from screenshots of made-up banks.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findAccounts, learnedScreens, learnScreens, type Place } from '../app/screens.ts';
import { readPicture, rowsOf } from '../src/ocr.ts';

const places: Place[] = [{ to: 'bank', name: '', kind: 'bank' }, { to: 'debt:Rewards', name: 'Rewards', kind: 'card', account: 'US - Sample credit card 1111' }, { to: 'debt:Banco Oro', name: 'Banco Oro', kind: 'card' }, { to: 'debt:Azul', name: 'Azul', kind: 'card' }, { to: 'asset:401(k)', name: '401(k)', kind: 'asset' }];
/** Each line of text is a row, 60 high, with 40 between them. */
const screen = (text: string) => text.trim().split('\n').map((t, i) => ({ text: t.trim(), words: [], top: i * 100, bottom: i * 100 + 60 }));
const find = (text: string, learned = {}) => findAccounts(screen(text), places, learned).map((f) => [f.name, f.amount, f.to]);

test('screenshots: the text of a picture is read here, and each account gets its balance', async () => {
  const picture = (name: string) => readPicture(readFileSync(fileURLToPath(new URL(`../sample/screenshots/${name}`, import.meta.url))));
  assert.deepEqual(findAccounts(await picture('accounts.png'), places).map((f) => [f.key, f.amount, f.why, f.to]), [['4321', 1284.37, 'Available balance', 'bank'], ['8765', 305.1, 'Available balance', 'bank'], ['1111', 163.42, 'Current balance', 'debt:Rewards']]);
  // A Mexican card shows the open period as its balance. What is owed is the limit minus what is left of it.
  const [oro] = findAccounts(await picture('tarjeta.png'), places);
  assert.deepEqual([oro!.key, oro!.amount, oro!.why, oro!.to, oro!.mexico], ['4444', 27884.4, 'Credit limit minus available credit', 'debt:Banco Oro', true]);
  await assert.rejects(readPicture(new Uint8Array([1, 2, 3])));
});

test('screenshots: bills, payments and movements are not balances', () => {
  assert.deepEqual(find(`Rewards Visa ••1111
    Current balance $2,163.95
    Last statement balance $129.30
    Minimum payment due Jan 28 $40.00
    Recent activity
    COFFEE SHOP $4.50`), [['Rewards Visa ••1111', 2163.95, 'debt:Rewards']]);
  assert.deepEqual(find(`Total balance
    $4,812.66
    +$31.20 (0.65%) today
    401(k) SAMPLE PLAN $4,812.66`), [['401(k) SAMPLE PLAN', 4812.66, 'asset:401(k)']]);
  assert.deepEqual(find('Hello\nNothing to see here'), []);
  // The words of the next amount do not name this one.
  assert.deepEqual(find('Everyday checking 4321\nPresent balance\n$90.10\nAvailable balance\n$80.10').map((x) => x[1]), [80.1]);
  assert.deepEqual(find('Checking (...4321)\nAvailable balance -$12.50').map((x) => x[1]), [-12.5]);
});

test('screenshots: when it is not sure it asks, and it remembers the answer', () => {
  const text = 'Tarjeta de credito\nTerminacion 9999\nSaldo actual $500.00';
  assert.equal(find(text)[0]![2], null);
  assert.equal(find('Sample Rewards Visa ••2222\nCurrent balance $5.00')[0]![2], null); // Another number, so it is not the one that ends in 1111.
  const root = mkdtempSync(join(tmpdir(), 'screens-'));
  learnScreens(root, [{ key: '9999', to: 'debt:Azul' }]);
  assert.equal(find(text, learnedScreens(root))[0]![2], 'debt:Azul');
  assert.equal(find(text, { 9999: 'debt:Not there anymore' })[0]![2], null);
});

test('screenshots: columns of one row are joined', () => {
  const w = (text: string, left: number, top: number) => ({ text, left, right: left + 50, top, bottom: top + 30 });
  assert.deepEqual(rowsOf([w('$5.00', 400, 102), w('Balance', 10, 100), w('Next', 10, 160)]).map((r) => r.text), ['Balance $5.00', 'Next']);
});
