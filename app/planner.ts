// Decides what to pay on each card every month: the least each one asks for, and everything the bank can spare to the one that costs the most.
import { dayIn, monthly, paydays, type Setup, sinceOf } from './setup.ts';

export type PlanCard = { name: string; owed: number; rate: number; least: number; day: number; full: boolean; perUsd: number };
export type PlanFacts = {
  year: number; from: string; cash: number; keep: number; livingDay: number;
  /** Everything with a date except the cards, in dollars. Money out is negative. */
  flows: { date: string; usd: number }[];
  cards: PlanCard[];
};
export type Payment = number | 'all';

const DAY = 864e5, time = (date: string): number => Date.parse(`${date}T00:00:00Z`);
/** The least a card accepts in a month: what its statement asks for, or the interest and 1% of the balance. */
const leastOf = (c: PlanCard, owed: number, interest: number): number => Math.min(owed + interest, Math.max(c.least, interest + owed * 0.01));

/** Payments from January to December, in each card's own currency. Months before the plan have 0. */
export function payCards(f: PlanFacts): Map<string, Payment[]> {
  const end = time(`${f.year}-12-31`), start = time(f.from), days = Math.max(1, Math.round((end - start) / DAY) + 1);
  const index = (date: string) => Math.round((time(date) - start) / DAY);
  const out = new Array<number>(days).fill(0);
  for (const x of f.flows) { const i = index(x.date); if (i >= 0 && i < days) out[i]! += x.usd; }
  const cards = [...f.cards].sort((a, b) => Number(b.full) - Number(a.full) || b.rate - a.rate);
  const dates = new Map(cards.map((c) => [c, Array.from({ length: 12 }, (_, m) => dayIn(f.year, m, c.day))]));
  const owed = new Map(cards.map((c) => [c, c.owed])), plan = new Map(cards.map((c) => [c, new Array<Payment>(12).fill(0)]));

  /** The lowest cash from a day on, when each card that is left gets its least in the months after `m`. `paid` is what this month pays. */
  const lowest = (from: number, m: number, paid: Map<PlanCard, number>): number => {
    const extra = new Map<number, number>();
    for (const c of cards) {
      const interest = (n: number) => (c.full ? 0 : (n * c.rate) / 1200);
      let left = owed.get(c)!;
      for (let k = m; k < 12 && left > 0.005; k++) {
        const i = index(dates.get(c)![k]!);
        if (i < 0) continue;
        const pay = k === m ? paid.get(c)! : c.full ? left : leastOf(c, left, interest(left));
        left = Math.max(0, left + interest(left) - pay);
        extra.set(i, (extra.get(i) ?? 0) + pay / c.perUsd);
      }
    }
    let cash = f.cash, low = Infinity;
    for (let i = 0; i < days; i++) { cash += out[i]! - (extra.get(i) ?? 0) - f.livingDay; if (i >= from) low = Math.min(low, cash); }
    return low;
  };

  for (let m = 0; m < 12; m++) {
    const now = cards.filter((c) => index(dates.get(c)![m]!) >= 0), paid = new Map(cards.map((c) => [c, 0]));
    const due = (c: PlanCard) => owed.get(c)! * (1 + (c.full ? 0 : c.rate / 1200));
    for (const c of now) paid.set(c, c.full ? due(c) : leastOf(c, owed.get(c)!, due(c) - owed.get(c)!));
    // Paying early on a card without interest saves nothing, so it only gets what it asks for.
    for (const c of now.filter((c) => !c.full && c.rate > 0 && owed.get(c)! > 0.005)) {
      const spare = (lowest(index(dates.get(c)![m]!), m, paid) - f.keep) * c.perUsd, missing = due(c) - paid.get(c)!;
      if (spare > 0) paid.set(c, paid.get(c)! + (spare >= missing ? missing : Math.floor(spare / 10) * 10));
    }
    let spent = 0;
    for (const c of now) {
      const all = due(c) - paid.get(c)! < 0.01;
      plan.get(c)![m] = all ? 'all' : Math.ceil(paid.get(c)! * 100) / 100;
      spent += paid.get(c)! / c.perUsd;
      const i = index(dates.get(c)![m]!);
      out[i]! -= paid.get(c)! / c.perUsd;
      owed.set(c, all ? 0 : due(c) - paid.get(c)!);
    }
  }
  return new Map([...plan].map(([c, list]) => [c.name, list]));
}

/** The first plan, from the setup. */
export function planCards(s: Setup): Map<string, Payment[]> {
  const usd = (amount: number, currency: string) => (currency === 'MXN' ? amount / s.rate : amount), flows = paydays(s).map((date) => ({ date, usd: usd(s.pay.amount, s.pay.currency) }));
  for (const b of s.incomes) for (const date of monthly(b.day, sinceOf(s.from, b), s.year)) flows.push({ date, usd: usd(b.amount, b.currency) });
  for (const b of s.bills) for (const date of monthly(b.day, sinceOf(s.from, b), s.year)) flows.push({ date, usd: -usd(b.amount, b.currency) });
  for (const x of s.once) if (x.count) flows.push({ date: x.date, usd: (x.out ? -1 : 1) * usd(x.amount, x.currency) });
  for (const d of s.debts.filter((d) => d.kind === 'loan')) {
    let left = d.owed;
    for (let m = 0; m < 12 && left > 0.005; m++) {
      const date = dayIn(s.year, m, d.day);
      if (date < sinceOf(s.from, d)) continue;
      const due = left * (1 + d.rate / 1200) + d.fee, pay = Math.min(due, d.payment);
      flows.push({ date, usd: -usd(pay, d.currency) }); left = due - pay;
    }
  }
  return payCards({
    year: s.year, from: s.from, cash: usd(s.cash, s.main), keep: usd(s.keep, s.main), livingDay: (usd(s.living, s.main) * 12) / 365, flows,
    cards: s.debts.filter((d) => d.kind === 'card').map((d) => ({ name: d.name, owed: d.owed, rate: d.rate, least: d.payment, day: d.day, full: d.full, perUsd: d.currency === 'MXN' ? s.rate : 1 })),
  });
}
