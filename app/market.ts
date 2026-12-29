// Prices of shares and funds, and what they do to the accounts that hold them. The prices come from Alpha Vantage, once the person adds
// their own free key. Only the symbols and the key are sent, never an amount, a name or an account.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Problem } from './problem.ts';

/** The closing prices of each symbol, by day. */
export type Prices = Record<string, Record<string, number>>;
/** What an account holds. `base` is the last amount the person gave, and `wrote` the one the app put in the workbook. */
export type Holding = { symbol?: string; shares?: number; base: { amount: number; date: string }; wrote?: number; pay?: { salary: number; mine: number; match: number } };

const SITE = 'https://www.alphavantage.co/query', AGAIN = 4 * 3600_000, PAUSE = 1300;
export const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const round = (x: number): number => Math.round(x * 100) / 100;

/** The last close on a day or before it. */
export function closeOn(prices: Prices, symbol: string, date: string): { date: string; price: number } | null {
  const days = prices[symbol] ?? {};
  let last = '';
  for (const d in days) if (d <= date && d > last) last = d;
  return last ? { date: last, price: days[last]! } : null;
}

/**
 * What an account is worth on a day: the last amount the person gave, moved by the price, with what each paycheck added since.
 * Every addition buys at the price of its day. `later` is the part of the additions from `split` on, which the plan of the workbook counts itself.
 */
export function worthOn(h: Holding, each: number, paydays: string[], prices: Prices, today: string, split = '9999'): { amount: number; later: number; added: number; checks: number; market: number; price: number | null } {
  const now = h.symbol ? closeOn(prices, h.symbol, today) : null, start = h.symbol ? closeOn(prices, h.symbol, h.base.date) : null;
  const grew = (date: string): number => { const then = now && closeOn(prices, h.symbol!, date); return then ? now.price / then.price : 1; };
  const paid = paydays.filter((d) => d > h.base.date && d <= today), sum = (list: string[]) => list.reduce((n, d) => n + each * grew(d), 0);
  const base = h.shares && now ? h.shares * now.price : start && now ? h.base.amount * (now.price / start.price) : h.base.amount;
  const later = sum(paid.filter((d) => d >= split)), amount = base + sum(paid.filter((d) => d < split)), added = each * paid.length;
  return { amount: round(amount), later: round(later), added: round(added), checks: paid.length, market: round(amount + later - added - h.base.amount), price: now?.price ?? null };
}

/** Reads one answer. The site also says what is wrong with a normal answer. */
export function pricesFrom(answer: unknown, symbol: string): Record<string, number> {
  const a = (answer ?? {}) as Record<string, unknown>, days = a['Time Series (Daily)'];
  if (a['Error Message']) throw new Problem(`No price was found for ${symbol}. Check the symbol.`);
  if (!days || typeof days !== 'object') throw new Problem(/demo/i.test(String(a.Information)) ? 'That key is only a sample. Get your own free key.' : /key/i.test(String(a.Information ?? a.Note)) && !/limit|rate|per day|per second/i.test(String(a.Information ?? a.Note)) ? 'The key did not work. Check it.' : 'The price site is busy or reached its daily limit. The app tries again later.');
  const list = Object.entries(days as Record<string, Record<string, string>>).map(([date, x]) => [date, Number(x['4. close'])] as const).filter(([date, x]) => /^\d{4}-\d\d-\d\d$/.test(date) && x > 0);
  if (!list.length) throw new Problem(`No price was found for ${symbol}. Check the symbol.`);
  return Object.fromEntries(list);
}

export type Get = (url: string) => Promise<unknown>;
const download: Get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};

export class Market {
  prices: Prices = {};
  private root: string;
  private get: Get;
  private pause: number;
  private tried = new Map<string, number>();
  private problems = new Map<string, string>();
  private pending: Promise<void> | null = null;

  constructor(root: string, get: Get = download, pause = PAUSE) {
    this.root = root; this.get = get; this.pause = pause;
    if (existsSync(this.file)) this.prices = JSON.parse(readFileSync(this.file, 'utf8')) as Prices;
  }

  private get file(): string { return join(this.root, 'data', 'prices.json'); }
  /** Its name starts with a dot, so backups leave it out. */
  private get keyFile(): string { return join(this.root, 'data', '.prices-key'); }
  private get key(): string { return existsSync(this.keyFile) ? readFileSync(this.keyFile, 'utf8').trim() : ''; }

  setKey(value: unknown): void {
    const key = String(value ?? '').trim();
    if (!key) { rmSync(this.keyFile, { force: true }); return; }
    if (!/^[A-Za-z0-9]{8,40}$/.test(key)) throw new Problem('That does not look like a key. Copy it again, without spaces.');
    mkdirSync(dirname(this.keyFile), { recursive: true });
    writeFileSync(this.keyFile, key, { mode: 0o600 });
    this.tried.clear(); this.problems.clear();
  }

  /** Downloads the last 100 days of each symbol, at most every four hours. */
  async refresh(symbols: string[], force = false): Promise<void> {
    if (this.pending) await this.pending;
    const key = this.key, list = [...new Set(symbols)].filter((s) => SYMBOL.test(s) && (force || Date.now() - (this.tried.get(s) ?? 0) > AGAIN));
    if (!key || !list.length) return;
    this.pending = (async () => {
      for (const [i, symbol] of list.entries()) {
        if (i) await new Promise((done) => setTimeout(done, this.pause)); // One question a second is the most a free key can ask.
        this.tried.set(symbol, Date.now());
        try {
          const found = pricesFrom(await this.get(`${SITE}?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&apikey=${key}`), symbol);
          this.prices[symbol] = { ...this.prices[symbol], ...found };
          this.problems.delete(symbol);
          mkdirSync(dirname(this.file), { recursive: true });
          writeFileSync(this.file, JSON.stringify(this.prices));
        } catch (e) { this.problems.set(symbol, e instanceof Problem ? e.message : 'The prices could not be downloaded. The app tries again later.'); }
      }
    })().finally(() => { this.pending = null; });
    return this.pending;
  }

  /** How each symbol is doing. */
  info(symbols: string[], today: string) {
    const back = (symbol: string, date: string) => closeOn(this.prices, symbol, date), day = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
    return { key: !!this.key, symbols: Object.fromEntries([...new Set(symbols)].map((s) => {
      const now = back(s, today), before = now && back(s, day(now.date, 1)), month = now && back(s, day(now.date, 30));
      return [s, { price: now?.price ?? null, date: now?.date ?? null, day: now && before ? now.price / before.price - 1 : null, month: now && month && month.date < now.date ? now.price / month.price - 1 : null, problem: this.problems.get(s) ?? null }];
    })) };
  }
}
