// Gives a category to the purchases that have none ("Other"). What it learned about each store is kept in data/stores.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { storeCategory } from '../src/stores.ts';
import { storeName } from './subs.ts';

type Known = Record<string, { category: string | null; by: 'list' | 'map' | 'you' }>;
type Entry = { row: number; what: string; type: string; category: string; currency: string; account: string };
/** Asks somewhere else about a store. Null means that nobody knows it, and an error that it can be asked again later. */
export type Finder = (what: string, entry: Entry) => Promise<string | null>;

const fileOf = (root: string): string => join(root, 'data', 'stores.json');
const load = (root: string): Known => (existsSync(fileOf(root)) ? (JSON.parse(readFileSync(fileOf(root), 'utf8')) as Known) : {});
function save(root: string, known: Known): void { mkdirSync(dirname(fileOf(root)), { recursive: true }); writeFileSync(fileOf(root), JSON.stringify(known, null, 1)); }
const keyOf = (what: string): string => storeName(what).toLowerCase();
const open = (e: Entry): boolean => e.type === 'Spending' && e.category === 'Other';

/** Payments to people start with the same words, so one says nothing about the next. */
const PERSON = /zelle|venmo|cash ?app|transfer|traspaso|spei|\bpago\b|payment/i;

/** The person's own choice wins from now on. Undoing a category, or choosing Other, leaves the store alone. */
export function choose(root: string, whats: string[], category: string): void {
  const known = load(root);
  for (const what of whats) if (!PERSON.test(what)) known[keyOf(what)] = { category: category === 'Other' ? null : category, by: 'you' };
  save(root, known);
}
/** What the person chose for a store before. */
export const chosen = (root: string) => { const known = load(root); return (what: string): string | null => { if (PERSON.test(what)) return null; const k = known[keyOf(what)]; return k?.by === 'you' ? k.category : null; }; };

/** `entries` is asked again at the end, because things can change while it waits for an answer. */
export async function sortStores(root: string, entries: () => Entry[], categories: () => string[], find?: Finder): Promise<{ row: number; what: string; category: string }[]> {
  const known = load(root), fresh = entries().filter((e) => open(e) && !(keyOf(e.what) in known)), fits = (c: string | null) => (c && (c === 'Entertainment' || categories().includes(c)) ? c : null);
  let asked = 0, learned = false;
  for (const e of fresh) {
    const key = keyOf(e.what);
    if (key in known) continue;
    const own = fits(storeCategory(e.what));
    if (own) { known[key] = { category: own, by: 'list' }; learned = true; continue; }
    if (!find || asked >= 12) continue;
    try { asked++; known[key] = { category: fits(await find(e.what, e)), by: 'map' }; learned = true; } catch { asked = 12; } // No internet. The next time it asks again.
  }
  if (learned) save(root, { ...known, ...Object.fromEntries(Object.entries(load(root)).filter(([, k]) => k.by === 'you')) });
  const now = load(root);
  return entries().filter(open).flatMap((e) => { const c = now[keyOf(e.what)]?.category; return c ? [{ row: e.row, what: storeName(e.what), category: c }] : []; });
}
