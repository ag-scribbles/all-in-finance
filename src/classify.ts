import type { Account, Currency, Kind, Transaction } from './types.ts';
import { bestCategory } from './stores.ts';
import { daysBetween, normalize } from './text.ts';

export interface Rules {
  transferWords: string[];
  alwaysTransferWords: string[];
  refundWords: string[];
  earnings: { category: string; match: string[] }[];
  expenses: { category: string; match: string[] }[];
}

export interface KnownTransaction {
  /** Words in the bank's description. */
  match: string;
  /** Exact amount, negative for money out. Leave it out to match any amount. */
  amount?: number;
  /** About this much, up to a tenth more or less. */
  near?: number;
  /** Money someone pays back is an "expense" with a positive amount, so it lowers spending. */
  kind: Kind;
  category: string;
}

const cache = new Map<string, RegExp>();
export function hasWord(text: string, words: string[]): boolean {
  const plain = normalize(text);
  return words.some((word) => {
    let re = cache.get(word);
    if (!re) {
      const escaped = normalize(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Short words such as "fee" or "ado" must match whole, or "coffee shop" style mistakes creep in.
      re = new RegExp(`(?<![a-z0-9])${escaped}${normalize(word).length <= 4 && /[a-z]$/.test(normalize(word)) ? '(?:s)?(?![a-z0-9])' : ''}`);
      cache.set(word, re);
    }
    return re.test(plain);
  });
}

const FX_TOLERANCE = 0.05; // remittance services add a margin to the published rate
const MAX_DAYS = 5;

/** Marks money moving between the person's own accounts, so that it counts as neither earned nor spent. */
export function matchTransfers(all: Transaction[], rules: Rules): void {
  const isCandidate = new Map(all.map((t) => [t, hasWord(t.description, rules.transferWords)]));
  const incoming = all.filter((t) => t.amount > 0);
  const used = new Set<Transaction>();
  // A purchase in a store can have the size of a payment that arrived in the other currency.
  const bought = (t: Transaction) => /^(recurring )?card purchase/i.test(t.description) && !isCandidate.get(t);
  for (const out of all.filter((t) => t.amount < 0 && !bought(t))) {
    let best: { t: Transaction; score: number } | undefined;
    for (const t of incoming) {
      if (used.has(t) || t.account === out.account) continue;
      if (!isCandidate.get(out) && !isCandidate.get(t)) continue;
      const days = daysBetween(out.date, t.date);
      if (days > MAX_DAYS) continue;
      let gap: number;
      if (t.currency === out.currency) {
        if (Math.abs(t.amount + out.amount) >= 0.01) continue;
        gap = 0;
      } else {
        // A card payment in another currency that happens to be a similar size is not a match.
        if (out.usd === null || t.usd === null || out.tag || t.tag) continue;
        gap = Math.abs(t.usd + out.usd) / Math.abs(out.usd);
        if (gap > FX_TOLERANCE) continue;
      }
      const score = days + gap * 100;
      if (!best || score < best.score) best = { t, score };
    }
    if (best) {
      used.add(best.t);
      for (const t of [out, best.t]) { t.kind = 'transfer'; t.category = 'Between my accounts'; }
      if (out.currency !== best.t.currency) for (const t of [out, best.t]) t.review = 'Matched as a transfer between your accounts by its converted amount';
    }
  }
}

/** Paying a card, or paying off an earlier purchase, is not new spending. The purchase was. Interest and fees are. */
const TAGGED: Record<NonNullable<Transaction['tag']>, Pick<Transaction, 'kind' | 'category'>> = {
  payment: { kind: 'transfer', category: 'Card payment' },
  installment: { kind: 'transfer', category: 'Installment on an earlier purchase' },
  advance: { kind: 'transfer', category: 'Cash advance' },
  fee: { kind: 'expense', category: 'Bank fees and interest' },
};

/** `match` is any of these words. With `amount`, the charge must also be within 2% of it. */
export interface CanceledCharge { name: string; since: string; match: string[]; amount?: number; currency?: Currency }

/** Marks charges from subscriptions that were already canceled, and returns them. */
export function flagCanceled(all: Transaction[], canceled: CanceledCharge[] = []): { name: string; charge: Transaction }[] {
  return all.flatMap((charge) => {
    if (charge.amount >= 0 || charge.kind === 'transfer') return [];
    const c = canceled.find((c) => charge.date > c.since && hasWord(charge.description, c.match)
      && (!c.currency || c.currency === charge.currency) && (c.amount === undefined || Math.abs(-charge.amount - c.amount) <= c.amount * 0.02));
    if (!c) return [];
    charge.review = `You canceled ${c.name} on ${c.since}, but it charged again`;
    return [{ name: c.name, charge }];
  });
}

export function classify(all: Transaction[], accounts: Account[], rules: Rules, owner?: string, known: KnownTransaction[] = []): void {
  const explained = new Set<Transaction>();
  for (const t of all) {
    const k = known.find((k) => hasWord(t.description, [k.match]) && (k.amount === undefined || Math.abs(t.amount - k.amount) < 0.01) && (k.near === undefined || Math.abs(Math.abs(t.amount) - k.near) <= k.near * 0.1));
    if (!k) continue;
    t.kind = k.kind;
    t.category = k.category;
    explained.add(t);
  }
  const letters = (s: string) => normalize(s).replace(/[^a-z]+/g, ' ').trim();
  const [first = '', ...others] = letters(owner ?? '').split(' ');
  // "Ana Maria Lopez Ruiz" also appears as "ANA,LOPEZ/RUIZ", and "Mary Ann Smith" as "MARY A SMITH".
  const surnames = others.slice(-2).join(' '), last = others.at(-1) ?? '';
  const isOwner = (s: string) => surnames !== '' && (new RegExp(`\\b${first}( [a-z]+)? ${surnames}\\b`).test(letters(s)) || (others.length <= 2 && new RegExp(`\\b${first}( [a-z]+)? ${last}\\b`).test(letters(s))));
  const type = new Map(accounts.map((a) => [a.name, a.type]));
  const rest = all.filter((t) => !explained.has(t));
  matchTransfers(rest, rules);
  for (const t of rest) {
    if (t.kind === 'transfer') continue;
    const tagged = t.tag && TAGGED[t.tag];
    if (tagged) {
      Object.assign(t, tagged);
      continue;
    }
    if (isOwner(t.description) && hasWord(t.description, rules.transferWords)) {
      t.kind = 'transfer';
      t.category = 'Between my accounts';
      continue;
    }
    if (hasWord(t.description, rules.alwaysTransferWords)) {
      t.kind = 'transfer';
      t.category = 'Card payment or own transfer';
      t.review = 'Counted as a transfer, but the other account is not in your statements. Add it so its spending is counted';
      continue;
    }
    const refund = t.amount > 0 && (type.get(t.account) === 'credit' || hasWord(t.description, rules.refundWords));
    // A refund lowers spending. It is not income.
    t.kind = t.amount < 0 || refund ? 'expense' : 'earning';
    const rule = (t.kind === 'expense' ? rules.expenses : rules.earnings).find((r) => hasWord(t.description, r.match));
    t.category = rule?.category ?? (t.kind === 'expense' ? 'Other' : 'Other income');
    if (t.kind === 'expense') t.category = bestCategory(t.description, t.category);
    if (!rule && ['Other', 'Other income'].includes(t.category) && hasWord(t.description, rules.transferWords)) {
      t.category = t.kind === 'expense' ? 'Sent to someone' : 'Received from someone';
      t.review = `Counted as ${t.kind === 'expense' ? 'spending' : 'income'}. If this went between your own accounts, add the other account's statement`;
    }
  }
}
