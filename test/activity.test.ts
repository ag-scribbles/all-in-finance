// Transactions from screenshots of made-up banks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { accountsFrom, dateIn, gather, knownFrom, learnedOwners, ownerOf, readActivity, sameNumber } from '../app/activity.ts';
import type { Rules } from '../src/classify.ts';
import { readPicture } from '../src/ocr.ts';

const TODAY = '2026-11-20', here = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const picture = async (name: string) => readActivity(await readPicture(readFileSync(here(`sample/screenshots/${name}`))), TODAY).shot;
const accounts = ['Cash', 'US - Sample Rewards credit card 1111', 'US - Everyday checking 4321', 'MX - Banco Oro card', 'MX - Banco Azul checking 9999'];
const rules = JSON.parse(readFileSync(here('rules.json'), 'utf8')) as Rules;
const base = { today: TODAY, accounts, entries: knownFrom([]), learned: {}, rules: { ...rules, expenses: [{ category: 'Eating out', match: ['coffee'] }, { category: 'Groceries', match: ['grocery'] }, { category: 'Gas and car', match: ['gas station'] }, ...rules.expenses] }, fx: 18 };
const entry = (row: number, date: string, what: string, amount: number, account: string, currency = 'USD') => ({ row, date, what, type: 'Spending', category: 'Gifts', account, amount, currency, usd: currency === 'MXN' ? amount / 18 : amount });

/** Rows with words, 30 high. Each row is "left text | right text", and the number is the space above it. */
const screen = (...rows: [number, string][]) => {
  let y = 0;
  return rows.map(([gap, text]) => {
    y += gap; const top = y; y += 30;
    const [left = '', right = ''] = text.split('|').map((t) => t.trim()), words = [...left.split(' ').filter(Boolean).map((t, i) => ({ text: t, left: 100 + i * 120, right: 200 + i * 120, top, bottom: y })), ...(right ? [{ text: right, left: 900, right: 1000, top, bottom: y }] : [])];
    return { text: words.map((w) => w.text).join(' '), words, top, bottom: y };
  });
};

test('activity: a card list is read like a statement, with days as headings', async () => {
  const shot = await picture('purchases.png');
  assert.deepEqual(shot.items.map((i) => [i.date, i.what.replace('- ', '-'), `${i.sign}${i.amount}`]), [
    ['2026-11-19', 'CORNER COFFEE HOUSE', '5.5'], ['2026-11-16', 'GREEN CART GROCERY MARKET', '88'], ['2026-11-14', 'ROADSIDE GAS STATION', '40'],
    ['2026-11-14', 'PAYMENT THANK YOU-MOBILE', '-200'], ['2026-11-09', 'SHOE HOUSE', '1120'], ['2026-11-09', 'SHOE HOUSE', '-60']]);
  assert.deepEqual(shot.numbers, ['1111']);
  const [g, ...rest] = gather([shot], [null], base);
  assert.equal(rest.length, 0);
  assert.deepEqual([g!.account, g!.sure], [accounts[1], true]);
  assert.deepEqual(g!.lines.map((l) => [l.type, l.category, l.state]), [['Spending', 'Eating out', 'new'], ['Spending', 'Groceries', 'new'], ['Spending', 'Gas and car', 'new'], ['Not counted', 'Card payment', 'new'], ['Spending', g!.lines[4]!.category, 'new'], ['Money back', g!.lines[5]!.category, 'new']]);
});

test('activity: a Mexican list, with the day under each line, belongs to the card it names', async () => {
  const shot = await picture('movimientos.png');
  assert.deepEqual(shot.items.map((i) => [i.date, i.what, `${i.sign}${i.amount}`]), [['2026-11-17', 'SUPERMERCADO EL EJEMPLO', '900'], ['2026-11-15', 'PAGO RECIBIDO GRACIAS', '+3000'], ['2026-11-08', 'TAQUERIA LA MUESTRA', '150']]);
  const [g] = gather([shot], [null], base);
  assert.equal(g!.account, 'MX - Banco Oro card');
  assert.deepEqual(g!.lines.map((l) => [l.type, l.currency]), [['Spending', 'MXN'], ['Not counted', 'MXN'], ['Spending', 'MXN']]);
});

test('activity: what is in the app already is not added again', async () => {
  const shot = await picture('purchases.png'), entries = knownFrom([entry(5, '2026-11-17', 'Groceries', 88, ''), entry(6, '2026-11-14', 'ROADSIDE GAS', 40, accounts[1]!), entry(7, '2026-11-09', 'Shoes', 1120, accounts[2]!)]);
  const lines = gather([shot, shot], [null, null], { ...base, entries })[0]!.lines; // The same picture twice is one list.
  assert.deepEqual(lines.map((l) => [l.state, l.fills]), [['new', undefined], ['known', 5], ['known', undefined], ['new', undefined], ['maybe', undefined], ['new', undefined]]);
  assert.match(lines[4]!.like!, /Shoes/);
});

test('activity: the account comes from its number, its lines, or the person', () => {
  const places = accountsFrom(accounts), shot = (items: [string, string, number][], numbers: string[] = []) => ({ items: items.map(([date, what, amount]) => ({ date, what, amount, sign: '' as const })), title: '', numbers, card: false, mexico: false });
  assert.deepEqual([sameNumber('81111', accounts[1]!), sameNumber('111', accounts[1]!), sameNumber('11', accounts[1]!), sameNumber('2222', accounts[1]!)], [true, true, false, false]);
  const two = shot([['2026-11-10', 'A SHOP', 12.34], ['2026-11-12', 'B SHOP', 20]]);
  assert.equal(ownerOf(two, places, [], {}).account, null);
  const own = ownerOf(two, places, knownFrom([entry(5, '2026-11-10', 'X', 12.34, accounts[2]!), entry(6, '2026-11-13', 'Y', 20, accounts[2]!), entry(7, '2026-11-12', 'Z', 20, accounts[1]!)]), {});
  assert.deepEqual([own.account, own.sure], [accounts[2], true]);
  // Only the usual stores: it asks.
  const usual = ownerOf(shot([['2026-11-10', 'ZEBRA TOYS', 1], ['2026-11-11', 'PLANT CORNER', 2]]), places, knownFrom([entry(5, '2026-10-01', 'ZEBRA TOYS', 9, accounts[1]!), entry(6, '2026-10-02', 'PLANT CORNER', 8, accounts[1]!)]), {});
  assert.deepEqual([usual.account, usual.sure], [accounts[1], false]);
  // The answer is remembered by the number of the picture.
  const odd = shot([['2026-11-10', 'A SHOP', 1], ['2026-11-11', 'B SHOP', 2]], ['7070']), said = [accounts[2]!];
  assert.equal(gather([odd], [null], base)[0]!.account, null);
  assert.equal(gather([odd], said, base)[0]!.account, accounts[2]);
  const [saved] = learnedOwners([odd], said);
  assert.equal(ownerOf(odd, places, [], { [saved!.key]: saved!.to }).account, accounts[2]);
  assert.deepEqual([gather([odd], [''], base)[0]!.account, gather([odd], [''], base)[0]!.sure], [null, true]);
  assert.equal(ownerOf({ ...odd, title: 'Sample Rewards (...7070)' }, places, [], {}).account, null); // Another number, so it is not the one that ends in 1111.
  // A picture that goes on where another one ends is of the same account.
  const next = shot([['2026-11-11', 'B SHOP', 2], ['2026-11-09', 'C SHOP', 3]]);
  assert.deepEqual(gather([shot([['2026-11-12', 'D SHOP', 4], ['2026-11-11', 'B SHOP', 2]], ['1111']), next], [null, null], base).map((g) => [g.account, g.lines.length]), [[accounts[1], 3]]);
});

test('activity: money in and out of a bank account, and what is not a transaction', () => {
  const { shot, rest } = readActivity(screen([0, '10:15'], [40, 'Everyday checking (...4321)'], [30, 'Available balance | $500.00'], [40, 'Transactions'], [40, 'Nov 18, 2026'], [30, 'SAMPLE PAYROLL | $900.00'], [40, 'PHONE COMPANY | -$45.00'], [4, 'Monthly plan'], [40, 'Yesterday'], [30, 'CORNER SHOP | -$6.00'], [40, 'Total | $51.00']), TODAY);
  assert.deepEqual(shot.items.map((i) => [i.date, i.what, i.sign]), [['2026-11-18', 'SAMPLE PAYROLL', ''], ['2026-11-18', 'PHONE COMPANY', '-'], ['2026-11-19', 'CORNER SHOP', '-']]);
  assert.ok(rest.some((r) => r.text.startsWith('Available')) && !rest.some((r) => /PAYROLL|10:15/.test(r.text)));
  assert.deepEqual(Object.fromEntries(gather([shot], [null], base)[0]!.lines.map((l) => [l.what, l.type])), { 'CORNER SHOP': 'Spending', 'SAMPLE PAYROLL': 'Income', 'PHONE COMPANY': 'Spending' });
  // A list that starts in the middle of a day: the day is not in the picture.
  const cut = readActivity(screen([0, 'FIRST SHOP | $3.00'], [40, 'Nov 12, 2026'], [30, 'SECOND SHOP | $4.00']), TODAY).shot;
  assert.deepEqual(cut.items.map((i) => [i.date, !!i.about]), [['2026-11-12', true], ['2026-11-12', false]]);
  assert.deepEqual(readActivity(screen([0, 'Sample Rewards (...1111)'], [30, 'Current balance | $163.00'], [30, 'Payment due Dec 3 | $40.00']), TODAY).shot.items, []);
});

test('activity: days are read in English and Spanish', () => {
  const read = (t: string, mexico = false) => dateIn(t, TODAY, mexico);
  assert.deepEqual(['Nov 3, 2026', '3 de noviembre', '3 nov 2026', 'Today', 'Ayer', 'Dec 30', '11/03/2026'].map((t) => read(t)), ['2026-11-03', '2026-11-03', '2026-11-03', '2026-11-20', '2026-11-19', '2025-12-30', '2026-11-03']);
  assert.equal(read('03/11/2026', true), '2026-11-03');
  assert.deepEqual(['Statement closes Nov 3', 'Feb 31, 2026', 'Hello'].map((t) => read(t)), [null, null, null]);
});
