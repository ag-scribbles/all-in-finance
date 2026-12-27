// A made-up plan for the tests, and a workbook with it.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWorkbook } from '../app/build.ts';
import type { Setup } from '../app/setup.ts';
import { Store } from '../app/store.ts';

export const plan = (more: Partial<Setup> = {}): Setup => ({
  version: 1, name: 'Ana', owner: '', countries: 'both', main: 'USD', year: 2027, from: '2026-12-27', rate: 18, cash: 900, keep: 300,
  pay: { amount: 2100, currency: 'USD', every: '2weeks', next: '2027-01-08', days: [] }, incomes: [], living: 500,
  bills: [{ name: 'Rent', amount: 700, currency: 'USD', day: 1, category: 'Rent' }],
  once: [{ name: 'Bonus', date: '2027-03-15', amount: 3000, currency: 'USD', out: false, count: true }],
  debts: [
    { name: 'Gold card', kind: 'card', owed: 27000, currency: 'MXN', rate: 48, payment: 3000, fee: 0, day: 25, full: false },
    { name: 'House loan', kind: 'loan', owed: 600000, currency: 'MXN', rate: 10, payment: 8000, fee: 0, day: 1, full: false },
  ],
  assets: [{ name: 'House', kind: 'Other', amount: 900000, currency: 'MXN', growth: 0, each: 0 }, { name: 'Pension fund', kind: 'Retirement', amount: 4000, currency: 'USD', growth: 4, each: 300 }],
  retire: { age: 30, at: 60, monthly: 2000 }, ...more,
});

export function open(today = '2027-01-05', setup = plan()) {
  const folder = mkdtempSync(join(tmpdir(), 'all-in-')), file = join(folder, 'All-in finance.xlsx'), store = new Store(file, join(folder, 'backups'), () => today);
  store.replace(buildWorkbook(setup, ['US - Bank', 'MX - Card']).bytes);
  return { folder, file, store };
}
