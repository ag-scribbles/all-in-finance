// Finds the accounts and their balances in the text of a bank app's screenshot. It only proposes: the person confirms each amount.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Row } from '../src/ocr.ts';
import { sameNumber } from './activity.ts';

export type Choice = { amount: number; label: string };
/** `to` is where it goes: "bank", "debt:Gold card", "asset:House", or null when the person has to say. `key` is how the app remembers it. */
export type Found = { key: string; name: string; kind: Kind; mexico: boolean; amount: number | null; why: string; choices: Choice[]; to: string | null };
type Kind = 'bank' | 'card' | 'loan' | 'asset';
export type Place = { to: string; name: string; kind: Kind; account?: string };

const plain = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const MONEY = /(?<![\d.,])([-−–(]?\s?)(\$|MXN|USD|MX\$)?\s?([-−–]?)(\d{1,3}(?:[,\s]\d{3})+|\d+)([.,]\d{2})(?![\d%])(\))?/g;
const LAST4 = /(?:[.•·*…x]{2,}|ending in|ending|terminacion|termina en|\bno\.?|#|[-–(])\s*[.•·*…]*\s*(\d{3,5})\b(?![.,]\d)/;
const CARD = /credit card|\bcard\b|visa|mastercard|master card|tarjeta|credito\b|american express|\bamex\b|platinum|reward/, LOAN = /\bloan\b|mortgage|hipoteca|prestamo|infonavit|auto financ/;
const ASSET = /401 ?\(?k|\bira\b|brokerage|invest|inversion|retirement|retiro|\bafore\b|portfolio|portafolio/, BANK = /checking|savings|cuenta|nomina|ahorro|debit/;
const SKIP = /minim|statement balance|al corte|del corte|no generar|payment|pago|amount due|rewards? (balance|points)|cash ?back|puntos|points|interes|past due|pending|pendiente|scheduled|programad|deposit|spent|gast|today|\bhoy\b|gain|rendimiento/;
const LIMIT = /credit limit|limite|linea de credito|credit line/, FREE = /available credit|credito disponible|disponible para|available to spend/;
const READY = /available|disponible/, BALANCE = /balance|saldo|you owe|owed|deuda|adeudo|total value|market value|valor total|payoff/;
const SPANISH = /saldo|tarjeta|credito|cuenta|disponible|limite|pago|terminacion/;

type Role = 'limit' | 'free' | 'ready' | 'balance' | 'skip' | null;
const roleOf = (label: string): Role => (LIMIT.test(label) ? 'limit' : FREE.test(label) ? 'free' : SKIP.test(label) ? 'skip' : READY.test(label) ? 'ready' : BALANCE.test(label) ? 'balance' : null);
type Money = { amount: number; label: string; role: Role; height: number; header: boolean };

function moneyIn(text: string): { amounts: number[]; rest: string } {
  const amounts: number[] = [];
  const rest = text.replace(MONEY, (all, before: string, _sign, inner: string, whole: string, cents: string, _end, at: number) => {
    if (/[+]\s?\$?$/.test(text.slice(0, at)) || /^\s?%/.test(text.slice(at + all.length))) return ' '; // A change, not a balance.
    amounts.push((/[-−–(]/.test(before + inner) ? -1 : 1) * Number(whole.replace(/[,\s]/g, '') + cents.replace(',', '.')));
    return ' ';
  });
  return { amounts, rest: rest.replace(/\s+/g, ' ').replace(/^[^\p{L}\d]+|[^\p{L}\d)]+$/gu, '').trim() };
}

/** `beside`: the picture has a list of transactions too, so only amounts that the screen calls a balance count. */
export function findAccounts(rows: Row[], places: Place[], learned: Record<string, string> = {}, beside = false): Found[] {
  const lines = rows.map((r) => ({ ...r, ...moneyIn(r.text) })).map((r) => ({ ...r, label: plain(r.rest) }));
  const isHeader = (l: (typeof lines)[number]) => l.label.length > 3 && !roleOf(l.label) && (LAST4.test(l.label) || ((CARD.test(l.label) || LOAN.test(l.label) || ASSET.test(l.label) || BANK.test(l.label)) && !/s$/.test(l.label.split(' ').at(-1)!) || (BANK.test(l.label) && l.amounts.length > 0)));
  const blocks: { title: string[]; money: Money[] }[] = [{ title: [], money: [] }];
  lines.forEach((l, i) => {
    const header = isHeader(l);
    if (header) { const last = blocks.at(-1)!; if (last.money.length || !last.title.length || blocks.length === 1) blocks.push({ title: [l.rest], money: [] }); else last.title.push(l.rest); }
    else if (blocks.length === 1 && !l.amounts.length && l.label.length > 3 && !roleOf(l.label)) blocks[0]!.title.push(l.rest);
    for (const amount of l.amounts) {
      let label = l.rest;
      if (l.label.length < 3) { // The words are above or below the amount.
        const near = [lines[i - 1], lines[i + 1]].filter((x) => x && !x.amounts.length && roleOf(x.label)).map((x) => ({ rest: x!.rest, gap: Math.max(x!.top - l.bottom, l.top - x!.bottom) })).filter((x) => x.gap < (l.bottom - l.top) * 2).sort((a, b) => a.gap - b.gap);
        label = near[0]?.rest ?? '';
      }
      blocks.at(-1)!.money.push({ amount, label, role: header ? 'balance' : roleOf(plain(label)), height: l.bottom - l.top, header });
    }
  });

  const all = plain(rows.map((r) => r.text).join(' ')), top = plain(rows.slice(0, 6).map((r) => r.text).join(' ')), mexico = SPANISH.test(all);
  const found = blocks.flatMap((b, i): Found[] => {
    const title = b.title.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim(), text = plain(title).replace(/estados? de cuenta/g, '');
    const by = (role: Role) => b.money.find((m) => m.role === role), limit = by('limit'), free = by('free') ?? (limit ? by('ready') : undefined), balance = by('balance'), ready = by('ready');
    const kind: Kind = limit || free ? 'card' : ASSET.test(text) ? 'asset' : LOAN.test(text) ? 'loan' : BANK.test(text) ? 'bank' : CARD.test(text) ? 'card' : 'bank';
    const big = b.money.filter((m) => m.role === null && !m.label).sort((x, y) => y.height - x.height)[0];
    let pick: Choice | undefined, why = '';
    // Mexican cards show only the open period as the balance, so what is owed is the limit minus what is left of it.
    if (kind === 'card' && limit && free && (mexico || !balance) && limit.amount >= free.amount) { pick = { amount: Math.round((limit.amount - free.amount) * 100) / 100, label: 'Credit limit minus available credit' }; }
    else { const m = kind === 'bank' ? ready ?? balance ?? big : balance ?? big ?? (kind === 'card' ? undefined : ready); if (m) pick = { amount: m.amount, label: m.header || !m.label ? 'The amount of the account' : m.label }; }
    if (!pick && !b.money.some((m) => m.role)) return [];
    if (beside && !balance && !(limit && free)) return [];
    if (pick) why = pick.label;
    const choices = [...(pick ? [pick] : []), ...b.money.filter((m) => m.role && m.amount !== pick?.amount).map((m) => ({ amount: m.amount, label: m.label || 'Another amount' }))].slice(0, 8);
    const last4 = LAST4.exec(text)?.[1], key = last4 ?? (text.replace(/[^a-z0-9 ]/g, '').slice(0, 40) || (i ? '' : 'screen'));
    const to = goesTo(kind, last4, `${text} ${b === blocks[0] || blocks.length === 2 ? top : ''}`, places, key ? learned[key] : undefined, !BANK.test(text) && !by('ready'));
    if (!pick && !to) return []; // Nothing to go by.
    return [{ key, name: title || 'This screenshot', kind, mexico, amount: pick?.amount ?? null, why, choices, to }];
  });
  // What comes before the first account is the total of them all, unless there is nothing else.
  const real = blocks[0]!.money.length && found.length > 1 && found[0]!.name === (blocks[0]!.title.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim() || 'This screenshot') ? found.slice(1) : found;
  return real.slice(0, 12);
}

/** Where a balance can go: the money in the bank, each debt, and what the person owns. */
export function placesOf(state: { debts: { name: string; kind: string }[]; assets: { row: number; name: string }[] }, cards: { debt: string; account?: string | null }[]): Place[] {
  return [{ to: 'bank', name: '', kind: 'bank' }, ...state.debts.map((d): Place => ({ to: `debt:${d.name}`, name: d.name, kind: d.kind === 'Card' ? 'card' : 'loan', account: cards.find((c) => c.debt === d.name)?.account ?? undefined })), ...state.assets.filter((a) => a.row > 5).map((a): Place => ({ to: `asset:${a.name}`, name: a.name, kind: 'asset' }))];
}

const COMMON = new Set(['card', 'credit', 'loan', 'bank', 'account', 'the', 'tarjeta', 'credito', 'banco', 'mexico']);
const wordsOf = (t: string): string[] => plain(t).replace(/401 ?\(?k\)?/, 'k401').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !COMMON.has(w) && !/^\d+$/.test(w));
function goesTo(kind: Kind, last4: string | undefined, text: string, places: Place[], before: string | undefined, unsure = false): string | null {
  if (before && places.some((p) => p.to === before)) return before;
  const numbered = last4 && places.find((p) => sameNumber(last4, p.account ?? '') || sameNumber(last4, p.name));
  if (numbered) return numbered.to;
  if (kind === 'bank') return unsure ? null : 'bank'; // An amount alone can be anything, such as a plan of payments.
  // A card with another number is another card, however alike the names are.
  const other = (p: Place) => last4 && last4.length > 3 && /\d{4}(?!.*\d{4})/.test(p.account ?? '');
  const same = places.filter((p) => p.kind === kind && !other(p)), score = (p: Place) => new Set([...wordsOf(p.name), ...wordsOf(p.account ?? '')].filter((w) => text.replace(/401 ?\(?k\)?/, 'k401').includes(w))).size;
  const best = same.map((p) => ({ p, score: score(p) })).sort((a, b) => b.score - a.score);
  if (best[0]?.score && best[0].score > (best[1]?.score ?? 0)) return best[0].p.to;
  return null;
}

// ---------- which account is which, as the person said before
const fileOf = (root: string): string => join(root, 'data', 'screenshots.json');
export const learnedScreens = (root: string): Record<string, string> => (existsSync(fileOf(root)) ? (JSON.parse(readFileSync(fileOf(root), 'utf8')) as Record<string, string>) : {});
export function learnScreens(root: string, said: { key: string; to: string }[]): void {
  const next = { ...learnedScreens(root) };
  for (const x of said) if (typeof x.key === 'string' && x.key && x.key !== 'screen' && typeof x.to === 'string') next[x.key.slice(0, 40)] = x.to.slice(0, 120);
  mkdirSync(dirname(fileOf(root)), { recursive: true });
  writeFileSync(fileOf(root), JSON.stringify(Object.fromEntries(Object.entries(next).slice(-100)), null, 1));
}
