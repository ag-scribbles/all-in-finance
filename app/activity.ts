// Reads the list of transactions in a bank app's screenshot, like a statement, and works out which account it belongs to.
import type { Row, Word } from '../src/ocr.ts';
import { accountFromFolder } from '../src/config.ts';
import { classify, type KnownTransaction, type Rules } from '../src/classify.ts';
import { LOOSE } from '../src/stores.ts';
import type { Account, Transaction } from '../src/types.ts';
import { type Item, type Line, pairs } from './match.ts';

/** An entry as the screen has it, with the day as the workbook counts it. */
export const knownFrom = (entries: (Omit<Item, 'day'> & { date: string | null })[]): Known[] => entries.flatMap((e) => (e.date ? [{ ...e, day: serial(e.date) }] : []));

/** One transaction as the screen shows it. The sign is what the bank printed, which does not mean the same in every app.
 * `about`: the day is above the picture, so it is that day or a little later. */
export type Seen = { date: string; what: string; amount: number; sign: '' | '+' | '-'; about?: true };
/** What one picture says. */
export type Shot = { items: Seen[]; title: string; numbers: string[]; card: boolean; mexico: boolean };

const plain = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const MONTHS: Record<string, number> = Object.fromEntries('jan ene,feb,mar,apr abr,may,jun,jul,aug ago,sep set,oct,nov,dec dic'.split(',').flatMap((names, i) => names.split(' ').map((m) => [m, i + 1])));
const MONTH = '(jan|ene|feb|mar|apr|abr|may|jun|jul|aug|ago|sep|set|oct|nov|dec|dic)[a-z]*\\.?';
const DATES: [RegExp, (m: RegExpExecArray) => [string | undefined, number, number]][] = [
  [new RegExp(`${MONTH} (\\d{1,2})(?:st|nd|rd|th)?(?:,? (20\\d\\d))?(?!\\d)`), (m) => [m[3], MONTHS[m[1]!]!, Number(m[2])]],
  [new RegExp(`(?<!\\d)(\\d{1,2})(?: de)?[ /-]${MONTH}(?:(?: de(?:l)?)?[ ,/-]*(20\\d\\d))?(?!\\d)`), (m) => [m[3], MONTHS[m[2]!]!, Number(m[1])]],
];
const NUMERIC = /(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](20\d\d|\d\d)(?!\d)/;

/** A row that is a date and hardly anything else. */
export function dateIn(text: string, today: string, mexico: boolean): string | null {
  const t = plain(text), back = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  if (/^\W*(today|hoy)\W*$/.test(t)) return today;
  if (/^\W*(yesterday|ayer)\W*$/.test(t)) return back(1);
  const make = (all: string, year: string | undefined, month: number, day: number): string | null => {
    // Other words mean that it is a sentence with a date in it, such as "Payment due Mar 3".
    if (t.replace(all, '').replace(/\b(mon|tue|wed|thu|fri|sat|sun|lun|mar|mie|jue|vie|sab|dom)[a-z]*\b/g, '').replace(/\d{1,2}:\d\d ?(am|pm|h)?/g, '').replace(/[^a-z]/g, '').length > 2) return null;
    const iso = (y: number) => `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, real = (d: string) => !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
    let date = iso(year ? Number(year.length === 2 ? `20${year}` : year) : Number(today.slice(0, 4)));
    if (!year && date > back(-7)) date = iso(Number(today.slice(0, 4)) - 1); // Without a year, it is the last time that day came.
    return real(date) && date <= back(-7) ? date : null;
  };
  for (const [re, parts] of DATES) { const m = re.exec(t); if (m) return make(m[0], ...parts(m)); }
  const m = NUMERIC.exec(t);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])], dayFirst = a > 12 || (mexico && b <= 12);
  return make(m[0], m[3], dayFirst ? b : a, dayFirst ? a : b);
}

const AMOUNT = /^([-−–+(]?)\s?(?:MXN|USD|MX)?\s?\$?\s?([-−–+]?)\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\)?-?$/;
function amountOf(words: Word[]): { amount: number; sign: Seen['sign']; first: number } | null {
  // The bank writes it at the end of the row, sometimes with a space after the sign, and an arrow or a dot after it.
  const list = words.filter((w) => /[\d$]/.test(w.text) || /^[-−–+]$/.test(w.text));
  for (let end = list.length; end > 0; end--) for (const size of [3, 2, 1]) {
    const part = list.slice(Math.max(0, end - size), end), m = part.length === size ? AMOUNT.exec(part.map((w) => w.text).join('')) : null;
    if (m && (part.some((w) => w.text.includes('$')) || /[-+−–]/.test(m[1]! + m[2]!) || size === 1)) return { amount: Number(m[3]!.replace(/,/g, '') + '.' + m[4]), sign: /[-−–(]/.test(m[1]! + m[2]!) ? '-' : /\+/.test(m[1]! + m[2]!) ? '+' : '', first: words.indexOf(part[0]!) };
  }
  return null;
}

const NOT_ITEM = /^(\W*)(pending|pendientes?|total|saldo|balance|available|disponible|current|present|credito|limite|linea|credit limit|pago (minimo|para no)|minim|transacciones|recent|statement|posted)\b/;
const TAGS = /eligible|plan details|pay over time|movimiento|pending$|pendiente$/i;
const ACTIVITY = /transactions?|movimientos|transacciones|activity|actividad|recent purchases|compras/;
const LAST = /(?:[.•·*…\-–~«]+|x{2,}|ending in|terminacion[a-z ]*\D{0,3})\s?\(?(\d{3,5})(?!\d|[.,]\d)/g;
const upper = (t: string): boolean => { const l = t.replace(/[^\p{L}]/gu, ''); return l.length > 1 && l === l.toUpperCase(); };

/** `rest` are the rows that are not transactions, where the balances can be. */
export function readActivity(rows: Row[], today: string): { shot: Shot; rest: Row[] } {
  const text = plain(rows.map((r) => r.text).join('\n')), mexico = /\b(saldo|tarjeta|movimientos?|transacciones|credito|pago|terminacion|abono|disponible|(\d{1,2} (ene|abr|ago|dic)))\b/.test(text);
  const lines = rows.map((r) => ({ ...r, date: dateIn(r.text, today, mexico), money: null as ReturnType<typeof amountOf>, used: false }));
  for (const l of lines) if (!l.date) l.money = amountOf(l.words);
  const right = Math.max(0, ...rows.flatMap((r) => r.words.map((w) => w.right))), solid = (l: (typeof lines)[number]) => l.text.replace(/[^\p{L}\d]/gu, '').length > 2;
  // A date under a transaction is close to it. A date that starts a group is not.
  const real = lines.filter((l) => l.date || l.money || solid(l));
  const below = new Set(lines.filter((l) => l.date).filter((l) => {
    const i = real.indexOf(l), up = i > 0 ? l.top - real[i - 1]!.bottom : Infinity, down = i < real.length - 1 ? real[i + 1]!.top - l.bottom : Infinity;
    return up < (l.bottom - l.top) * 1.8 && (up < 0.6 * down || down === Infinity) && !real[i - 1]!.date;
  }));

  const found: { line: number; date: string; about: boolean; money: NonNullable<ReturnType<typeof amountOf>> }[] = [];
  let group: string | null = null;
  lines.forEach((l, i) => {
    if (l.date && !below.has(l)) group = l.date;
    if (!l.money || l.words.at(-1)!.right < right * 0.55) return;
    const height = l.bottom - l.top, under = lines.slice(i + 1).find((x) => x.date || x.money), own = under && below.has(under) && under.top - l.bottom < height * 4 ? under.date : null;
    const label = plain(l.words.slice(0, l.money.first).map((w) => w.text).join(' '));
    if (!own && NOT_ITEM.test(label)) return;
    // The list is cut above this one, so its day is not there. It is not before the next day that is.
    const later = own || group ? null : lines.slice(i + 1).find((x) => x.date && !below.has(x))?.date ?? null, date = own ?? group ?? (label ? later : null);
    if (date) found.push({ line: i, date, about: !own && !group, money: l.money });
  });
  // The names start at the same place. What is to the left of it is a logo.
  const starts = found.flatMap(({ line }) => [line - 1, line, line + 1]).flatMap((i) => (!lines[i] || lines[i]!.date ? [] : lines[i]!.words.filter((w) => /\p{L}{3}/u.test(w.text)).map((w) => w.left)));
  const best = starts.map((x) => ({ x, n: starts.filter((y) => Math.abs(x - y) <= 10).length })).sort((a, b) => b.n - a.n || a.x - b.x)[0], left = best && best.n > 1 ? best.x - 12 : 0;
  const nameOf = (i: number, before = Infinity) => (lines[i]?.words ?? []).slice(0, before).filter((w) => w.left >= left && /[\p{L}\d&]/u.test(w.text) && !/^[>»›]$/.test(w.text)).map((w) => w.text).join(' ').trim();
  const taken = new Set(found.map((f) => f.line)), items: Seen[] = [];
  for (const f of found) {
    const l = lines[f.line]!, height = Math.min(l.bottom - l.top, 60), free = (i: number) => lines[i] && !lines[i]!.date && !lines[i]!.money && !taken.has(i) && !lines[i]!.used;
    const parts = [nameOf(f.line, f.money.first)], loud = !parts[0] || upper(parts[0]);
    const joins = (i: number, gap: number) => free(i) && gap <= height * 0.95 && nameOf(i) && !TAGS.test(nameOf(i)) && (loud ? upper(nameOf(i)) : !parts[0]);
    if (joins(f.line - 1, l.top - (lines[f.line - 1]?.bottom ?? 0))) { parts.unshift(nameOf(f.line - 1)); lines[f.line - 1]!.used = true; }
    // Logos make rows of their own between the two halves of a name.
    for (let i = f.line + 1; i <= f.line + 2 && lines[i]; i++) if (joins(i, lines[i]!.top - l.bottom)) { parts.push(nameOf(i)); lines[i]!.used = true; break; }
    const what = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(/^[^\p{L}\d]+|[^\p{L}\d)]+$/gu, '').slice(0, 80);
    if (!/\p{L}{2}/u.test(what)) continue; // An amount alone is the balance after the transaction above.
    items.push({ date: f.date, what, amount: f.money.amount, sign: f.money.sign, ...(f.about ? { about: true as const } : {}) });
  }
  const clock = (i: number) => i < 2 && /^\W*\d{1,2}:\d\d(?!\d)/.test(rows[i]!.text) && !lines[i]!.money; // The top of the phone's screen.
  const outside = lines.filter((l, i) => !clock(i) && !taken.has(i) && !l.used && !l.date), first = found[0]?.line ?? lines.length;
  const title = outside.filter((l) => lines.indexOf(l) < Math.max(first, 8)).map((l) => l.text).join(' ').slice(0, 400);
  const numbers = [...new Set(outside.flatMap((l) => [...plain(l.text).matchAll(LAST)].map((m) => m[1]!)).filter((n) => !/^(19|20)\d\d$/.test(n)))];
  const enough = items.length > 1 || (items.length === 1 && ACTIVITY.test(text));
  const shot: Shot = { items: enough ? items : [], title, numbers, mexico, card: /tarjeta|credit card|credito|\btdc\b|visa|payment thank|gracias por su pago|su abono/.test(text) };
  return { shot, rest: rows.filter((_, i) => !clock(i) && (!enough || (!taken.has(i) && !lines[i]!.used))) };
}

// ---------- whose account it is
export type Known = Item;
type Place = { name: string; account: Account };
export const accountsFrom = (names: string[]): Place[] => names.flatMap((name) => { try { return [{ name, account: accountFromFolder(name) }]; } catch { return []; } }); // "Cash" is not an account of a bank.
/** Some apps show three or five digits of the number, and statements four. */
export const sameNumber = (shown: string, name: string): boolean => [...name.matchAll(/(?<!\d)\d{4}(?!\d)/g)].some(([own]) => shown.endsWith(own) || (shown.length === 3 && own.endsWith(shown)));
const wordsIn = (t: string): string[] => [...new Set(plain(t).split(/[^a-z]+/).filter((w) => w.length > 3))];
const GENERIC = new Set(['card', 'credit', 'account', 'bank', 'tarjeta', 'checking', 'savings', 'charge', 'debit', 'mexico', 'debito', 'credito', 'cuenta']);
const near = (a: string, b: number): number => Math.abs(Math.round(Date.parse(`${a}T00:00:00Z`) / 864e5) + 25569 - b);

export type Owner = { account: string | null; sure: boolean; why: string };
export function ownerOf(shot: Shot, places: Place[], entries: Known[], learned: Record<string, string>): Owner {
  const none = { account: null, sure: false, why: '' };
  for (const n of shot.numbers) {
    const told = learned[`account:${n}`];
    if (told && places.some((p) => p.name === told)) return { account: told, sure: true, why: `You told the app that ${n} is this one.` };
    const same = places.filter((p) => sameNumber(n, p.name));
    if (same.length === 1) return { account: same[0]!.name, sure: true, why: `The picture shows its number, ${n}.` };
  }
  // The same payments are on the statements of one account.
  const score = places.map((p) => { const own = entries.filter((e) => e.account === p.name), used = new Set<Known>(); let hits = 0; for (const i of shot.items) { const e = own.find((x) => !used.has(x) && Math.abs(x.amount - i.amount) < 0.005 && near(i.date, x.day) <= 4); if (e) { used.add(e); hits++; } } return { p, hits }; }).sort((a, b) => b.hits - a.hits);
  const top = score[0], next = score[1]?.hits ?? 0;
  if (top && top.hits >= 2 && top.hits >= next * 2) return { account: top.p.name, sure: true, why: `${top.hits} of these payments are on it already.` };
  // Its name on the screen. A word that several accounts share, such as the bank, says less.
  const seen = new Set(wordsIn(shot.title)), full = shot.numbers.filter((n) => n.length > 3);
  // An account with another number is another account, however alike the names are.
  const money = places.filter((p) => (p.account.currency === 'MXN') === shot.mexico && !(full.length && /(?<!\d)\d{4}(?!\d)/.test(p.name)));
  const named = money.map((p) => ({ p, n: wordsIn(p.name).filter((w) => !GENERIC.has(w) && seen.has(w)).reduce((sum, w) => sum + (places.filter((q) => wordsIn(q.name).includes(w)).length === 1 ? 1 : 0.4), 0) + (shot.card && p.account.type === 'credit' ? 0.2 : 0) })).sort((a, b) => b.n - a.n);
  if (named[0] && named[0].n >= 1 && named[0].n > (named[1]?.n ?? 0) + 0.1) return { account: named[0].p.name, sure: true, why: 'Its name is in the picture.' };
  if (top?.hits && top.hits > next && money.includes(top.p)) return { account: top.p.name, sure: false, why: 'One of these payments is on it already.' };
  if (named[0] && named[0].n >= 0.4 && named[0].n > (named[1]?.n ?? 0) + 0.1) return { account: named[0].p.name, sure: false, why: 'The name of the bank is in the picture.' };
  // Where these stores were paid before.
  const first = (t: string) => wordsIn(t).find((w) => !['payment', 'pago', 'services', 'digital', 'store', 'tienda'].includes(w)), votes: string[] = [];
  for (const i of shot.items) {
    const w = first(i.what), like = w ? entries.filter((e) => money.some((p) => p.name === e.account) && first(e.what) === w) : [], names = [...new Set(like.map((e) => e.account))];
    const most = names.map((name) => ({ name, n: like.filter((e) => e.account === name).length })).sort((a, b) => b.n - a.n)[0];
    if (most && most.n >= like.length * 0.7) votes.push(most.name);
  }
  const best = [...new Set(votes)].map((name) => ({ name, n: votes.filter((v) => v === name).length })).sort((a, b) => b.n - a.n)[0];
  if (best && best.n >= 2 && best.n >= votes.length * 0.7) return { account: best.name, sure: false, why: 'You usually pay these stores with it.' };
  return none;
}

// ---------- the lines, ready to save
export type NewLine = { date: string; what: string; type: string; category: string; amount: number; currency: string };
export type Group = Owner & { shots: number[]; lines: (NewLine & { state: 'new' | 'known' | 'maybe'; like?: string; about?: true; fills?: number })[] };
type Context = { today: string; accounts: string[]; entries: Known[]; learned: Record<string, string>; rules: Rules; owner?: string; known?: KnownTransaction[]; fx: number; mine?: (what: string) => string | null };

const PAYMENT = /payment thank|thank you|autopay|gracias|su pago|su abono|pago tdc|pago.*tarjeta|pago recibido/;
/** Money out is negative, as in the statements. On a card the plain numbers are purchases, and any sign marks money that came back. */
function signed(i: Seen, account: Account, minus: boolean): number {
  const t = plain(i.what);
  if (account.type === 'credit') return i.sign || PAYMENT.test(t) ? i.amount : -i.amount;
  if (i.sign) return i.sign === '-' ? -i.amount : i.amount;
  return minus || /payroll|deposit|nomina|deposito|zelle from|recibid|refund|interest paid/.test(t) ? i.amount : -i.amount;
}
const serial = (date: string): number => Math.round(Date.parse(`${date}T00:00:00Z`) / 864e5) + 25569;

/** The category this store has in the entries, which the person may have corrected. */
function usualCategory(line: { what: string; type: string }, entries: Known[]): string | undefined {
  const first = wordsIn(line.what).find((w) => !['payment', 'pago', 'foreign', 'transaction', 'tarjeta', 'tienda', 'store', 'restaurant', 'servicio'].includes(w));
  if (!first || line.type !== 'Spending') return undefined;
  const count = new Map<string, number>();
  for (const e of entries) if (e.type === line.type && e.category !== 'Other' && wordsIn(e.what)[0] === first) count.set(e.category, (count.get(e.category) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The numbers on the pictures belong to the accounts that the person chose. */
export const learnedOwners = (shots: Shot[], said: (string | null)[]): { key: string; to: string }[] => shots.flatMap((s, i) => (said[i] ? s.numbers.slice(0, 1).map((n) => ({ key: `account:${n}`, to: said[i]! })) : []));

/** Puts the pictures of one account together, and says which lines the app has already. `said` is what the person chose for a picture. */
export function gather(shots: Shot[], said: (string | null)[], c: Context): Group[] {
  const places = accountsFrom(c.accounts), key = (i: Seen) => `${i.date}|${i.amount}|${i.sign}|${wordsIn(i.what)[0] ?? ''}`;
  const owners = shots.map((s, i): Owner => (said[i] === '' ? { account: null, sure: true, why: 'You chose no account.' } : said[i] && places.some((p) => p.name === said[i]) ? { account: said[i]!, sure: true, why: 'You chose it.' } : ownerOf(s, places, c.entries, c.learned)));
  // Pictures of one long list repeat a line or two, so the account of one says the account of the other.
  for (let again = true; again;) {
    again = false;
    shots.forEach((s, i) => { if (owners[i]!.sure || !s.items.length) return; const j = shots.findIndex((x, k) => owners[k]!.sure && owners[k]!.account && x.items.some((a) => s.items.some((b) => key(a) === key(b)))); if (j >= 0) { owners[i] = { account: owners[j]!.account, sure: true, why: 'It continues another picture.' }; again = true; } });
  }
  // One that is not sure stays apart, so the person is asked about it.
  const groups = new Map<string, Group>();
  shots.forEach((s, i) => { if (!s.items.length) return; const o = owners[i]!, id = o.sure && o.account ? o.account : `?${i}`, g = groups.get(id); if (g) g.shots.push(i); else groups.set(id, { ...o, shots: [i], lines: [] }); });
  for (const g of groups.values()) {
    const all = g.shots.map((i) => shots[i]!.items), items: Seen[] = [];
    // A line in two pictures is one line. Twice in the same picture is two.
    for (const list of all) { const have = new Map<string, number>(); for (const i of items) have.set(key(i), (have.get(key(i)) ?? 0) + 1); for (const i of list) { const n = have.get(key(i)) ?? 0; if (n) have.set(key(i), n - 1); else items.push(i); } }
    // The same line with its day in another picture is better.
    for (const i of items.filter((x) => x.about)) if (items.some((x) => !x.about && x.amount === i.amount && x.sign === i.sign && wordsIn(x.what)[0] === wordsIn(i.what)[0] && x.date >= i.date && near(x.date, serial(i.date)) <= 7)) items.splice(items.indexOf(i), 1);
    items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const account = places.find((p) => p.name === g.account)?.account ?? { ...accountFromFolder(shots[g.shots[0]!]!.mexico ? 'MX - card' : 'US - card') }, minus = items.some((i) => i.sign === '-');
    const lines = items.map((i): Transaction => { const amount = signed(i, account, minus), usd = account.currency === 'MXN' ? amount / c.fx : amount; return { date: i.date, description: i.what, amount, account: account.name, currency: account.currency, file: '', kind: 'expense', category: '', usd, mxn: usd * c.fx, ...(account.type === 'credit' && amount > 0 && PAYMENT.test(plain(i.what)) ? { tag: 'payment' as const } : {}) }; });
    classify(lines, [account], c.rules, c.owner, c.known);
    const made = lines.map((t, row) => ({ about: !!items[row]!.about, row, day: serial(t.date), date: t.date, what: items[row]!.what, amount: Math.abs(t.amount), currency: t.currency as string, usd: Math.abs(t.usd!), account: g.account ?? '', category: t.category, type: t.kind === 'earning' ? 'Income' : t.kind !== 'expense' ? 'Not counted' : t.amount > 0 ? 'Money back' : /^(Mortgage|Car payment|Loan payment)/.test(t.category) ? 'Loan payment' : 'Spending' }));
    for (const m of made) if (LOOSE.has(m.category)) m.category = c.mine?.(m.what) ?? (m.category === 'Other' ? usualCategory(m, c.entries) : undefined) ?? m.category;
    const there = c.entries.map((e): Line => ({ ...e, id: String(e.row) })), sure = pairs(made, there, new Set(), (f) => f.certain), left = made.filter((m) => !sure.some((p) => p.typed === m));
    // The same amount on another account, or a few days apart, may be the same payment.
    const maybe = pairs(left, there.filter((e) => !sure.some((p) => p.line === e)), new Set(), (f) => /same/.test(f.why));
    g.lines = made.map((m) => { const twin = sure.find((p) => p.typed === m)?.line, like = maybe.find((p) => p.typed === m)?.line; return { date: m.date, ...(m.about ? { about: true as const } : {}), what: m.what, type: m.type, category: m.category, amount: m.amount, currency: m.currency, state: twin ? 'known' : like ? 'maybe' : 'new', ...(twin && !twin.account && g.account ? { fills: twin.row } : {}), ...(like ? { like: [like.what, like.account].filter(Boolean).join(', ') } : {}) }; });
  }
  return [...groups.values()];
}
