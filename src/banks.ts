import type { Account, Installment, Loan, Obligation, ParsedFile, RawRow } from './types.ts';
import type { Line } from './parse-pdf.ts';
import { dateAtStart, iso, monthsLater, normalize, parseAmount, round2 } from './text.ts';
import { readNu } from './nu.ts';
import { readHoldings, readLoan } from './papers.ts';
import { yearlyRate } from './rate.ts';

/** One account's part of a statement. A Chase PDF can hold checking and savings together. */
export interface Statement { account: Account; parsed: ParsedFile }

export const LAST = (n: string) => n.replace(/\D/g, '').slice(-4);
export const mxAccount = (name: string, type: Account['type']): Account => ({ name, country: 'MX', currency: 'MXN', type, dateOrder: 'dmy' });
const usAccount = (name: string, type: Account['type']): Account => ({ name, country: 'US', currency: 'USD', type, dateOrder: 'mdy' });

/** The amount whose right edge sits in a column, or null. Words keep their position, so columns never get mixed up. */
function amountAt(line: Line, from: number, to: number): number | null {
  const word = line.words.find((w) => w.right >= from && w.right <= to && /\d*\.\d{2}\)?-?$/.test(w.text));
  return word ? parseAmount(word.text) : null;
}
const textBefore = (line: Line, right: number) => line.words.filter((w) => w.right < right).map((w) => w.text).join(' ');
const lastAmount = (line?: Line) => {
  const word = line?.words.filter((w) => /\.\d{2}$/.test(w.text)).at(-1);
  return word ? parseAmount(word.text) : null;
};

/** All full dates on lines that match. */
function datesOn(lines: Line[], pattern: RegExp, account: Account): string[] {
  return lines.filter((l) => pattern.test(normalize(l.text))).flatMap(({ text }) => {
    const out: string[] = [];
    for (let i = 0; i < text.length; i++) {
      if (i && /[a-z0-9]/i.test(text[i - 1]!)) continue;
      const d = dateAtStart(text.slice(i), account.dateOrder);
      if (d?.year) { out.push(iso(d.year, d.month, d.day)); i += d.length - 1; }
    }
    return out;
  });
}

/** Adds the year to a date that has none, using the end of the statement period. */
export function withYear(month: number, day: number, end: string): string {
  const year = Number(end.slice(0, 4));
  const date = iso(year, month, day);
  return date > end && month > Number(end.slice(5, 7)) ? iso(year - 1, month, day) : date;
}

export function result(rows: RawRow[], from: string, through: string, openingBalance: number | undefined, closingBalance: number | undefined, obligation?: Obligation, warnings: string[] = []): ParsedFile {
  return { rows, signIsReliable: true, from, through, openingBalance, closingBalance, obligation, warnings };
}

/** Statements list the installments already billed, so the next part comes a month after the last one. */
export function nextPart(last: string, through: string): string {
  let next = monthsLater(last, 1);
  for (let n = 2; next <= through; n++) next = monthsLater(last, n);
  return next;
}

/** "SHOP 10 de May 1,200.00 0.00% 500.00 7 de 12 100.00": bought, amount, interest or fee a month, not billed, parts billed, each month. */
export function amexPlans(lines: Line[], rows: RawRow[], through: string): Installment[] {
  return lines.flatMap(({ text }) => {
    const m = /^(.+?) \d{1,2} de [A-Z][a-z]{2} ([\d,]+\.\d\d) (\d+\.\d\d)% ([\d,]+\.\d\d) (\d+) de (\d+) ([\d,]+\.\d\d)$/.exec(text);
    if (!m) return [];
    const [amount, owed, monthly] = [m[2]!, m[4]!, m[7]!].map((n) => parseAmount(n)!) as [number, number, number], billed = Number(m[5]), of = Number(m[6]);
    if (billed >= of) return [];
    const fee = /^plan de pagos/.test(normalize(m[1]!)) ? round2(amount * Number(m[3]) / 100 * 1.16) : 0; // The fee has VAT of 16%.
    const row = rows.find((r) => Math.abs(-r.amount - (monthly - fee)) < 0.05 && new RegExp(`CARGO 0*${billed} DE 0*${of}\\b`, 'i').test(r.description));
    return [{ name: m[1]!, amount, owed, billed, of, monthly, fee, next: nextPart(row?.date ?? through, through) }];
  });
}

/** "12-nov-2026 SHOP $1,500.00 $400.00 $100.00 11 de 15". Plans with interest list interest, its tax and the capital. */
export function banamexPlans(lines: Line[], through: string): Installment[] {
  return lines.flatMap(({ text }) => {
    const m = /^(\d{1,2}-[a-z]{3}-\d{4}) (.+?) (\$[\d,]+\.\d\d(?: \$[\d,]+\.\d\d){2,}) (\d+) de (\d+)$/i.exec(text), d = m && dateAtStart(m[1]!, 'dmy');
    if (!m || !d?.year) return [];
    const [amount, owed, ...parts] = m[3]!.split(' ').map((n) => parseAmount(n)!) as [number, number, ...number[]], billed = Number(m[4]), of = Number(m[5]);
    return billed < of ? [{ name: m[2]!, amount, owed, billed, of, monthly: round2(parts.reduce((a, b) => a + b, 0)), fee: 0, next: nextPart(iso(d.year, d.month, d.day), through) }] : [];
  });
}

function chaseBank(lines: Line[]): Statement[] {
  const [from, through] = datesOn(lines.slice(0, 5), /20\d\d/, usAccount('', 'bank')) as [string, string];
  const out: Statement[] = [];
  let rows: RawRow[] = [];
  let account: Account | null = null;
  let inDetail = false;
  let current: RawRow | null = null;
  let open: number | undefined;
  let heading = '';
  for (const line of lines) {
    const plain = normalize(line.text);
    if (/^chase .*(checking|savings)$/.test(plain)) heading = plain;
    const number = plain.match(/(numero de cuenta|account number): ?(\d{6,})/)?.[2];
    if (number) { account = usAccount(`US - ${heading.includes('savings') ? 'Chase savings' : 'Chase checking'} ${LAST(number)}`, 'bank'); inDetail = false; continue; }
    if (/^(detalle de transacciones|transaction detail)$/.test(plain)) { inDetail = true; rows = []; current = null; continue; }
    if (!inDetail || !account) continue;
    if (/^(saldo inicial|beginning balance)/.test(plain)) { open = lastAmount(line) ?? undefined; continue; }
    if (/^(saldo final|ending balance)/.test(plain)) {
      out.push({ account, parsed: result(rows, from, through, open, lastAmount(line) ?? undefined) });
      inDetail = false;
      continue;
    }
    if (/^(pagina|page) \d/.test(plain) || plain.startsWith('*')) { current = null; continue; }
    const start = dateAtStart(line.text, 'mdy');
    const amount = amountAt(line, 440, 480);
    if (start && amount !== null) {
      current = { date: withYear(start.month, start.day, through), amount, description: textBefore(line, 430).slice(start.length).trim() };
      rows.push(current);
    } else if (current && !start) current.description += ` ${line.text}`;
  }
  for (const s of out) for (const r of s.parsed.rows) {
    if (/payment to chase card/i.test(r.description)) r.tag = 'payment';
    if (/payment to chase pay in 4/i.test(r.description)) r.tag = 'installment';
    r.description = r.description.replace(/^.*?(Card purchase( with pin)?|Payment sent|Online transfer|Zelle payment|Payment to|cÁmara de compensaciÓn automatizada\.)/i, (all, kept: string) => (/automatizada/i.test(kept) ? '' : kept)).trim();
  }
  return out;
}

function chaseCard(lines: Line[]): Statement[] {
  const text = lines.map((l) => l.text).join('\n');
  const account = usAccount(`US - Chase credit card ${LAST(text.match(/Account Number: ([X\d ]+)/)![1]!)}`, 'credit');
  const [from, through] = datesOn(lines, /opening\/closing date/, account) as [string, string];
  const rows: RawRow[] = [];
  let on = false;
  for (const line of lines) {
    const plain = normalize(line.text);
    if (plain === 'account activity') on = true;
    if (plain.startsWith('interest charges')) on = false;
    const start = dateAtStart(line.text, 'mdy');
    const amount = amountAt(line, 470, 500);
    if (!on || !start || amount === null) continue;
    const description = textBefore(line, 440).slice(start.length).trim();
    rows.push({ date: withYear(start.month, start.day, through), amount: -amount, description, tag: /^payment thank you/i.test(description) ? 'payment' : /fee|interest/i.test(description) ? 'fee' : undefined });
  }
  const find = (re: RegExp) => lines.find((l) => re.test(l.text) && lastAmount(l) !== null);
  const closing = lastAmount(find(/^New Balance:? /)) ?? undefined;
  const due = text.match(/Payment Due Date:? ?(\d\d\/\d\d\/\d\d)/)?.[1] ?? text.match(/^(\d\d\/\d\d\/\d\d)\b/m)?.[1];
  const d = due ? dateAtStart(due, 'mdy') : null;
  const obligation = d && closing && closing > 0
    ? { due: iso(d.year!, d.month, d.day), full: closing, minimum: lastAmount(find(/Minimum Payment Due:? /)) ?? closing, owed: closing, annualRate: Number(text.match(/^ ?Purchases (\d+\.\d+)%/m)?.[1]) || undefined }
    : undefined;
  return [{ account, parsed: { ...result(rows, from, through, lastAmount(find(/^Previous Balance/)) ?? undefined, closing, obligation), annualRate: yearlyRate(lines.map((l) => l.text)) } }];
}

function amexMexico(lines: Line[], owner = ''): Statement[] {
  // Each page starts with the name of the person.
  const first = normalize(owner).split(' ')[0] ?? '';
  const text = lines.map((l) => l.text).join('\n');
  const isCharge = !/The Platinum Credit Card/.test(text.slice(0, 600));
  const account = mxAccount(`MX - Amex ${isCharge ? 'charge' : 'credit'} card ${LAST(text.match(/\b3\d{3}-\d{6}-\d{5}\b/)![0])}`, 'credit');
  const [from, through] = datesOn(lines, /^periodo de facturacion/, account).length === 2
    ? (datesOn(lines, /^periodo de facturacion/, account) as [string, string])
    : (() => { // "Del 1 de Noviembre al 30 de Noviembre de 2026": only the end has a year
        const m = normalize(text).match(/del (\d+ de \w+)(?: de (\d{4}))? al (\d+ de \w+) de (\d{4})/)!;
        const e = dateAtStart(`${m[3]} de ${m[4]}`, 'dmy')!;
        const s = dateAtStart(m[1]!, 'dmy')!;
        const end = iso(e.year!, e.month, e.day);
        return [withYear(s.month, s.day, end), end] as [string, string];
      })();
  // "100.00 - 80.00 + 50.00 = 70.00 ..." on page one.
  const sums = lines.find((l) => /[\d.]+ ?- ?[\d,.]+ ?\+ ?[\d,.]+ ?= ?[\d,.]+/.test(l.text))!.text.match(/\d[\d,]*\.\d\d/g)!.map((n) => parseAmount(n)!);

  const rows: RawRow[] = [];
  const waiting: RawRow[] = []; // rows whose date sits on a later line
  let on = false;
  let current: RawRow | null = null;
  let day = 0;
  let lastDate = from;
  const setDate = (month: number) => {
    const date = withYear(month, day, through);
    lastDate = date;
    if (current && !current.date) current.date = date;
    for (const row of waiting.splice(0)) row.date = date;
    day = 0;
  };
  for (const line of lines) {
    const plain = normalize(line.text);
    if (plain.startsWith('fecha y detalle')) { on = true; continue; }
    if (/^(resumen de|paga desde|consolidado|numero de cuenta|estado de cuenta)/.test(plain)) { if (!/^(numero|estado)/.test(plain) || on) on = plain.startsWith('numero de cuenta 3'); continue; }
    if (/^(descripcion de|intereses y de meses|nuevos cargos|transacciones|tarjetahabiente)/.test(plain) || (first && plain.startsWith(`${first} `))) { on = on || /^(descripcion|nuevos|transacciones)/.test(plain); continue; }
    if (/^transacciones/.test(plain)) { on = true; continue; }
    if (!on || /^total/.test(plain)) { if (/^total/.test(plain)) current = null; continue; }

    let rest = line.text;
    const full = dateAtStart(rest, 'dmy');
    const dayOnly = !full && rest.match(/^(\d{1,2}) de(?= |$)/);
    const amount = amountAt(line, 545, 565);
    if (amount !== null) {
      current = { date: '', amount: -amount, description: '' };
      rows.push(current);
      if (full) { day = full.day; setDate(full.month); rest = rest.slice(full.length); }
      else if (dayOnly) { day = Number(dayOnly[1]); rest = rest.slice(dayOnly[0].length); }
      else waiting.push(current);
      const cut = rest.lastIndexOf(line.words.find((w) => w.right >= 545)!.text);
      current.description = rest.slice(0, cut).trim();
      continue;
    }
    if (!current) continue;
    if (dayOnly) { day = Number(dayOnly[1]); rest = rest.slice(dayOnly[0].length).trim(); }
    const month = dateAtStart(`1 ${rest.split(' ')[0] ?? ''}`, 'dmy');
    if (day && month) { setDate(month.month); rest = rest.split(' ').slice(1).join(' '); }
    if (/(^| )CR$/.test(rest)) { current.amount = Math.abs(current.amount); rest = rest.replace(/ ?CR$/, ''); }
    if (/^CARGO \d+ DE \d+/i.test(rest)) { current.tag = 'installment'; current.description += ` ${rest}`; }
    else if (/D[oó]lar U\.S\.A/i.test(rest)) current.description += ` (USD ${rest.match(/\d[\d,]*\.\d\d/)?.[0] ?? ''})`;
  }
  for (const row of rows) {
    if (!row.date) row.date = lastDate;
    const plain = normalize(row.description);
    if (/gracias|reversion de pago/.test(plain)) row.tag = 'payment';
    else if (/^(comision|iva|interes)/.test(plain)) row.tag = 'fee';
    else if (/plan de pagos|meses en automatico|cancelacion de plan|monto a diferir/.test(plain)) row.tag = 'installment';
  }
  const dueText = normalize(text).match(/fecha limite de pago: (\d+ de \w+ \d{4})/)?.[1];
  const d = dueText ? dateAtStart(dueText, 'dmy') : null;
  const later = [...text.matchAll(/Total(?:es)? de Plan(?:es)? de Meses sin Intereses ([\d,]+\.\d\d)|Saldo Pendiente de Planes[^$]*\$([\d,]+\.\d\d)/g)].map((m) => parseAmount(m[1] ?? m[2]!)!)[0] ?? 0;
  const obligation: Obligation | undefined = d ? {
    due: iso(d.year!, d.month, d.day), full: sums[3]!, minimum: (isCharge ? sums[5] : parseAmount(text.match(/Pago m[ií]nimo m[aá]s meses sin intereses: \$([\d,.]+\d)/)?.[1] ?? '')) ?? sums[3]!,
    owed: round2(sums[3]! + later), annualRate: isCharge ? undefined : Number(text.match(/Tasa de Inter[eé]s Anual.*?(\d+\.\d+)%/)?.[1]) || undefined,
  } : undefined;
  // A charge card has no yearly interest: it is paid in full, and its payment plans have their own fee.
  return [{ account, parsed: { ...result(rows, from, through, sums[0], sums[3], obligation), annualRate: isCharge ? 0 : yearlyRate(lines.map((l) => l.text)), plans: amexPlans(lines, rows, through) } }];
}

function banamexChecking(lines: Line[]): Statement[] {
  const text = lines.map((l) => l.text).join('\n');
  const account = mxAccount(`MX - Banamex MiCuenta ${LAST(text.match(/cuenta de cheques (\d+)/)![1]!)}`, 'bank');
  const m = normalize(text).match(/periodo del (\d+ de \w+) al (\d+ de \w+) del (\d{4})/)!;
  const e = dateAtStart(`${m[2]} de ${m[3]}`, 'dmy')!;
  const s = dateAtStart(m[1]!, 'dmy')!;
  const through = iso(e.year!, e.month, e.day);
  const rows: RawRow[] = [];
  let on = false;
  let date = '';
  let parts: string[] = [];
  let open: number | undefined;
  for (const line of lines) {
    const plain = normalize(line.text);
    if (plain.startsWith('fecha concepto')) { on = true; continue; }
    if (/^(centro de atencion|pagina \d|resumen operaciones|suc\. \d)/.test(plain)) { on = false; continue; }
    if (!on) continue;
    const start = line.words[0]!.right < 40 ? dateAtStart(line.text, 'dmy') : null;
    if (start) { date = withYear(start.month, start.day, through); parts = []; }
    if (plain.includes('saldo anterior')) { open = lastAmount(line) ?? undefined; continue; }
    const out = amountAt(line, 380, 402);
    const inn = amountAt(line, 465, 490);
    parts.push(textBefore(line, 375).slice(start?.length ?? 0).trim());
    if (out === null && inn === null) continue;
    let description = parts.join(' ').replace(/\s+/g, ' ');
    const card = description.match(/PAGO DE SERVICIO \d+ A TB \d{12}(\d{4})/);
    description = card ? `Pago de tarjeta ${card[1]}` : description
      .replace(/\(DATO NO VERIFICADO POR ESTA INSTITUCION\)/g, '').replace(/\b(CAJA|AUT|SUC|HORA|RASTREO:?|CTA\.\w+|CLAVE)\b:?/g, ' ')
      .replace(/\bREF\.? ?(?=\d)/g, ' ').replace(/(?<![\w.])[\d:/.]+(?![\w.])/g, ' ').replace(/\s+/g, ' ').trim();
    rows.push({ date, amount: out !== null ? -out : inn!, description, tag: card ? 'payment' : undefined });
    parts = [];
  }
  const closing = lastAmount(lines.find((l) => /^saldo al corte/.test(normalize(l.text)) && lastAmount(l) !== null)) ?? undefined;
  return [{ account, parsed: result(rows, withYear(s.month, s.day, through), through, open, closing) }];
}

/** Numbers from the charges box, read by label. Banamex prints the label and the number on separate lines. */
function charges(lines: Line[], label: RegExp): number {
  const i = lines.findIndex((l) => label.test(normalize(l.text)));
  for (const line of lines.slice(i, i + 2)) {
    const word = i >= 0 && line.words.find((w) => w.right > 180 && w.right < 260 && /\.\d\d$/.test(w.text));
    if (word) return Math.abs(parseAmount(word.text)!);
  }
  return 0;
}

function mexicanCard(lines: Line[], bank: 'Banamex' | 'BBVA'): Statement[] {
  const text = lines.map((l) => l.text).join('\n');
  const number = bank === 'BBVA' ? text.match(/tarjeta: (\d{16})/)![1]! : (text.match(/^(\d{16})$/m) ?? text.match(/^n.mero de tarjeta:? ((?:\d{4} ?){4})$/im))?.[1] ?? '';
  if (!number) throw new Error('the card number was not found, so the bank may have a new layout');
  const account = mxAccount(`MX - ${bank} credit card ${LAST(number)}`, 'credit');
  const [from, through] = datesOn(lines, /periodo: .* al /, account) as [string, string];
  const rows: RawRow[] = [];
  const blanks: string[] = [];
  const warnings: string[] = [];
  const isDate = (t: string) => /^\d{1,2}-[a-z]{3}-\d{4}$/i.test(t);
  for (const line of lines) {
    const [a, b, ...rest] = line.words;
    if (!a || !b || !isDate(a.text) || !isDate(b.text)) continue;
    const d = dateAtStart(a.text, 'dmy')!;
    const date = iso(d.year!, d.month, d.day);
    const last = rest.at(-1);
    if (!last || !/\.\d\d$/.test(last.text)) { if (!rest.length) blanks.push(date); continue; }
    const value = parseAmount(last.text)!;
    const description = rest.slice(0, -1).map((w) => w.text).join(' ');
    const plain = normalize(description);
    rows.push({
      date, amount: -value, description,
      tag: /pago|abono/.test(plain) && value < 0 ? 'payment' : /^(iva|interes|comision)/.test(plain) ? 'fee' : /disposicion efectivo/.test(plain) ? 'advance' : /\d{3} de \d{3}|diferimiento/.test(plain) ? 'installment' : undefined,
    });
  }
  const interest = charges(lines, /^monto de intereses ?8/);
  const commission = charges(lines, /^monto de comisiones/);
  const vat = charges(lines, /^iva de intereses/);
  const fullLine = lines.find((l) => /^(el )?pago para no generar intereses/.test(normalize(l.text)) && lastAmount(l) !== null);
  const closing = bank === 'BBVA'
    ? lastAmount(lines.find((l) => /saldo cargos regulares/.test(normalize(l.text)))) ?? 0
    : lastAmount(lines.find((l) => /^saldo cargos regulares/.test(normalize(l.text)))) ?? lastAmount(fullLine) ?? 0;
  let opening: number;
  if (bank === 'BBVA') {
    // BBVA lists interest only in the summary box.
    for (const [description, value] of [['Intereses', interest], ['Comisiones', commission], ['IVA de intereses y comisiones', vat]] as const) {
      if (value) rows.push({ date: through, amount: -value, description, tag: 'fee' });
    }
    opening = charges(lines, /^adeudo del periodo anterior/);
  } else {
    // Most Banamex cards draw the payment amounts as a picture, but the box that splits up the last payment is text.
    // Others have all of it as text, and then the payments are read above.
    const split = lines.find((l) => l.words[0]!.text === '-' && l.words.length === 7);
    const paid = split ? round2(split.words.slice(1).reduce((n, w) => n + parseAmount(w.text)!, 0)) : 0;
    if (paid && blanks.length) {
      rows.push({ date: blanks.at(-1)!, amount: paid, description: blanks.length > 1 ? `Su abono (${blanks.length} payments together)` : 'Su abono', tag: 'payment' });
    } else if (paid) warnings.push('the date of a payment could not be read');
    const billed = charges(lines, /^cargos regulares/) + charges(lines, /^cargos compras/) + interest + commission + vat;
    const before = lines.some((l) => /^adeudo del periodo anterior/.test(normalize(l.text)));
    opening = before ? charges(lines, /^adeudo del periodo anterior/) : round2(closing - billed + paid);
  }
  const later = lastAmount(lines.find((l) => /saldo cargos? a meses/.test(normalize(l.text)))) ?? 0;
  const minimum = lastAmount(lines.find((l) => /^pago m.nimo:/.test(normalize(l.text)))) ?? lastAmount(lines.find((l) => /pago minimo:/.test(normalize(l.text)))) ?? 0;
  const due = datesOn(lines, /fecha limite de pago:/, account)[0]; // a picture on Banamex cards
  const annualRate = Number(text.match(/(\d+\.\d+)% Sin IVA (\d+\.\d+)%/)?.[2]) || undefined;
  const obligation: Obligation | undefined = closing + later > 0 ? { due, full: closing, minimum, owed: round2(closing + later), annualRate } : undefined;
  return [{ account, parsed: { ...result(rows, from, through, opening, closing, obligation, warnings), annualRate: yearlyRate(lines.map((l) => l.text)), plans: bank === 'Banamex' ? banamexPlans(lines, through) : [] } }];
}

function bbvaChecking(lines: Line[]): Statement[] {
  const text = lines.map((l) => l.text).join('\n');
  const account = mxAccount(`MX - BBVA account ${LAST(text.match(/No\. de Cuenta (\d+)/)![1]!)}`, 'bank');
  const [from, through] = datesOn(lines, /periodo del/, account) as [string, string];
  const rows: RawRow[] = [];
  let current: RawRow | null = null;
  for (const line of lines) {
    const start = line.words[0]!.right < 60 && /^\d\d\/[A-Z]{3}$/.test(line.words[0]!.text) ? dateAtStart(line.text, 'dmy') : null;
    if (start) {
      const out = amountAt(line, 400, 425);
      const inn = amountAt(line, 445, 470);
      if (out === null && inn === null) continue;
      const description = textBefore(line, 385).replace(/^(\d\d\/[A-Z]{3} ){1,2}/, '');
      current = { date: withYear(start.month, start.day, through), amount: out !== null ? -out : inn!, description, tag: /PAGO TARJETA DE CREDITO/.test(description) ? 'payment' : undefined };
      rows.push(current);
    } else if (current && line.words[0]!.left > 90 && !/^\d+$/.test(line.text)) current.description += ` ${line.text}`;
    else if (!/^\d+$/.test(line.text)) current = null;
  }
  const at = (re: RegExp) => lastAmount(lines.find((l) => re.test(l.text))) ?? undefined;
  return [{ account, parsed: result(rows, from, through, at(/Saldo Anterior/), at(/Saldo Final/)) }];
}

/** Recognizes the bank and reads the statement, or returns null for a layout that is not known yet. */
/** Infonavit's "estado de cuenta histórico" lists every movement since the loan was granted. */
function infonavit(lines: Line[]): Statement[] {
  const text = lines.map((l) => l.text).join('\n');
  const plain = normalize(text);
  const account = mxAccount(`MX - Infonavit mortgage ${LAST(plain.match(/numero de credito (\d+)/)![1]!)}`, 'credit');
  const amount = (label: RegExp) => parseAmount(plain.match(new RegExp(`${label.source} \\$?([\\d,]+\\.\\d{2})`))![1]!)!;
  const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const cut = plain.match(/corte estado de cuenta (\d{1,2}) de ([a-z]+) de (20\d\d)/)!;
  const through = iso(Number(cut[3]), months.indexOf(cut[2]!) + 1, Number(cut[1]));
  const payments: Loan['payments'] = [];
  let paidPrincipal = 0;
  for (const line of lines) {
    const start = dateAtStart(line.text, 'dmy');
    const paid = amountAt(line, 300, 312);
    if (!start?.year || paid === null || paid <= 0) continue;
    const [fees, interest, principal] = [amountAt(line, 362, 374), amountAt(line, 423, 435), amountAt(line, 485, 497)].map((n) => Math.abs(n ?? 0)) as [number, number, number];
    payments.push({ date: iso(start.year, start.month, start.day), amount: paid, fees, interest, principal });
    paidPrincipal += principal;
  }
  const principal = amount(/saldo de capital/);
  const loan: Loan = {
    name: account.name, currency: 'MXN', through, payments, principal,
    owed: amount(/saldo total del credito/),
    annualRate: Number(plain.match(/tasa de interes (\d+\.\d+) ?%/)![1]),
    monthlyPayment: amount(/mensualidad sin relacion laboral/),
  };
  const from = payments[0]?.date ?? through;
  return [{ account, parsed: { ...result([], from, through, round2(amount(/monto de otorgamiento pesos/) - paidPrincipal), principal), loan } }];
}

export function readKnownBank(lines: Line[], owner?: string): Statement[] | null {
  const text = lines.map((l) => l.text).join('\n');
  const plain = normalize(text);
  if (/JPMorgan Chase Bank/.test(text) && /detalle de transacciones|transaction detail/.test(plain)) return chaseBank(lines);
  if (/chase\.com\/cardhelp|Chase Card Services/.test(text) && plain.includes('account activity')) return chaseCard(lines);
  if (/americanexpress\.com\.mx/.test(text)) return amexMexico(lines, owner);
  if (/MiCuenta/.test(text) && /cuenta de cheques \d/.test(plain)) return banamexChecking(lines);
  if (/BBVA/.test(text) && /TU PAGO REQUERIDO/.test(text)) return mexicanCard(lines, 'BBVA');
  if (/BBVA/.test(text) && /Detalle de Movimientos Realizados/.test(text)) return bbvaChecking(lines);
  if (/Banco Nacional de M/.test(text) && /Estado de Cuenta Mensual/.test(text)) return mexicanCard(lines, 'Banamex');
  if (/HIPOTECARIO INFONAVIT/.test(text) && plain.includes('saldo de capital')) return infonavit(lines);
  return readNu(lines) ?? readLoan(lines) ?? readHoldings(lines);
}
