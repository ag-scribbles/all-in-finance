// Statements of Nu in Mexico: the debit account, and the credit card in its two layouts. The first card layout is the one of Nu México
// Financiera. The second one, of 2026, follows the format that every Mexican bank uses for cards.
import { LAST, mxAccount, nextPart, result, type Statement, withYear } from './banks.ts';
import type { Line } from './parse-pdf.ts';
import { yearlyRate } from './rate.ts';
import { dateAtStart, iso, normalize, parseAmount, round2 } from './text.ts';
import type { Installment, Obligation, RawRow } from './types.ts';

const MONEY = String.raw`\$ ?[\d,]+(?:\.\d\d?)?`, DAY = String.raw`\d{1,2} [a-z]{3,4}\.? 20\d\d`, FOOT = String.raw`(?: ?\d)?`;
const AT_END = new RegExp(`^(.*?) ?([+-]?) ?(${MONEY})$`, 'i');
const value = (sign: string | undefined, amount: string): number => (sign === '-' ? -1 : 1) * parseAmount(amount)!;
const full = (text: string | undefined): string | undefined => { const d = text ? dateAtStart(text, 'dmy') : null; return d?.year ? iso(d.year, d.month, d.day) : undefined; };

/** Puts back together a date that takes two lines: "04 NOV", the movement, and "2026" under it. */
function whole(lines: Line[]): string[] {
  const out: string[] = [], all = lines.map((l) => l.text.trim());
  for (let i = 0; i < all.length; i++) {
    const end = /^\d{1,2} [a-z]{3}$/i.test(all[i]!) ? [2, 3, 4].find((n) => /^20\d\d$/.test(all[i + n] ?? '')) : undefined;
    if (!end) { out.push(all[i]!); continue; }
    const between = all.slice(i + 1, i + end), paid = between.map((t) => AT_END.exec(t)).find(Boolean);
    out.push(`${all[i]} ${all[i + end]} ${between.map((t) => (paid && t === paid[0] ? paid[1] : t)).join(' ')}${paid ? ` ${paid[2]}${paid[3]}` : ''}`);
    i += end;
  }
  return out;
}

/** The amount printed after a label. `below` also looks at the start of the next line. */
function reader(rows: string[]) {
  const text = rows.map((r) => normalize(r)).join('\n');
  return {
    text,
    money: (label: string, below = false): number | undefined => { const m = new RegExp(`${label}[^$\\n\\d+-]{0,12}${below ? '\\n?' : ''} ?([+-]?) ?(${MONEY})`, 'm').exec(text); return m ? value(m[1], m[2]!) : undefined; },
    date: (label: string): string | undefined => full(new RegExp(`${label}[^\\d\\n]*(${DAY})`).exec(text)?.[1]),
  };
}

/** The boxes of the summary can also be in the list of movements. Adds the ones without which the balance does not match. */
function settle(rows: RawRow[], extras: RawRow[], change: number | undefined, otherwise: RawRow[] = []): void {
  const some = extras.filter((e) => e.amount), sum = (list: RawRow[]) => list.reduce((n, r) => n + r.amount, 0);
  if (change !== undefined) for (let pick = 0; pick < 2 ** some.length; pick++) {
    const list = some.filter((_, i) => pick & (2 ** i));
    if (Math.abs(sum(rows) + sum(list) - change) < .01) { rows.push(...list); return; }
  }
  rows.push(...otherwise.filter((e) => e.amount));
}

/** The whole account, with its "Cajitas". Moving money in or out of one is not income or spending, so those lines are left out. */
function account(lines: Line[]): Statement[] {
  const rows = whole(lines), { text, money } = reader(rows), number = /cuenta nu: ?(\d+)/.exec(text)![1]!;
  const p = /(?:periodo|fecha):? del (\d{1,2})(?: (?:de )?([a-z]{3,10}))?(?: (?:de )?(20\d\d))? al (\d{1,2}) (?:de )?([a-z]{3,10})\.? (?:de )?(20\d\d)/.exec(text)!;
  const through = full(`${p[4]} ${p[5]!.slice(0, 3)} ${p[6]}`)!, first = dateAtStart(`${p[1]} ${(p[2] ?? p[5]!).slice(0, 3)} ${p[3] ?? p[6]}`, 'dmy')!, from = p[3] ? iso(first.year!, first.month, first.day) : withYear(first.month, first.day, through);
  const list: RawRow[] = [];
  let on = false, current: { row: RawRow; more: string } | null = null;
  const close = () => {
    if (!current) return;
    const { row, more } = current, bank = /(enviado a|recibido de) ([^.,]+)/i.exec(more), about = /por concepto (.+?)\. (?:a|de) la cuenta/i.exec(more)?.[1];
    row.description = [row.description, bank && `${bank[1]} ${bank[2]}`, about && !normalize(row.description).includes(normalize(about)) ? about : null].filter(Boolean).join(' ');
    current = null;
  };
  for (const line of rows) {
    const plain = normalize(line);
    if (/^detalle de movimientos en tu cuenta/.test(plain)) { on = true; continue; }
    if (/^(detalle de movimientos de tus cajitas|dinero generado en tu cuenta|contacto$)/.test(plain)) { close(); on = false; }
    if (!on) continue;
    const date = dateAtStart(line, 'dmy'), end = date?.year ? AT_END.exec(line.slice(date.length).trim()) : null;
    if (end?.[2]) {
      close();
      if (/\bcajitas?\b/i.test(end[1]!)) continue;
      const row: RawRow = { date: iso(date!.year!, date!.month, date!.day), amount: value(end[2], end[3]!), description: end[1]! };
      if (/pago (a|de) (tu|la)? ?tarjeta/i.test(end[1]!)) row.tag = 'payment';
      list.push(row); current = { row, more: '' };
    } else if (/^(con estos movimientos|nubank, s|\d+ de \d+$|cuenta nu:)/.test(plain)) close();
    else if (current) current.more += ` ${line}`;
  }
  close();
  const open = money('^saldo inicial', true), closing = money('^saldo al generar este estado de cuenta', true) ?? money('^saldo final', true);
  const earned: RawRow = { date: through, amount: money('^dinero generado este mes') ?? 0, description: 'Rendimiento de tu dinero en Nu' }, fees: RawRow = { date: through, amount: -Math.abs(money('^comisiones cobradas por nu') ?? 0), description: 'Comisiones de Nu', tag: 'fee' };
  settle(list, [earned, fees], open !== undefined && closing !== undefined ? round2(closing - open) : undefined, [earned]);
  return [{ account: mxAccount(`MX - Nu account ${LAST(number)}`, 'bank'), parsed: result(list, from, through, open, closing) }];
}

const cardName = (text: string) => mxAccount(`MX - Nu credit card ${/tarjeta: ?(?:[\dx*•]{4}[ -]*){3}(\d{4})\b/.exec(text)?.[1] ?? ''}`.trim(), 'credit');
/** What a line of a card is. A plan of payments moves a purchase to later months, so it is not spending again. */
const tagOf = (plain: string, amount: number): RawRow['tag'] => (/saldo revolvente|plan de pagos|compras? a meses/.test(plain) ? 'installment' : amount > 0 ? (/pago|gracias|\babono\b/.test(plain) ? 'payment' : undefined) : /^(iva|ajuste de|interes|comision)/.test(plain) ? 'fee' : /^retiros? |retiro (de|en) (efectivo|cajero)/.test(plain) ? 'advance' : undefined);
const later = (plans: Installment[]) => round2(plans.reduce((n, p) => n + p.owed, 0));

const KIND = /^(cuidado personal|compras en l[ií]nea|entretenimiento|supermercado|restaurantes?|suscripciones|transferencias|electr[oó]nicos|transporte|tecnolog[ií]a|educaci[oó]n|servicios?|mascotas|gobierno|compras|belleza|viajes?|comida|hogar|casa|salud|ropa|ocio|otros|ajuste|¡muchas gracias!) (?=\S)/i;
function firstCard(lines: Line[]): Statement[] {
  const rows = whole(lines), { text, money, date } = reader(rows), through = date('fecha de corte')!;
  const start = /^periodo:? (\d{1,2}) ([a-z]{3})/m.exec(text)!, s = dateAtStart(`${start[1]} ${start[2]}`, 'dmy')!, from = withYear(s.month, s.day, through);
  const list: RawRow[] = [], plans: Installment[] = [];
  let on = false;
  for (const line of rows) {
    if (/^transacciones de /i.test(line)) { on = true; continue; }
    if (/^saldo final del periodo/i.test(line)) on = false;
    const d = dateAtStart(line, 'dmy'), rest = d ? line.slice(d.length).trim() : '';
    if (!d) continue;
    const plan = new RegExp(`^(.+?) (${MONEY}) \\d+(?:\\.\\d+)?% (\\d+)/(\\d+) (${MONEY})$`).exec(rest), end = AT_END.exec(rest);
    if (plan) {
      const billed = Number(plan[3]), of = Number(plan[4]), monthly = parseAmount(plan[5])!, bought = d.year ? iso(d.year, d.month, d.day) : withYear(d.month, d.day, through);
      if (billed < of) plans.push({ name: plan[1]!, amount: parseAmount(plan[2])!, owed: round2(monthly * (of - billed)), billed, of, monthly, fee: 0, next: nextPart(bought, through) });
    } else if (on && end) {
      const amount = -value(end[2], end[3]!), description = end[1]!.replace(KIND, '');
      if (amount) list.push({ date: d.year ? iso(d.year, d.month, d.day) : withYear(d.month, d.day, through), amount, description, tag: tagOf(normalize(description), amount) });
    }
  }
  const month = String.raw`(?: \([^)\n]*\))?`, open = money(`^saldo inicial del periodo${month}`) ?? money(`^saldo al corte del periodo anterior${month}`), closing = money('^saldo final del periodo') ?? money('^saldo total del periodo');
  const pay = money(`pago para no generar intereses${FOOT}:?`, true) ?? Math.max(0, closing ?? 0), minimum = money(`pago minimo(?: requerido)?${FOOT}:?`) ?? 0, annualRate = yearlyRate(rows), owed = round2(Math.max(0, closing ?? pay) + later(plans));
  const obligation: Obligation | undefined = owed > 0 ? { due: date('fecha limite de pago'), full: pay, minimum, owed, annualRate } : undefined;
  return [{ account: cardName(text), parsed: { ...result(list, from, through, open, closing, obligation), annualRate, plans } }];
}

function secondCard(lines: Line[]): Statement[] {
  const rows = whole(lines), { text, money, date } = reader(rows), through = date('fecha de corte')!;
  const days = Number(/numero de dias en el periodo:? ?(\d+)/.exec(text)?.[1] ?? 30), from = full(new RegExp(`(${DAY}) al \\d{1,2} [a-z]{3}`).exec(text)?.[1]) ?? new Date(Date.parse(through) - (days - 1) * 864e5).toISOString().slice(0, 10);
  const list: RawRow[] = [], moved: RawRow[] = [], plans: Installment[] = [];
  for (const line of rows) {
    const a = dateAtStart(line, 'dmy'), rest = a?.year ? line.slice(a.length).trim() : '', b = rest ? dateAtStart(rest, 'dmy') : null, bought = a?.year ? iso(a.year, a.month, a.day) : '';
    const plan = new RegExp(`^(.+?) (${MONEY}(?: ${MONEY}){2,}) (\\d+) de (\\d+)\\b`).exec(rest);
    if (plan) {
      const [amount, owed, ...parts] = plan[2]!.replaceAll('$ ', '$').split(' ').map((n) => parseAmount(n)!) as [number, number, ...number[]], billed = Number(plan[3]), of = Number(plan[4]);
      if (billed < of) plans.push({ name: plan[1]!.replace(/ \| RFC:.*$/i, ''), amount, owed, billed, of, monthly: round2(parts.reduce((x, y) => x + y, 0)), fee: 0, next: nextPart(bought, through) });
      continue;
    }
    const end = b?.year ? AT_END.exec(rest.slice(b.length).trim()) : null;
    if (!end?.[2]) continue;
    const amount = -value(end[2], end[3]!), description = end[1]!.replace(/ ?\| ?RFC:.*$/i, ''), plain = normalize(description);
    (/saldo revolvente/.test(plain) ? moved : list).push({ date: bought, amount, description, tag: tagOf(plain, amount) });
  }
  const box = (description: string, label: string, tag: RawRow['tag']): RawRow => ({ date: through, amount: -Math.abs(money(label) ?? 0), description, tag });
  const open = money('^adeudo del periodo anterior ?=?'), pay = money(`^pago para no generar intereses${FOOT} ?[:=]?`, true) ?? 0;
  settle(list, [box('Compras a meses de este periodo', String.raw`^cargos y? ?compras a meses(?: \(capital\))?`, 'installment'), box('Intereses', `^monto de intereses${FOOT}`, 'fee'), box('Comisiones', `^monto de comisiones${FOOT}`, 'fee'), box('IVA de intereses y comisiones', '^iva de intereses y comisiones', 'fee'), ...moved], open === undefined ? undefined : round2(open - pay));
  const total = money(`^saldo deudor total${FOOT}:?`), regular = money(`^saldo cargos regulares${FOOT}:?`), months = money(`^saldo cargos? a meses${FOOT}:?`), owed = total ?? (regular !== undefined && months !== undefined ? round2(regular + months) : round2(pay + later(plans))), annualRate = yearlyRate(rows);
  const obligation: Obligation | undefined = owed > 0 ? { due: date('fecha limite de pago'), full: pay, minimum: money(`^pago minimo${FOOT} ?:`) ?? 0, owed, annualRate } : undefined;
  return [{ account: cardName(text), parsed: { ...result(list, from, through, open, pay, obligation), annualRate, plans } }];
}

/** Reads a statement of Nu, or returns null when it is not one. Other banks name Nu too, in transfers. */
export function readNu(lines: Line[]): Statement[] | null {
  const text = lines.map((l) => normalize(l.text)).join('\n');
  if (!/nu mexico financiera|nubank, ?s\.? ?a|nu\.com\.mx/.test(text)) return null;
  if (/^cuenta nu: ?\d+/m.test(text) && /detalle de movimientos en tu cuenta/.test(text)) return account(lines);
  if (/^cargos, abonos y compras regulares/m.test(text) && /fecha de corte/.test(text)) return secondCard(lines);
  if (/^transacciones de /m.test(text) && /fecha de corte/.test(text)) return firstCard(lines);
  return null;
}
