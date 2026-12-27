import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { addDays } from './text.ts';

export type Rates = Record<string, number>; // date -> pesos per dollar

const MAX_GAP_DAYS = 7; // weekends and holidays have no published rate

/** Last published rate on or before the date. */
export function rateOn(rates: Rates, date: string): number | null {
  for (let i = 0; i <= MAX_GAP_DAYS; i++) {
    const rate = rates[addDays(date, -i)];
    if (rate) return rate;
  }
  return null;
}

/** Accepts only plausible daily rates, so a changed or broken reply can never distort the totals. */
export function readReply(reply: unknown): Rates {
  const rates = (reply as { rates?: Record<string, { MXN?: unknown }> })?.rates;
  if (!rates || typeof rates !== 'object') throw new Error('unexpected reply from the exchange rate service');
  const out: Rates = {};
  for (const [date, value] of Object.entries(rates)) {
    const rate = value?.MXN;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && typeof rate === 'number' && rate > 1 && rate < 100) out[date] = rate;
  }
  if (!Object.keys(out).length) throw new Error('the exchange rate service returned no rates');
  return out;
}

/** Downloads missing daily USD to MXN rates. Only a date range is sent, never anything from the statements. */
export async function loadRates(file: string, from: string, to: string, today: string): Promise<{ rates: Rates; problem?: string }> {
  const rates: Rates = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const last = to < today ? to : today;
  const start = addDays(from, -MAX_GAP_DAYS);
  const known = Object.keys(rates).sort();
  const covered = known.length > 0 && known[0]! <= addDays(start, 4) && known.at(-1)! >= last;
  if (covered) return { rates };
  try {
    const url = `https://api.frankfurter.dev/v1/${start}..${last}?base=USD&symbols=MXN`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`the exchange rate service answered ${response.status}`);
    Object.assign(rates, readReply(await response.json()));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(rates, null, 1));
    return { rates };
  } catch (error) {
    return { rates, problem: (error as Error).message };
  }
}
