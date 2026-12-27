import type { DateOrder } from './types.ts';

/** Lower case, no accents, single spaces. */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Reads "$1,234.56", "(12.00)", "12.00-", "- 5.00", "500.00 CR". Returns null when the text is not an amount. */
export function parseAmount(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input !== 'string') return null;
  let text = input.trim().toUpperCase().replace(/\b(USD|MXN|MN|M\.N\.)/g, '').replace(/[$\s]/g, '').replace(/\u2212/g, '-');
  let sign = 1;
  if (/^\(.*\)$/.test(text)) { sign = -1; text = text.slice(1, -1); }
  if (/CR$/.test(text)) text = text.slice(0, -2);
  else if (/DR$/.test(text)) { sign = -1; text = text.slice(0, -2); }
  if (/^[+-]/.test(text)) { if (text[0] === '-') sign = -sign; text = text.slice(1); }
  else if (/[+-]$/.test(text)) { if (text.endsWith('-')) sign = -sign; text = text.slice(0, -1); }
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(text) || !/\d/.test(text)) return null;
  return sign * Number(text.replace(/,/g, ''));
}

const MONTHS: Record<string, number> = {
  ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7,
  ago: 8, aug: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12,
};
const MONTH_NAME = '(ene|jan|feb|mar|abr|apr|may|jun|jul|ago|aug|sep|set|oct|nov|dic|dec)[a-z]*\\.?';
const SEP = '[\\s/.,-]+';

const ISO = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/;
const NUMERIC = /^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?(?![\d/.-]|,\d)/;
// A two-digit year needs a slash, dot or dash. After a space it is usually the next column ("20/DIC 20/DIC").
const DAY_MONTH = new RegExp(`^(\\d{1,2})(?:${SEP}|\\s*)(?:de\\s+)?${MONTH_NAME}(?:${SEP}(?:del?\\s+)?(20\\d{2})|[/.-](\\d{2})(?![\\d/:.,]))?(?![a-z0-9])`);
const MONTH_DAY = new RegExp(`^${MONTH_NAME}\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?(?![\\d.,/])`);

export interface FoundDate { year?: number; month: number; day: number; length: number }

/** Reads a date at the start of the text. The year is left out when the statement does not print one. */
export function dateAtStart(input: string, order: DateOrder): FoundDate | null {
  // Accents only, so that `length` still counts characters of the original text.
  const text = input.toLowerCase();
  const year = (y?: string) => (y === undefined ? undefined : y.length === 2 ? 2000 + Number(y) : Number(y));
  let m: RegExpMatchArray | null;
  let found: FoundDate | null = null;
  if ((m = text.match(ISO))) found = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), length: m[0].length };
  else if ((m = text.match(NUMERIC))) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    found = { year: year(m[3]), month: order === 'mdy' ? a : b, day: order === 'mdy' ? b : a, length: m[0].length };
  } else if ((m = text.match(DAY_MONTH))) found = { year: year(m[3] ?? m[4]), month: MONTHS[m[2]!]!, day: Number(m[1]), length: m[0].length };
  else if ((m = text.match(MONTH_DAY))) found = { year: year(m[3]), month: MONTHS[m[1]!]!, day: Number(m[2]), length: m[0].length };
  if (!found) return null;
  const daysInMonth = new Date(Date.UTC(found.year ?? 2024, found.month, 0)).getUTCDate();
  return found.month >= 1 && found.month <= 12 && found.day >= 1 && found.day <= daysInMonth ? found : null;
}

export function iso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** The same day some months later, or the last day of a shorter month. */
export function monthsLater(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
