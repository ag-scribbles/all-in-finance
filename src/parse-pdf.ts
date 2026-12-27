import type { Account, Obligation, ParsedFile, RawRow } from './types.ts';
import { addDays, dateAtStart, iso, normalize, parseAmount } from './text.ts';

/** pdf.js warns that it cannot draw pages without an extra package. Only the text is needed, so that is hidden. */
async function loadPdfJs() {
  const { warn, log } = console;
  console.warn = console.log = () => {};
  try {
    return await import('pdfjs-dist/legacy/build/pdf.mjs');
  } finally {
    Object.assign(console, { warn, log });
  }
}

interface Word { text: string; left: number; right: number }
export interface Line { words: Word[]; text: string }

export async function pdfLines(data: Uint8Array): Promise<Line[]> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({ data, verbosity: 0, useSystemFonts: false });
  const doc = await task.promise;
  const lines: Line[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const items = (await page.getTextContent()).items
      .flatMap((i) => {
        if (!('str' in i) || !i.str.trim()) return [];
        // Some PDFs store a whole row as one piece of text, so split it and estimate where each word sits.
        const perChar = i.width / i.str.length;
        const x = i.transform[4] as number;
        return [...i.str.matchAll(/\S+/g)].map((m) => ({
          text: m[0], left: x + m.index * perChar, right: x + (m.index + m[0].length) * perChar, y: i.transform[5] as number, h: i.height || 8,
        }));
      })
      .sort((a, b) => b.y - a.y || a.left - b.left);
    let group: typeof items = [];
    const flush = () => {
      if (!group.length) return;
      group.sort((a, b) => a.left - b.left);
      // Join pieces that touch, so "1,2" + "34.56" is one word again.
      const words: Word[] = [];
      for (const item of group) {
        const last = words.at(-1);
        // Some banks print bold text twice in the same spot.
        if (last && last.text === item.text && Math.abs(last.left - item.left) < 1.5) continue;
        const loneSign = last && /^[-+(]?\$?[-+]?$/.test(last.text) && /^[\d$]/.test(item.text);
        if (last && (loneSign || item.left - last.right < item.h * 0.12)) { last.text += item.text; last.right = item.right; }
        else words.push({ text: item.text, left: item.left, right: item.right });
      }
      lines.push({ words, text: words.map((w) => w.text).join(' ').replace(/\s+/g, ' ') });
      group = [];
    };
    for (const item of items) {
      if (group.length && Math.abs(group[0]!.y - item.y) > Math.max(2, item.h * 0.35)) flush();
      group.push(item);
    }
    flush();
  }
  await task.destroy();
  return lines;
}

type ColumnKind = 'out' | 'in' | 'balance' | 'amount';
const COLUMN_WORDS: [ColumnKind, RegExp][] = [
  ['balance', /\b(balance|saldo)\b/],
  ['out', /\b(cargos?|retiros?|withdrawals?|debits?|subtractions)\b/],
  ['in', /\b(abonos?|depositos?|deposits?|credits?|additions)\b/],
  ['amount', /\b(amount|importe|monto)\b/],
];

// Many US statements list deposits and withdrawals under separate headings.
const SECTION_IN = /^(deposits?( and (other )?(additions|credits))?|electronic deposits|other credits|payments?(,| and)( other)? credits|depositos|abonos)\b/;
const SECTION_OUT = /^((electronic|atm|other|atm & debit card|atm and debit card)? ?withdrawals?|withdrawals and other (debits|subtractions)|checks( paid)?|(service )?fees|purchases?|purchases and adjustments|other debits|retiros|cargos|compras)\b/;
const AMOUNT = /^[-+(]?\s*\$?\s*[-+]?(\d{1,3}(,\d{3})+|\d+)\.\d{2}\)?\s*[-+]?(\s*(CR|DR))?$/i;

function columnsIn(line: Line): { kind: ColumnKind; center: number; right: number }[] {
  return line.words.flatMap((w) => {
    const kind = COLUMN_WORDS.find(([, re]) => re.test(normalize(w.text)))?.[0];
    return kind && w.text.length < 30 ? [{ kind, center: (w.left + w.right) / 2, right: w.right }] : [];
  });
}

const OPENING = /(beginning|opening|previous|starting) balance|saldo (anterior|inicial|previo)/;
const CLOSING = /(ending|closing|new) balance|saldo (final|al corte|nuevo|actual)|nuevo saldo/;

/** Finds the end of the statement period, used when transaction dates have no year. */
function statementEnd(lines: Line[], account: Account): string | null {
  const all: string[] = [];
  const period: string[] = [];
  for (const { text } of lines) {
    const dates: string[] = [];
    for (let i = 0; i < text.length; i++) {
      if (i && /[a-z0-9]/i.test(text[i - 1]!)) continue;
      const d = dateAtStart(text.slice(i), account.dateOrder);
      if (d?.year && d.year >= 2000) { dates.push(iso(d.year, d.month, d.day)); i += d.length - 1; }
    }
    all.push(...dates);
    if (/period|corte|closing|through|ending|statement date| al /.test(normalize(text))) period.push(...dates);
  }
  return (period.length ? period : all).sort().at(-1) ?? null;
}

export function parseStatementLines(lines: Line[], account: Account): ParsedFile {
  const end = statementEnd(lines, account);
  const rows: RawRow[] = [];
  const warnings: string[] = [];
  let columns: ReturnType<typeof columnsIn> = [];
  let section: -1 | 1 | null = null;
  let unread = 0;
  let noYear = 0;
  let unsigned = 0;
  let labelled = 0; // rows whose sign came from a column or a section heading
  let current: RawRow | null = null;
  let margin = 0; // where the date of the current row starts
  let openingBalance: number | undefined;
  let closingBalance: number | undefined;

  for (const line of lines) {
    const plain = normalize(line.text);
    const money = line.words.filter((w) => AMOUNT.test(w.text));

    if (money.length) {
      const value = parseAmount(money.at(-1)!.text)!;
      if (OPENING.test(plain)) { openingBalance ??= value; current = null; continue; }
      if (CLOSING.test(plain)) { closingBalance = value; current = null; continue; }
    }

    const found = columnsIn(line);
    const kinds = new Set(found.map((c) => c.kind)).size;
    if (!money.length && line.words.length <= 16 && (kinds >= 2 || (kinds === 1 && /\b(date|fecha)\b/.test(plain)))) {
      columns = found;
      current = null;
      continue;
    }
    const start = dateAtStart(line.text, account.dateOrder);
    if (!start) {
      const heading = !money.length && line.words.length <= 8;
      if (heading && /(transaction|account) (detail|history|activity)|detalle de/.test(plain)) { section = null; current = null; }
      else if (heading && SECTION_IN.test(plain)) { section = 1; current = null; }
      else if (heading && SECTION_OUT.test(plain)) { section = -1; current = null; }
      else if (/^(total|subtotal)\b/.test(plain)) current = null;
      // Mexican statements wrap the payee onto the next line, under the payee. A line that starts further left is something else.
      else if (current && line.words[0]!.left > margin + 5 && !money.length && current.description.length < 120 && !/^(pagina|page)\b/.test(plain)) current.description += ` ${line.text}`;
      else current = null;
      continue;
    }
    current = null;
    if (!money.length) { if (/\d\.\d{2}\b/.test(line.text)) unread++; continue; }

    let year = start.year;
    if (!year) {
      if (!end) { noYear++; continue; }
      year = Number(end.slice(0, 4));
      if (iso(year, start.month, start.day) > addDays(end, 7)) year--;
    }

    let amount: number | null = null;
    let signed = false;
    const useColumns = columns.some((c) => c.kind === 'out' || c.kind === 'in' || c.kind === 'amount');
    for (const word of money) {
      const value = parseAmount(word.text)!;
      let kind: ColumnKind = 'amount';
      if (useColumns) {
        const distance = (c: (typeof columns)[number]) => Math.min(Math.abs(c.right - word.right), Math.abs(c.center - (word.left + word.right) / 2));
        kind = columns.reduce((best, c) => (distance(c) < distance(best) ? c : best)).kind;
      }
      if (kind === 'balance' || amount !== null) continue;
      if (kind === 'out') { amount = -Math.abs(value); signed = true; labelled++; }
      else if (kind === 'in') { amount = Math.abs(value); signed = true; labelled++; }
      else if (section !== null && (account.type === 'credit' || !/[-+(]/.test(word.text))) { amount = section * Math.abs(value); signed = true; labelled++; }
      else { amount = value; signed = /[-+(]|CR|DR/i.test(word.text); }
    }
    if (amount === null) { unread++; continue; }
    if (amount === 0) continue;
    if (!signed) unsigned++;

    const firstMoney = money[0]!;
    let description = line.words.filter((w) => w.right <= firstMoney.left).map((w) => w.text).join(' ').slice(start.length).trim();
    const second = dateAtStart(description, account.dateOrder); // posting date after the transaction date
    if (second) description = description.slice(second.length).trim();
    current = { date: iso(year, start.month, start.day), amount, description: description || '(no description)' };
    rows.push(current);
    margin = line.words[0]!.left;
  }

  if (unread) warnings.push(`${unread} line${unread === 1 ? '' : 's'} looked like a transaction but could not be read`);
  if (noYear) warnings.push(`${noYear} line${noYear === 1 ? '' : 's'} skipped because the statement shows no year`);
  if (unsigned && account.type === 'bank') warnings.push(`${unsigned} amount${unsigned === 1 ? '' : 's'} had no sign, so money in and money out may be swapped`);
  const period = statementPeriod(lines, account);
  return { rows, signIsReliable: account.type === 'bank' || labelled >= rows.length, openingBalance, closingBalance, warnings, ...period, ...(account.type === 'credit' ? { obligation: askedFor(lines, account, closingBalance) } : {}) };
}

/** Every full date in a text. */
function datesIn(text: string, account: Account): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (i && /[a-z0-9]/i.test(text[i - 1]!)) continue;
    const d = dateAtStart(text.slice(i), account.dateOrder);
    if (d?.year && d.year >= 2000) { out.push(iso(d.year, d.month, d.day)); i += d.length - 1; }
  }
  return out;
}

/** The days a statement covers, from a line such as "Statement period 11/20/2026 - 12/19/2026". */
export function statementPeriod(lines: Line[], account: Account): { from?: string; through?: string } {
  for (const { text } of lines) {
    const dates = datesIn(text, account), [from, through] = dates;
    if (dates.length !== 2 || !from || !through) continue;
    const days = (Date.parse(through) - Date.parse(from)) / 864e5;
    if (days >= 20 && days <= 100) return { from, through };
  }
  const closing = lines.find((l) => /(closing|statement|corte) ?(date)?/.test(normalize(l.text)) && !/due|limite|next|proxim/.test(normalize(l.text)) && datesIn(l.text, account).length === 1);
  return closing ? { through: datesIn(closing.text, account)[0]! } : {};
}

/** What the statement of a card asks for. The number can be beside its label or under it. */
function askedFor(lines: Line[], account: Account, closing: number | undefined): Obligation | undefined {
  const find = <T>(label: RegExp, read: (words: Word[], at: number) => T | null): T | null => {
    for (let i = 0; i < lines.length; i++) {
      if (!label.test(normalize(lines[i]!.text))) continue;
      const first = normalize(lines[i]!.text).match(label)![0].split(' ')[0]!, word = lines[i]!.words.find((w) => normalize(w.text).includes(first)), at = word?.left ?? 0;
      for (const words of [lines[i]!.words.filter((w) => w.left >= at), lines[i + 1]?.words ?? []]) { const v = read(words, at); if (v !== null) return v; }
    }
    return null;
  };
  const money = (words: Word[], at: number): number | null => { const w = words.filter((x) => AMOUNT.test(x.text) && x.left >= at - 20).sort((a, b) => a.left - b.left)[0]; return w ? parseAmount(w.text) : null; };
  const date = (words: Word[]): string | null => datesIn(words.map((w) => w.text).join(' '), account)[0] ?? null;
  const full = closing ?? find(/new balance|pago para no generar intereses/, money);
  if (full === null || full === undefined) return undefined;
  const due = find(/payment due date|due date|fecha limite de pago/, date), minimum = find(/minimum (payment|amount)|pago minimo/, money);
  const rate = lines.map((l) => (/purchase|compras|annual percentage rate|tasa/.test(normalize(l.text)) ? /(\d{1,3}\.\d{1,2}) ?%/.exec(l.text)?.[1] : undefined)).find(Boolean);
  return { ...(due ? { due } : {}), full: Math.max(0, full), minimum: Math.max(0, minimum ?? 0), owed: Math.max(0, full), ...(rate ? { annualRate: Number(rate) } : {}) };
}

export async function readLines(data: Uint8Array): Promise<Line[]> {
  let lines: Line[];
  try {
    lines = await pdfLines(data);
  } catch (error) {
    if ((error as Error).name === 'PasswordException') throw new Error('this PDF has a password. Open it in Preview, export it without the password, and use that copy');
    throw error;
  }
  if (!lines.length) throw new Error('this PDF has no text (it looks like a scan). Download the original from the bank instead');
  return lines;
}
