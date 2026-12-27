import { readFileSync } from 'node:fs';
import type { Summary } from './summary.ts';

export function reportHtml(summary: Summary, both = true): string {
  const template = readFileSync(new URL('./report-template.html', import.meta.url), 'utf8');
  // "<" is escaped so that no text from a statement can close the script tag.
  const data = JSON.stringify({ ...summary, both }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return template.replace('/*DATA*/null', () => data);
}

export function ledgerCsv(summary: Summary): string {
  const cell = (value: unknown) => {
    let text = value === null || value === undefined ? '' : String(value);
    // Keeps Excel from running a description as a formula.
    if (typeof value === 'string' && /^[=+\-@\t]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = ['Date', 'Account', 'Description', 'Type', 'Category', 'Amount', 'Currency', 'USD', 'MXN', 'Check', 'File'];
  const rows = summary.transactions.map((t) => [t.date, t.account, t.description, t.kind, t.category, t.amount, t.currency, t.usd, t.mxn, t.review, t.file]);
  return `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
