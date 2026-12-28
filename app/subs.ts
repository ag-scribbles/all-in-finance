// Finds the subscriptions in the entries: what charges, on which card, when it charges next, and how to cancel it.
import { hasWord, type CanceledCharge } from '../src/classify.ts';
import { monthsLater } from '../src/text.ts';

export type SubEvery = 'week' | 'month' | 'year';
/** What the person said about one. `ended` is the last day it may charge, and `no` that it is not a subscription. */
export type SubNote = { name?: string; every?: SubEvery; ended?: string; no?: true };
type Entry = { row: number; date: string | null; what: string; type: string; category: string; account: string; amount: number; currency: string; usd: number; from: string };
type Service = { name: string; match: string[]; link?: string; how?: string; shared?: true; sells?: true };
export type Sub = {
  /** Seen once at a company that also sells games, so it may be one purchase. */
  maybe: boolean;
  key: string; name: string; service: string; shared: boolean; account: string; amount: number; currency: string; usd: number; monthly: number; every: SubEvery; guessed: boolean;
  charges: { row: number; date: string; amount: number; what: string }[]; next: string; state: 'active' | 'ending' | 'canceled' | 'stopped'; ended: string | null; again: string | null; how: string | null; link: string | null;
};

const APPLE = 'On your iPhone open Settings, press your name, then Subscriptions. Pick it and press Cancel Subscription. The receipt that Apple emails says which app a charge is for.';
/** Links go to the help page of each company. The first one that matches wins. */
const SERVICES: Service[] = [
  { name: 'Apple', match: ['apple.com/bill', 'apple com bill', 'apple services', 'apple digital services', 'itunes'], shared: true, link: 'https://support.apple.com/en-us/118428', how: APPLE },
  { name: 'YouTube TV', match: ['youtube tv', 'youtubetv', 'google *youtubetv', 'google youtube tv'], link: 'https://support.google.com/youtubetv/answer/7129668' },
  { name: 'YouTube Premium', match: ['youtube premium', 'youtubepremium', 'youtube music'], link: 'https://support.google.com/youtube/answer/6308278' },
  { name: 'Prime Video', match: ['prime video', 'primevideo'], link: 'https://www.aboutamazon.com/news/retail/how-to-cancel-amazon-prime-membership', how: 'A channel inside Prime Video is canceled in the Prime Video settings, under your subscriptions, and not with Prime.' },
  { name: 'Amazon Prime', match: ['amazon prime', 'prime membership', 'amazon mx*amazon retail', 'amzn prime'], link: 'https://www.aboutamazon.com/news/retail/how-to-cancel-amazon-prime-membership' },
  { name: 'Spotify', match: ['spotify', 'ebw*spotify'], link: 'https://support.spotify.com/article/cancel-premium/' },
  { name: 'Nintendo', match: ['nintendo'], sells: true, link: 'https://en-americas-support.nintendo.com/app/answers/detail/a_id/41196' },
  { name: 'PlayStation', match: ['playstation'], sells: true }, { name: 'Xbox', match: ['xbox'], sells: true },
  ...['Netflix', 'Hulu', 'Disney Plus', 'HBO Max', 'Paramount', 'Peacock', 'Crunchyroll', 'ViX', 'Audible', 'Kindle Unlimited', 'Sirius XM', 'Adobe', 'Dropbox', 'Canva', 'Notion', 'Evernote', 'Grammarly', 'NordVPN', 'ExpressVPN', '1Password', 'GitHub', 'Microsoft 365', 'Duolingo', 'LinkedIn', 'Tinder', 'Bumble', 'Strava', 'Peloton', 'Calm', 'Headspace', 'New York Times', 'Wall Street Journal', 'Washington Post', 'The Athletic', 'Patreon', 'Substack', 'Uber One', 'DashPass', 'Walmart Plus', 'Rappi Prime', 'Planet Fitness', '24 Hour Fitness', 'LA Fitness', 'Smart Fit', 'Sling TV', 'Fubo', 'DirecTV Stream', 'Mercado Libre Meli', 'Whoop', 'Blink', 'Google One', 'Midjourney', 'Perplexity'].map((name): Service => ({ name, match: [name] })),
  { name: 'Disney Plus', match: ['disneyplus', 'disney+'] }, { name: 'HBO Max', match: ['hbomax', 'help.hbomax'] }, { name: 'Ring', match: ['ring basic', 'ring yearly', 'ring plan', 'ring standard'] },
  { name: 'ChatGPT', match: ['openai', 'chatgpt'] }, { name: 'Claude', match: ['claude.ai', 'claude', 'anthropic'] },
  { name: 'Google Play', match: ['google play', 'google *play', 'google *', 'google storage'], shared: true, how: 'Open the Play Store on your Android phone, press your picture, then Payments and subscriptions.' },
];

const days = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const plus = (date: string, n: number): string => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
const after = (date: string, every: SubEvery, times: number): string => (every === 'week' ? plus(date, 7 * times) : monthsLater(date, every === 'year' ? 12 * times : times));
/** The name of a store, without codes, places and card words. */
export function storeName(what: string): string {
  const text = what.replace(/\(.*?\)/g, ' ').replace(/^(recurring )?card purchase( with pin)?( \d\d\/\d\d)?/i, ' ').replace(/ card \d{4}$/i, ' ').replace(/^ *[a-z]{2,4}\s?\*/i, ' ').replace(/https?:.*$/i, ' ')
    .trim().replace(/(\p{L}{4,})\d+\b/gu, '$1').replace(/(?!^\d{1,2} )(?<!\S)\S*\d\S*/g, ' ').replace(/[^\p{L}\d&+'. ]/gu, ' ').trim();
  return (text || what).split(/\s+/).slice(0, 3).join(' ').toLowerCase().replace(/(^| )\p{L}/gu, (c) => c.toUpperCase());
}
const median = (list: number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
const FIXED = /^(rent|mortgage|truck|car payment|loan|insurance|bank fees|sent to|taxes|cash|paid back|one-time)/i;

export function subscriptions(entries: Entry[], notes: Record<string, SubNote>, canceled: CanceledCharge[], today: string): Sub[] {
  const spent = entries.filter((e): e is Entry & { date: string } => !!e.date && e.type === 'Spending' && e.amount > 0 && !FIXED.test(e.category));
  // Until when each account was read. A screenshot does not say that nothing else was charged.
  const read = new Map<string, string>();
  for (const e of entries) if (e.date && /statement/i.test(e.from) && e.date > (read.get(e.account) ?? '')) read.set(e.account, e.date);

  const groups = new Map<string, { service: Service | null; name: string; items: typeof spent }>();
  for (const e of spent) {
    const service = SERVICES.find((s) => hasWord(e.what, s.match)) ?? null, name = service?.name ?? storeName(e.what), id = [name, e.account, e.currency].join('|'), g = groups.get(id);
    if (g) g.items.push(e); else groups.set(id, { service, name, items: [e] });
  }

  const out: Sub[] = [];
  for (const [id, g] of groups) {
    const items = g.items.sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row), sets: (typeof items)[] = [];
    // One company can charge for several things. Each amount is one of them, unless the price only changed.
    for (const e of items) {
      const same = sets.find((s) => Math.abs(s.at(-1)!.amount - e.amount) <= (g.service?.shared ? 0.005 : Math.max(0.02, e.amount * 0.02)));
      if (same) same.push(e); else sets.push([e]);
    }
    if (!g.service?.shared) for (let i = 1; i < sets.length; i++) for (let j = 0; j < i; j++) {
      const a = sets[j]!, b = sets[i]!, gap = days(a.at(-1)!.date, b[0]!.date), ratio = b[0]!.amount / a.at(-1)!.amount;
      if (ratio > 0.6 && ratio < 1.6 && ((gap >= 20 && gap <= 40) || (gap >= 340 && gap <= 390))) { a.push(...b); sets.splice(i--, 1); break; }
    }
    for (const list of sets) {
      const first = list[0]!, last = list.at(-1)!, key = `${id}|${first.amount.toFixed(2)}`, note = notes[key] ?? {};
      if (note.no) continue;
      const gaps = list.slice(1).map((e, i) => days(list[i]!.date, e.date)).filter((n) => n > 2), gap = gaps.length ? median(gaps) : 0;
      const found: SubEvery | null = gap >= 5 && gap <= 9 ? 'week' : gap >= 20 && gap <= 40 ? 'month' : gap >= 340 && gap <= 390 ? 'year' : null;
      const said = list.some((e) => e.category === 'Subscriptions');
      // Without the category, only the same amount month after month counts, and not a restaurant or an electricity bill.
      if (!said && !g.service && !['Health', 'Entertainment', 'Other'].includes(last.category)) continue;
      if (!said && !(found === 'month' && list.length >= 3 && gaps.every((n) => n >= 25 && n <= 36))) continue;
      const every = note.every ?? found ?? 'month';
      const hit = canceled.filter((c) => list.some((e) => hasWord(e.what, c.match)) && (!c.currency || c.currency === last.currency) && (c.amount === undefined || Math.abs(last.amount - c.amount) <= c.amount * 0.02)).sort((a, b) => Number(b.amount !== undefined) - Number(a.amount !== undefined))[0];
      const ended = 'ended' in note ? note.ended || null : hit?.since ?? null, late = ended ? list.filter((e) => e.date > ended) : [];
      let n = 1; while (after(last.date, every, n) < today) n++;
      const due = after(last.date, every, 1), next = after(last.date, every, n), missed = (read.get(last.account) ?? '') > plus(due, 6);
      const state = ended && !late.length ? (ended <= today ? 'canceled' as const : 'ending' as const) : late.length ? 'active' as const : missed ? 'stopped' as const : 'active' as const;
      out.push({
        key, name: note.name || (hit && (hit.amount !== undefined || !g.service) ? hit.name.replace(/ \(.*\)$/, '').replace(/ through Apple$/, '') : g.name), service: g.name, shared: !!g.service?.shared, account: last.account, amount: last.amount, currency: last.currency, usd: last.usd,
        monthly: every === 'week' ? (last.usd * 52) / 12 : every === 'year' ? last.usd / 12 : last.usd, every, guessed: !note.every && !found, maybe: !!g.service?.sells && !note.every && !found, charges: list.map((e) => ({ row: e.row, date: e.date, amount: e.amount, what: e.what })).reverse(), next, state, ended, again: late.at(-1)?.date ?? null, how: g.service?.how ?? null, link: g.service?.link ?? null,
      });
    }
  }
  return out.sort((a, b) => a.next.localeCompare(b.next) || b.monthly - a.monthly);
}
