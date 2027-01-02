// What a loan or investment statement changes in the plan. It only proposes: the person confirms it before anything is saved.
import { normalize } from '../src/text.ts';
import type { Holdings, Loan } from '../src/types.ts';
import { closeOn, type Prices, SYMBOL } from './market.ts';

export type Paper = { loan: Loan } | { holdings: Holdings };
type Fund = { name: string; symbol: string | null; shares: number | null; amount: number };
/** `to` is "debt:House", "asset:401(k)", or null when the person has to say. `keep` are the funds of the app that the statement does not have. */
export type Proposal = {
  key: string; name: string; through: string; currency: string; to: string | null; amount: number;
  loan: { rate: number | null; monthly: number | null } | null;
  holdings: { retirement: boolean; funds: Fund[]; rest: number; checked: boolean } | null;
};
type State = {
  debts: { name: string; kind: string; currency: string }[];
  assets: { row: number; name: string; currency: string; retirement: boolean; investment: boolean; held: { symbol: string | null; shares: number | null; funds: { name: string; symbol: string | null }[] } | null }[];
};

const COMMON = new Set(['loan', 'the', 'and', 'financial', 'account', 'plan', 'mortgage', 'investments']);
const words = (t: string): string[] => normalize(t).replace(/40([13]) ?\(?([kb])\)?/g, '$2$1').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !COMMON.has(w) && !/^\d+$/.test(w));
const best = <T>(list: T[], score: (x: T) => number): T | undefined => { const s = list.map((x) => ({ x, n: score(x) })).sort((a, b) => b.n - a.n); return s[0]?.n && s[0].n > (s[1]?.n ?? 0) ? s[0].x : undefined; };
const keyOf = (name: string): string => /(\d{4})$/.exec(name)?.[1] ?? normalize(name).replace(/[^a-z0-9 ]/g, '').slice(0, 40);

export function propose(papers: Paper[], state: State, prices: Prices, learned: Record<string, string>): Proposal[] {
  return papers.map((p): Proposal => {
    const it = 'loan' in p ? p.loan : p.holdings, key = `${'loan' in p ? 'loan' : 'holdings'} ${keyOf(it.name)}`, same = words(it.name), shared = (name: string) => words(name).filter((w) => same.includes(w)).length;
    const exists = (to: string | undefined) => (to && [...state.debts.map((d) => `debt:${d.name}`), ...state.assets.filter((a) => a.row > 5).map((a) => `asset:${a.name}`)].includes(to) ? to : undefined);
    const name = it.name.replace(/^(US|MX) - /, '');
    if ('loan' in p) {
      const loans = state.debts.filter((d) => d.kind === 'Loan' && d.currency === p.loan.currency), found = loans.length === 1 ? loans[0] : best(loans, (d) => shared(d.name) * 10 || (/mortgage/.test(p.loan.name) && /house|home|casa|mortgage|hipoteca/i.test(d.name) ? 1 : 0) || (!/mortgage/.test(p.loan.name) && /car|auto|truck|vehicle/i.test(d.name) ? 1 : 0));
      return { key, name, through: p.loan.through, currency: p.loan.currency, to: exists(learned[key]) ?? (found ? `debt:${found.name}` : null), amount: p.loan.owed, loan: { rate: p.loan.annualRate ?? null, monthly: p.loan.monthlyPayment ?? null }, holdings: null };
    }
    const h = p.holdings, places = state.assets.filter((a) => a.row > 5 && a.currency === h.currency), codes = (a: State['assets'][number]) => [a.held?.symbol, ...(a.held?.funds ?? []).map((f) => f.symbol)].filter((x): x is string => !!x), known = [...new Set(places.flatMap(codes))];
    // Retirement plans print the name of a fund and not its symbol. The price of that day tells which one it is, when the app follows it already.
    const priced = new Map(h.funds.filter((f) => !f.symbol).map((f) => [f, known.filter((s) => { const c = closeOn(prices, s, h.through); return c && f.price > 2 && Math.abs(c.price - f.price) < 0.0051 && Date.parse(h.through) - Date.parse(c.date) < 6 * 864e5; })]));
    const funds = h.funds.map((f): Fund => { const code = f.symbol ?? (priced.get(f)?.length === 1 ? priced.get(f)![0]! : undefined), moves = code && SYMBOL.test(code); return { name: moves ? code : f.name, symbol: moves ? code : null, shares: f.shares || null, amount: f.amount }; });
    const fits = places.filter((a) => a.retirement === h.retirement && (a.retirement || a.investment || a.held)), held = new Set(funds.map((f) => f.symbol).filter(Boolean));
    const found = best(fits, (a) => codes(a).filter((c) => held.has(c)).length * 10 + shared(a.name) + (/ira/i.test(h.name) && /\bira/i.test(a.name) ? 1 : 0)) ?? (h.retirement && fits.length === 1 ? fits[0] : undefined);
    return { key, name, through: h.through, currency: h.currency, to: exists(learned[key]) ?? (found ? `asset:${found.name}` : null), amount: h.total, loan: null, holdings: { retirement: h.retirement, funds, rest: h.rest, checked: h.checked } };
  });
}
