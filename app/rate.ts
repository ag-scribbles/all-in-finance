// Pesos per dollar, for people with money in both countries. The market rate comes from the European Central Bank once per working day.
// Transfer services pay less than the market. How much less is estimated from the person's own transfers, or from the last rate they typed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRates, type Rates, rateOn } from '../src/fx.ts';
import { addDays } from '../src/text.ts';
import { parseCsv, Problem } from './model.ts';

const SERVICES = /remitly|rmtly|xoom|wise|western union|moneygram|ria money|worldremit|felix pago/i;
const AGAIN = 30 * 60_000;

type Seen = { date: string; rate: number };
/** `fee` is what the service charges for a transfer, in dollars. */
type Saved = { auto: boolean; typed: Seen[]; fee?: number };

/** The rates of past transfers: what left the US account, minus the fee, against what arrived in Mexico within 4 days. */
export function transfers(csv: string, rates: Rates, fee = 0): Seen[] {
  const lines = parseCsv(csv).filter((l) => SERVICES.test(l.Description!));
  const sent = lines.filter((l) => l.Currency === 'USD' && Number(l.Amount) < -fee), found: Seen[] = [];
  for (const got of lines.filter((l) => l.Currency === 'MXN' && Number(l.Amount) > 0).sort((a, b) => a.Date!.localeCompare(b.Date!))) {
    const market = rateOn(rates, got.Date!);
    if (!market) continue;
    const options = sent.map((l) => ({ l, rate: Number(got.Amount) / (-Number(l.Amount) - fee), days: Math.abs(Date.parse(l.Date!) - Date.parse(got.Date!)) / 864e5 }))
      .filter((o) => o.days <= 4 && Math.abs(o.rate / market - 1) < 0.05).sort((a, b) => a.days - b.days);
    if (!options[0]) continue;
    sent.splice(sent.indexOf(options[0].l), 1);
    found.push({ date: got.Date!, rate: Math.round(options[0].rate * 1e4) / 1e4 });
  }
  return found;
}

export class Rate {
  private root: string;
  private today: () => string;
  private rates: Rates = {};
  private saved: Saved = { auto: true, typed: [] };
  private problem: string | undefined;
  private checked = 0;
  private pending: Promise<void> | null = null;
  private load: typeof loadRates;

  constructor(root: string, today: () => string, load: typeof loadRates = loadRates) {
    this.root = root; this.today = today; this.load = load;
    if (existsSync(this.fxFile)) this.rates = JSON.parse(readFileSync(this.fxFile, 'utf8')) as Rates;
    if (existsSync(this.file)) this.saved = JSON.parse(readFileSync(this.file, 'utf8')) as Saved;
  }

  /** Reading statements downloads the rates of their dates. This takes them, so past transfers count at once. */
  reload(): void { if (existsSync(this.fxFile)) this.rates = { ...this.rates, ...(JSON.parse(readFileSync(this.fxFile, 'utf8')) as Rates) }; }

  private get fxFile(): string { return join(this.root, 'data', 'fx.json'); }
  private get file(): string { return join(this.root, 'data', 'rate.json'); }

  private save(): void { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(this.saved, null, 1)); }

  /** Downloads new market rates, at most every half hour. */
  refresh(force = false): Promise<void> {
    if (this.pending) return this.pending;
    if (!force && Date.now() - this.checked < AGAIN) return Promise.resolve();
    const today = this.today(), last = Object.keys(this.rates).sort().at(-1);
    this.pending = this.load(this.fxFile, last && last < today ? last : addDays(today, -30), today, today)
      .then(({ rates, problem }) => { this.rates = rates; this.problem = problem; this.checked = Date.now(); })
      .catch((e: Error) => { this.problem = e.message; this.checked = Date.now(); })
      .finally(() => { this.pending = null; });
    return this.pending;
  }

  info() {
    const today = this.today(), market = rateOn(this.rates, today), marketDate = Object.keys(this.rates).filter((d) => d <= today).sort().at(-1) ?? null;
    const typed = this.saved.typed.at(-1), csv = join(this.root, 'reports', 'all-transactions.csv');
    const past = existsSync(csv) ? transfers(readFileSync(csv, 'utf8'), this.rates, this.fee).slice(-3) : [];
    // A typed rate says more than a transfer, because it is what the service showed.
    const basis = (typed && typed.date >= (past.at(-1)?.date ?? '') ? [typed] : past).filter((x) => rateOn(this.rates, x.date));
    const share = basis.length ? basis.reduce((sum, x) => sum + x.rate / rateOn(this.rates, x.date)!, 0) / basis.length : null;
    const typedToday = typed?.date === today ? typed.rate : null;
    return {
      market, marketDate, below: share === null ? null : 1 - share, basis: basis.length ? (basis[0] === typed ? 'typed' : 'transfers') : 'none', count: basis.length, basisDate: basis.at(-1)?.date ?? null,
      estimate: market === null ? null : Math.round(market * (share ?? 1) * 100) / 100, typedToday, auto: this.saved.auto, fee: this.fee, problem: this.problem !== undefined,
    };
  }

  /** The rate the workbook should have now, or null to leave it as it is. */
  wanted(): number | null { const i = this.info(); return i.typedToday ?? (i.auto ? i.estimate : null); }

  get fee(): number { return this.saved.fee ?? 0; }

  /** The rate the transfer service shows now, and what it charges. */
  type(value: unknown, fee: unknown = this.fee): void {
    const rate = Number(value), market = rateOn(this.rates, this.today());
    const charge = Number(fee);
    if (!(charge >= 0 && charge < 100)) throw new Problem('Check the fee.');
    if (!(rate > 5 && rate < 60)) throw new Problem('Type the pesos you get for one dollar, such as 19.65.');
    if (market && Math.abs(rate / market - 1) > 0.1) throw new Problem(`That is far from the market rate, ${market.toFixed(2)}. Check the number.`);
    this.saved = { ...this.saved, fee: charge, auto: true, typed: [...this.saved.typed.filter((t) => t.date !== this.today()), { date: this.today(), rate }].slice(-60) };
    this.save();
  }

  /** Back to the estimate of the day. */
  estimate(): void { this.saved = { ...this.saved, auto: true, typed: this.saved.typed.filter((t) => t.date !== this.today()) }; this.save(); }

  /** Keeps one rate until the person changes it. */
  fix(): void { this.saved = { ...this.saved, auto: false, typed: this.saved.typed.filter((t) => t.date !== this.today()) }; this.save(); }
}
