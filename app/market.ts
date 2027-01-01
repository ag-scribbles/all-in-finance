// Prices of shares and funds, and what they do to the accounts that hold them. The prices come from Alpha Vantage, once the person adds
// their own free key. Only the symbols and the key are sent, never an amount, a name or an account.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Problem } from './problem.ts';

/** The closing prices of each symbol, by day. */
export type Prices = Record<string, Record<string, number>>;
/** One of the funds of an account. Without a symbol it keeps its amount, like a stable value fund or cash. */
export type Fund = { name: string; symbol?: string; shares?: number; amount: number };
/** What an account holds: one symbol, or `funds`, whose amounts add up to the base. `base` is the last amount the person gave, `wrote` the one the app put in the workbook, and `skip` the paydays that added nothing. */
export type Holding = { symbol?: string; shares?: number; funds?: Fund[]; base: { amount: number; date: string }; wrote?: number; pay?: { salary: number; mine: number; match: number }; skip?: string[] };

const SITE = 'https://www.alphavantage.co/query', AGAIN = 4 * 3600_000, PAUSE = 1300;
export const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const round = (x: number): number => Math.round(x * 100) / 100;

/** The same account from a new balance. Its funds keep their part of it. */
export function rebase(h: Holding, amount: number, date: string): Holding {
  const old = h.funds?.reduce((n, f) => n + f.amount, 0) ?? 0;
  if (!h.funds) return { ...h, base: { amount, date }, wrote: amount };
  if (!old) { const { funds: _f, ...rest } = h; return { ...rest, base: { amount, date }, wrote: amount }; }
  return { ...h, funds: h.funds.map(({ shares: _s, ...f }) => ({ ...f, amount: f.amount * amount / old })), base: { amount, date }, wrote: amount };
}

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
export function worthOn(h: Holding, each: number, paydays: string[], prices: Prices, today: string, split = '9999'): { amount: number; later: number; added: number; checks: number; market: number; price: number | null; funds: { name: string; symbol: string | null; shares: number | null; amount: number }[] } {
  if (h.funds?.length) {
    // Each paycheck buys the funds in the same parts as the balance.
    const whole = h.funds.reduce((n, f) => n + f.amount, 0), parts = h.funds.map((f) => worthOn({ ...(f.symbol ? { symbol: f.symbol } : {}), ...(f.shares ? { shares: f.shares } : {}), ...(h.skip ? { skip: h.skip } : {}), base: { amount: f.amount, date: h.base.date } }, whole ? each * f.amount / whole : 0, paydays, prices, today, split));
    const sum = (k: 'amount' | 'later') => round(parts.reduce((n, p) => n + p[k], 0)), added = round(each * parts[0]!.checks), amount = sum('amount'), later = sum('later');
    return { amount, later, added, checks: parts[0]!.checks, market: round(amount + later - added - h.base.amount), price: null, funds: h.funds.map((f, i) => ({ name: f.name, symbol: f.symbol ?? null, shares: f.shares ?? null, amount: round(parts[i]!.amount + parts[i]!.later) })) };
  }
  const now = h.symbol ? closeOn(prices, h.symbol, today) : null, start = h.symbol ? closeOn(prices, h.symbol, h.base.date) : null;
  const grew = (date: string): number => { const then = now && closeOn(prices, h.symbol!, date); return then ? now.price / then.price : 1; };
  const paid = paydays.filter((d) => d > h.base.date && d <= today && !h.skip?.includes(d)), sum = (list: string[]) => list.reduce((n, d) => n + each * grew(d), 0);
  const base = h.shares && now && now.date >= h.base.date ? h.shares * now.price : start && now ? h.base.amount * (now.price / start.price) : h.base.amount;
  const later = sum(paid.filter((d) => d >= split)), amount = base + sum(paid.filter((d) => d < split)), added = each * paid.length;
  return { amount: round(amount), later: round(later), added: round(added), checks: paid.length, market: round(amount + later - added - h.base.amount), price: now?.price ?? null, funds: [] };
}

/** The last day that should have a closing price by now: a weekday, after the funds publish theirs in the evening in New York. */
export function lastClose(now: Date): string {
  const day = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' })), late = day.getHours() >= 20, d = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate() - (late ? 0 : 1)));
  while (d.getUTCDay() % 6 === 0) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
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
  /** When each symbol was asked for. It is kept in a file, because opening the app often would use up the free prices of the day. */
  private tried: Record<string, number> = {};
  /** The key is new, so one price has to show that it works. */
  private unproved = false;
  private problems = new Map<string, string>();
  private pending: Promise<void> | null = null;

  constructor(root: string, get: Get = download, pause = PAUSE) {
    this.root = root; this.get = get; this.pause = pause;
    if (existsSync(this.file)) this.prices = JSON.parse(readFileSync(this.file, 'utf8')) as Prices;
    if (existsSync(this.triedFile)) this.tried = JSON.parse(readFileSync(this.triedFile, 'utf8')) as Record<string, number>;
  }

  private get file(): string { return join(this.root, 'data', 'prices.json'); }
  private get triedFile(): string { return join(this.root, 'data', 'prices-asked.json'); }
  /** Its name starts with a dot, so backups leave it out. */
  private get keyFile(): string { return join(this.root, 'data', '.prices-key'); }
  private get key(): string { return existsSync(this.keyFile) ? readFileSync(this.keyFile, 'utf8').trim() : ''; }

  setKey(value: unknown): void {
    const key = String(value ?? '').trim();
    if (!key) { rmSync(this.keyFile, { force: true }); return; }
    if (!/^[A-Za-z0-9]{8,40}$/.test(key)) throw new Problem('That does not look like a key. Copy it again, without spaces.');
    mkdirSync(dirname(this.keyFile), { recursive: true });
    writeFileSync(this.keyFile, key, { mode: 0o600 });
    this.tried = {}; this.unproved = true; this.problems.clear();
  }

  /** Downloads the last 100 days of each symbol that can have a newer price, at most every four hours. */
  async refresh(symbols: string[], force = false): Promise<void> {
    if (this.pending) await this.pending;
    const key = this.key, latest = lastClose(new Date()), all = [...new Set(symbols)].filter((s) => SYMBOL.test(s));
    const list = all.filter((s, i) => (this.unproved && !i) || (!Object.keys(this.prices[s] ?? {}).some((d) => d >= latest) && (force || Date.now() - (this.tried[s] ?? 0) > AGAIN)));
    if (!key || !list.length) return;
    this.unproved = false;
    this.pending = (async () => {
      mkdirSync(dirname(this.file), { recursive: true });
      for (const [i, symbol] of list.entries()) {
        if (i) await new Promise((done) => setTimeout(done, this.pause)); // One question a second is the most a free key can ask.
        this.tried[symbol] = Date.now();
        writeFileSync(this.triedFile, JSON.stringify(this.tried));
        try {
          const found = pricesFrom(await this.get(`${SITE}?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&apikey=${key}`), symbol);
          this.prices[symbol] = { ...this.prices[symbol], ...found };
          this.problems.delete(symbol);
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
