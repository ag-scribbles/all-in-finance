// Statements that change what a person has or owes, not what they spend: a car loan, a mortgage, a retirement plan, a brokerage account.
// Lenders and brokers do not share one layout, so this looks for the words they all print. A fund or a share counts only when its quantity
// times its price is the value printed next to it, so a wrong column is never taken for a holding.
import { LAST, type Statement } from './banks.ts';
import type { Line } from './parse-pdf.ts';
import { dateAtStart, iso, normalize, parseAmount, round2 } from './text.ts';
import type { Account, Holdings, ParsedFile } from './types.ts';

const paper = (name: string, mexico: boolean, type: Account['type']): Account => ({ name, country: mexico ? 'MX' : 'US', currency: mexico ? 'MXN' : 'USD', type, dateOrder: mexico ? 'dmy' : 'mdy' });
const empty = (from: string | undefined, through: string, more: Partial<ParsedFile>): ParsedFile => ({ rows: [], signIsReliable: true, from: from ?? through, through, warnings: [], ...more });
const SPANISH = /\b(saldo|credito|cuenta|estado de|fecha|titulos|precio)\b/g, ENGLISH = /\b(balance|loan|account|statement|date|shares|price)\b/g;
const isSpanish = (plain: string): boolean => (plain.match(SPANISH)?.length ?? 0) > (plain.match(ENGLISH)?.length ?? 0);

/** Every date of a text, in order. */
function datesIn(line: string, order: Account['dateOrder']): string[] {
  const out: string[] = [], text = line.replace(/\b([A-Za-z]{3})-(\d{1,2})-(20\d\d)/g, '$1 $2 $3');
  for (let i = 0; i < text.length; i++) {
    if (i && /[a-z0-9$.,]/i.test(text[i - 1]!)) continue;
    const d = dateAtStart(text.slice(i), order);
    if (d?.year && d.year > 1999 && d.year < 2100) { out.push(iso(d.year, d.month, d.day)); i += d.length - 1; }
  }
  return out;
}
/** The day the statement was made: what it is called, the end of its period, or nothing. */
function dayOf(rows: string[], order: Account['dateOrder']): { from?: string; through: string } | null {
  const near = (re: RegExp) => { const i = rows.findIndex((r) => re.test(normalize(r))); return i < 0 ? [] : [rows[i]!, rows[i + 1] ?? '', rows[i + 2] ?? ''].map((r) => datesIn(r, order)).find((d) => d.length) ?? []; };
  const range = rows.slice(0, 120).map((r) => (/\d\s*(?:-|–|—|to|through|al?)\s*[a-z\d]/i.test(r) ? datesIn(r, order) : [])).find((d) => d.length === 2 && d[0]! < d[1]!);
  const said = near(/statement date|fecha de corte|fecha del estado/);
  if (said.length) return { through: said.at(-1)! };
  if (range) return { from: range[0]!, through: range[1]! };
  const other = near(/\bas of\b|statement (?:period|for)|period ending|quarter end|closing date|al corte/);
  return other.length ? { through: other.at(-1)! } : null;
}

const MONEY = /^\$?\(?\d[\d,]*\.\d\d\)?$/;
/** The amount of a label: on its own line, after the words, or under them. */
function amountOf(lines: Line[], label: RegExp): number | null {
  for (const [i, line] of lines.entries()) {
    const plain = normalize(line.text), m = label.exec(plain);
    if (!m) continue;
    const after = /^[^\d$]{0,30}\$? ?(\d[\d,]*\.\d\d)(?!\d|%)/.exec(plain.slice(m.index + m[0].length));
    if (after) return parseAmount(after[1]!);
    // In a box, the amount is under its label, so it has to share some of its width.
    const first = m[0].split(' ')[0]!, word = line.words.find((w) => normalize(w.text).includes(first) || normalize(w.text).includes(m[0]));
    const end = word && (line.words.filter((w) => w.left >= word.left).find((w) => normalize(w.text).includes(m[0].split(' ').at(-1)!))?.right ?? word.right);
    for (const below of lines.slice(i + 1, i + 4)) {
      const found = below.words.filter((w) => MONEY.test(w.text.trim()) && (!word || (w.right > word.left - 30 && w.left < end! + 30)));
      if (found[0]) return parseAmount(found[0].text.replace(/[$()]/g, ''));
    }
  }
  return null;
}
/** The last four digits of the account or the loan. Some are printed with stars. */
const numberIn = (plain: string, words: string): string => LAST(new RegExp(`(?:${words}) ?(?:number|no\\.?|num\\.?|#|ending in)?[ :#.]*([a-z]{0,2}[\\dx*•-][\\dx*• -]{3,})`).exec(plain)?.[1] ?? '');

/** The same, when the number is in a box under its label. */
function numberUnder(lines: Line[], label: RegExp): string {
  for (const [i, line] of lines.entries()) {
    if (!label.test(normalize(line.text))) continue;
    const k = line.words.findIndex((w, j) => label.test(normalize(line.words.slice(j, j + 3).map((x) => x.text).join(' '))) && /^(account|loan|contract)/i.test(w.text)), word = line.words[k];
    if (!word) continue;
    for (const below of lines.slice(i + 1, i + 3)) {
      const digits = below.words.filter((w) => w.right > word.left - 10 && w.left < word.left + 140 && /^[\dx*•-]+$/i.test(w.text)).map((w) => w.text).join('');
      if (/\d{4}$/.test(digits)) return LAST(digits);
    }
  }
  return '';
}

// ---------- loans
const LENDERS: [name: string, words: RegExp][] = [
  ['Toyota Financial', /toyota (?:financial|motor credit)|toyotafinancial/], ['Lexus Financial', /lexus financial|lexusfinancial/], ['Honda Financial', /honda financial|american honda finance/], ['Ford Credit', /ford (?:motor )?credit/], ['GM Financial', /gm financial/], ['Nissan', /nissan motor acceptance|nissan finance/], ['Hyundai Motor Finance', /hyundai motor finance/], ['Kia Finance', /kia (?:motors )?finance/], ['Ally', /\bally (?:financial|auto)/], ['Capital One Auto', /capital one auto/], ['Chase Auto', /chase auto/], ['Santander Consumer', /santander consumer/],
  ['Rocket Mortgage', /rocket mortgage/], ['Mr. Cooper', /mr\.? cooper/], ['Nelnet', /nelnet/], ['MOHELA', /mohela/], ['Aidvantage', /aidvantage/], ['Sallie Mae', /sallie mae/], ['SoFi', /\bsofi\b/], ['Fovissste', /fovissste/],
];
const LOAN = /\b(?:auto|car|vehicle|home|student|personal) (?:loan|finance)|mortgage statement|loan (?:number|statement|account)|retail (?:installment|finance) contract|motor credit|financial services|maturity date|credito hipotecario|credito automotriz/;
const OWED = /(?:total )?outstanding balance|(?:outstanding|unpaid|remaining|current) principal(?: balance)?|principal balance|remaining balance|loan balance|balance of (?:the |your )?loan|payoff (?:amount|balance)|saldo (?:insoluto|total del credito|de capital)/;

/** A statement of a loan. It gives what is owed, and the interest when it is printed. */
export function readLoan(lines: Line[]): Statement[] | null {
  const plain = normalize(lines.map((l) => l.text).join('\n')), lender = LENDERS.find(([, words]) => words.test(plain));
  if ((!lender && !LOAN.test(plain)) || /beginning balance|deposits and|credit limit|minimum payment due|limite de credito|new balance/.test(plain)) return null;
  const owed = amountOf(lines, OWED), mexico = isSpanish(plain), day = dayOf(lines.map((l) => l.text), mexico ? 'dmy' : 'mdy');
  if (owed === null || !day) {
    if (lender && LOAN.test(plain)) throw new Unclear(`this looks like a ${lender[0]} statement, but it does not say ${owed === null ? 'how much you still owe' : 'its date'}. Upload a screenshot of the loan that shows its balance`);
    return null;
  }
  const last4 = numberIn(plain, 'account|loan|contract|credito|contrato') || numberUnder(lines, /\b(?:account|loan|contract) (?:number|no\b|#)/), kind = /mortgage|hipotec|home loan/.test(plain) ? 'mortgage' : 'loan';
  const rate = /(?:annual percentage rate|interest rate|contract rate|note rate|\bapr\b|tasa de interes)[^\d%]{0,40}(\d{1,2}(?:\.\d{1,4})?) ?%/.exec(plain)?.[1];
  const monthly = amountOf(lines, /regular (?:monthly )?payment(?: amount)?|monthly payment(?: amount)?|scheduled payment|current payment due|current payment|mensualidad/);
  const account = paper(`${mexico ? 'MX' : 'US'} - ${lender?.[0] ?? 'Loan'} ${lender || kind === 'mortgage' ? kind : ''} ${last4}`.replace(/\s+/g, ' ').trim(), mexico, 'credit');
  const loan = { name: account.name, currency: account.currency, through: day.through, owed, principal: owed, ...(rate ? { annualRate: Number(rate) } : {}), ...(monthly ? { monthlyPayment: monthly } : {}), payments: [] };
  return [{ account, parsed: empty(day.from, day.through, { closingBalance: owed, loan }) }];
}
/** It is known what the file is, but not enough can be read. The person is told what to do instead. */
export class Unclear extends Error {}

// ---------- investments
const BROKERS: [name: string, words: RegExp][] = [['Fidelity', /fidelity|netbenefits/], ['Schwab', /schwab/], ['Vanguard', /vanguard/], ['E*TRADE', /e\*?trade/], ['Morgan Stanley', /morgan stanley/], ['Merrill', /merrill/], ['Robinhood', /robinhood/], ['Empower', /empower/], ['Principal', /principal financial/], ['Betterment', /betterment/], ['Computershare', /computershare/], ['GBM', /\bgbm\b/], ['Cetesdirecto', /cetes ?directo/]];
const INVESTS = /401 ?\(?k\)?|403 ?\(?b\)?|\bira\b|brokerage|investment (?:report|account|statement)|portfolio|mutual funds?|retirement (?:savings )?plan|holdings|casa de bolsa|fondos? de inversion|\bafore\b|stock plan/;
const KINDS: [name: string, words: RegExp][] = [['401(k)', /401 ?\(?k\)?/], ['403(b)', /403 ?\(?b\)?/], ['Roth IRA', /roth ira|roth individual retirement/], ['Rollover IRA', /rollover ira/], ['IRA', /\bira\b|individual retirement/], ['HSA', /\bhsa\b|health savings/], ['529', /\b529\b/], ['Retirement plan', /retirement (?:savings )?plan|savings plan|pension|\bafore\b/], ['Stock plan', /stock plan|\bespp\b/], ['Brokerage', /brokerage|individual|joint|\btod\b|investment account/]];
const RETIRES = /401|403|ira|retirement/i;
const TOTAL = /ending (?:account |market )?(?:value|balance)|total (?:account|portfolio|market) value|(?:your )?account value|market value of your account|vested balance|total holdings|valor (?:total|de la cartera)/;
/** Trades look like holdings too: a quantity, a price and an amount. */
const TRADE = /^\d{1,2}[/-]\d{1,2}\b|\b(?:bought|sold|reinvest\w*|dividend received|purchase of|contribution|exchange (?:in|out)|compra|venta)\b/;
const TICKER = /^[A-Z]{1,5}(?:[.\-/][A-Z]{1,2})?$/;
type Part = Holdings['funds'][number];

/** Cash, money market funds and what has no market symbol keep their value. */
function part(name: string, symbol: string | undefined, shares: number, price: number, amount: number): Part {
  const code = symbol?.replace(/\*+$/, '').replace('/', '.').toUpperCase(), moves = code && TICKER.test(code) && Math.abs(price - 1) > 1e-6;
  return { name: (name.replace(/\s+/g, ' ').replace(/^[^\p{L}\d]+|[\s$:*.-]+$/gu, '') || code || 'Fund').slice(0, 60), ...(moves ? { symbol: code } : {}), shares, price, amount };
}
/** The quantity, the price and the value of a line, when the first two make the third. */
function triple(text: string, priceFirst: boolean): { at: number; shares: number; price: number; amount: number } | null {
  const found = [...text.matchAll(/(?<![\w.,%(/-])\$?(\d[\d,]*(?:\.\d+)?)(?![\d,.]*[%/])(?=[a-z]?(?:\s|$))/g)].map((m) => ({ at: m.index, value: parseAmount(m[1]!) ?? 0, digits: m[1]!.split('.')[1]?.length ?? 0, money: m[0].startsWith('$') }));
  // A name can have a number too, such as "500 INDEX" or "TARGET 2050". Only amounts with cents or a $ sign go before the quantity.
  const starts = (i: number): number => { while (i > 0 && (found[i - 1]!.digits || found[i - 1]!.money) && !/[a-z]{2}/i.test(text.slice(found[i - 1]!.at, found[i]!.at))) i--; return found[i]!.at; };
  for (let v = found.length - 1; v >= 2; v--) {
    if (found[v]!.digits !== 2 || found[v]!.value < 0.01) continue;
    for (let j = v - 1; j >= 1; j--) for (let i = j - 1; i >= 0; i--) {
      const [a, b] = [found[i]!, found[j]!], off = 0.006 + (b.value * 10 ** -a.digits) / 2 * (a.digits ? 1 : 0) + (a.value * 10 ** -b.digits) / 2 * (b.digits ? 1 : 0);
      if (a.value && b.value && (a.digits || b.digits) && Math.abs(a.value * b.value - found[v]!.value) <= off) return { at: starts(i), shares: priceFirst ? b.value : a.value, price: priceFirst ? a.value : b.value, amount: found[v]!.value };
    }
  }
  return null;
}
const symbolIn = (text: string): string | undefined => /\(([A-Z]{1,5}(?:[./][A-Z]{1,2})?)\*{0,2}\)/.exec(text)?.[1];

type Group = { key: string; kind: string; funds: Part[]; totals: number[] };
function finish(groups: Group[], broker: string, mexico: boolean, day: { from?: string; through: string }): Statement[] {
  return groups.filter((g) => g.funds.length || g.totals.length).map((g) => {
    const sum = round2(g.funds.reduce((n, f) => n + f.amount, 0)), near = g.totals.find((t) => Math.abs(t - sum) <= Math.max(1, sum * 0.0005)), total = near ?? (Math.max(0, ...g.totals) || sum);
    // More in the lines than in the total: something was read twice, so only the total is used.
    const funds = sum > total + Math.max(1, total * 0.0005) ? [] : g.funds, rest = round2(total - funds.reduce((n, f) => n + f.amount, 0));
    const account = paper(`${mexico ? 'MX' : 'US'} - ${broker} ${g.kind} ${LAST(g.key)}`.replace(/\s+/g, ' ').trim(), mexico, 'bank');
    const holdings: Holdings = { name: account.name, currency: account.currency, retirement: RETIRES.test(g.kind), through: day.through, total, funds, rest: funds.length && rest > 1 ? rest : 0, checked: near !== undefined };
    return { account, parsed: empty(day.from, day.through, { holdings }) };
  });
}
const kindOf = (text: string): string => KINDS.find(([, words]) => words.test(normalize(text)))?.[0] ?? '';

/** A statement of a retirement plan or a brokerage account. */
export function readHoldings(lines: Line[]): Statement[] | null {
  const rows = lines.map((l) => l.text.trim()), plain = normalize(rows.join('\n'));
  if (!INVESTS.test(plain) || /credit limit|minimum payment due|limite de credito/.test(plain)) return null;
  const mexico = isSpanish(plain), groups = new Map<string, Group>(), day = dayOf(rows, mexico ? 'dmy' : 'mdy');
  let now: Group | null = null, priceFirst = false;
  const group = (key: string, near: string): Group => { const g = groups.get(key) ?? { key, kind: '', funds: [], totals: [] }; if (!g.kind || g.kind === 'Brokerage') g.kind = kindOf(near) || g.kind; groups.set(key, g); return g; };
  rows.forEach((text, i) => {
    const low = normalize(text), number = /account ?(?:number|no\.?|#):? ?#? ?([a-z]{0,2}\d[\d-]{4,}\d|[x*•]{2,}-?\d{3,4})/.exec(low)?.[1];
    if (number) now = group(LAST(number), [rows[i - 1], text, rows[i + 1]].join(' '));
    if (/price|precio/.test(low) && /quantity|shares|units|titulos/.test(low)) priceFirst = low.search(/price|precio/) < low.search(/quantity|shares|units|titulos/);
    if (TRADE.test(low)) return;
    const label = TOTAL.exec(low);
    if (label) { const t = amountOf([lines[i]!], TOTAL) ?? null, last = [...low.matchAll(/\$? ?(\d[\d,]*\.\d\d)(?!\d|%)/g)].at(-1)?.[1]; const g = now ?? group('', ''); for (const x of [t, last ? parseAmount(last) : null]) if (x) g.totals.push(x); return; }
    if (/^beginning/.test(low) || (/^(?:sub)?total/.test(low) && !/index|fund|etf|market|bond|stock|trust/.test(low))) return;
    const t = triple(text, priceFirst);
    if (!t) return;
    // The symbol can be on the line or two lines under it, when the name is long. The name can be above its numbers.
    const own = text.slice(0, t.at).trim(), next: string[] = [];
    for (const r of rows.slice(i + 1, i + 3)) { if (triple(r, priceFirst) || /\d\.\d\d/.test(r) || (/^total/i.test(r) && !symbolIn(r))) break; next.push(r); if (symbolIn(r)) break; }
    const symbol = symbolIn(text) ?? symbolIn(next.join(' ')), above = own.replace(/[^\p{L}]/gu, '').length < 3 ? rows[i - 1] ?? '' : '';
    const fund = part(`${above} ${own}`.replace(/\([A-Z./]{1,8}\*{0,2}\)/, ''), symbol ?? symbolIn(above) ?? (TICKER.test(own) && own.length > 1 ? own : undefined), t.shares, t.price, t.amount), g = now ?? group('', '');
    if (!g.funds.some((f) => f.amount === fund.amount && f.shares === fund.shares)) g.funds.push(fund); // Some statements list the largest ones twice.
  });
  const list = [...groups.values()];
  for (const g of list) g.kind ||= list.length === 1 ? kindOf(plain) || 'investments' : 'investments';
  const strong = /401 ?\(?k\)?|403 ?\(?b\)?|investment report|brokerage/.test(plain) && !/checking|withdrawals/.test(plain);
  if (!list.some((g) => g.funds.length) && !(strong && list.some((g) => g.totals.length))) return null;
  if (!day) throw new Unclear('this looks like an investment statement, but its date was not found. Upload a screenshot of the account that shows its balance');
  return finish(list, BROKERS.find(([, words]) => words.test(plain))?.[0] ?? '', mexico, day);
}

const MONTH = /(?:19|20)\d\d-\d\d-\d\d|[A-Z][a-z]{2}[-_ ]\d{1,2}[-_ ]20\d\d|\d{1,2}[-_]\d{1,2}[-_]20\d\d/;
/** The list of positions that a broker lets you download. `today` is its date when nothing in it says one. */
export function holdingsTable(rows: unknown[][], file: string, today: string): Statement[] | null {
  const cell = (r: unknown[], i: number | undefined): string => (i === undefined || i < 0 ? '' : String(r[i] ?? '').trim());
  for (let h = 0; h < Math.min(rows.length, 40); h++) {
    const cells = rows[h]!.map((c) => normalize(String(c ?? ''))), at = (re: RegExp) => cells.findIndex((c) => re.test(c));
    const symbol = at(/^(?:symbol|ticker)/), shares = at(/^(?:quantity|qty|shares|units)/), value = at(/^(?:current value|market value|mkt val|total value|value|ending value)/), price = at(/^(?:last price|current price|share price|price)/);
    if (symbol < 0 || shares < 0) continue;
    if (value < 0 || at(/^(?:run date|trade date|date|action|transaction type|activity)$/) >= 0) throw new Unclear('this is a list of trades, not of what the account has. Download its positions, and upload that');
    const number = at(/^account (?:number|no|#)/), title = at(/^account(?: name)?$/), about = at(/description|investment name|^name|security name/), groups = new Map<string, Group>();
    for (const r of rows.slice(h + 1)) {
      const amount = parseAmount(cell(r, value)), count = parseAmount(cell(r, shares)), code = cell(r, symbol), name = cell(r, about) || code;
      if (amount === null || amount <= 0 || !(code || name) || /^(?:grand |account )?totals?$/i.test(code) || (!code && /\btotal\b/i.test(name)) || /pending activity/i.test(code)) continue;
      const key = `${cell(r, number)}|${cell(r, title)}`, g = groups.get(key) ?? { key: cell(r, number), kind: kindOf(cell(r, title)) || cell(r, title).slice(0, 30), funds: [], totals: [] };
      groups.set(key, g);
      const cash = /cash|money market/i.test(name) || /\*\*$/.test(code), each = parseAmount(cell(r, price)) ?? (count ? amount / count : 1);
      g.funds.push(part(TICKER.test(code) ? name : name || code, code, count ?? amount, cash || !count ? 1 : each, amount));
    }
    const text = rows.map((r) => r.join(' ')), named = MONTH.exec(file)?.[0].replace(/[-_]/g, ' '), said = text.filter((t) => /download|as of/i.test(t)).flatMap((t) => datesIn(t, 'mdy')).at(-1) ?? (named ? datesIn(named, 'mdy')[0] : undefined), list = [...groups.values()];
    if (!list.length) return null;
    for (const g of list) g.kind ||= kindOf(text.slice(0, h).join(' ')) || 'investments';
    return finish(list, BROKERS.find(([, words]) => words.test(normalize(`${file.replace(/[_-]+/g, ' ')} ${text.join(' ')}`)))?.[0] ?? (/^portfolio[_ ]positions/i.test(file) ? 'Fidelity' : ''), false, { through: said && said <= today ? said : today });
  }
  return null;
}

/** The positions of an OFX or QFX download of an investment account. */
export function holdingsOfx(text: string, today: string): Statement[] | null {
  if (!/<INVSTMTRS>/i.test(text)) return null;
  const tag = (body: string, name: string) => body.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'))?.[1]?.trim() ?? '', symbols = new Map(text.split(/<SECINFO>/i).slice(1).map((b) => [tag(b, 'UNIQUEID'), { symbol: tag(b, 'TICKER'), name: tag(b, 'SECNAME').replace(/&amp;/g, '&') }]));
  const funds = text.split(/<INVPOS>/i).slice(1).flatMap((b) => { const amount = parseAmount(tag(b, 'MKTVAL')), info = symbols.get(tag(b, 'UNIQUEID')); return amount && amount > 0 ? [part(info?.name || info?.symbol || 'Fund', info?.symbol, parseAmount(tag(b, 'UNITS')) ?? 0, parseAmount(tag(b, 'UNITPRICE')) ?? 0, round2(amount))] : []; });
  const cash = parseAmount(tag(text, 'AVAILCASH')); if (cash && cash > 0) funds.push(part('Cash', undefined, cash, 1, round2(cash)));
  if (!funds.length) throw new Unclear('this file has trades, but not what the account has. Download its positions as CSV, and upload that');
  const day = /^\d{8}/.test(tag(text, 'DTASOF')) ? tag(text, 'DTASOF').slice(0, 8).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3') : today, kind = /<INV401K/i.test(text) ? '401(k)' : 'Brokerage';
  return finish([{ key: tag(text, 'ACCTID'), kind, funds, totals: [] }], tag(text, 'ORG') || BROKERS.find(([, w]) => w.test(normalize(tag(text, 'BROKERID'))))?.[0] || '', false, { through: day });
}
