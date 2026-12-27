import type { Account, DateOrder, Identity, ParsedFile, RawRow } from './types.ts';
import { dateAtStart, iso, normalize, parseAmount } from './text.ts';

/** Splits CSV text, including quoted fields with commas and line breaks. */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '');
  const firstLines = body.split(/\r?\n/).slice(0, 20).join('\n');
  const delimiter = [',', ';', '\t', '|']
    .map((d) => ({ d, n: firstLines.split(d).length }))
    .sort((a, b) => b.n - a.n)[0]!.d;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field.trim() === '') { quoted = true; field = ''; }
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim()));
}

// In order of preference. The posting date comes first because US and Mexican exports both carry it.
const HEADERS = {
  date: [/^(posting|posted|post) date$/, /^date$/, /^fecha( de)? operacion$/, /^fecha$/, /^fecha/, /date$/, /^dia$/],
  description: [/^descri/, /^concepto/, /^(payee|merchant|name)/, /^(comercio|establecimiento|detalle|movimiento)/, /^(memo|referencia)/],
  amount: [/^amount/, /^(importe|monto|cantidad)/],
  debit: [/^(debit|debits|debit amount|withdrawals?|money out)\b/, /^(cargos?|retiros?|debito)\b/],
  credit: [/^(credit|credits|credit amount|deposits?|money in)\b/, /^(abonos?|depositos?|credito)\b/],
  status: [/^(status|estado|estatus)$/],
};
type Column = keyof typeof HEADERS;

function findHeader(rows: unknown[][]): { index: number; columns: Partial<Record<Column, number>> } | null {
  for (let index = 0; index < Math.min(rows.length, 40); index++) {
    const cells = rows[index]!.map((c) => normalize(String(c ?? '')));
    const columns: Partial<Record<Column, number>> = {};
    for (const key of Object.keys(HEADERS) as Column[]) {
      for (const pattern of HEADERS[key]) {
        const at = cells.findIndex((c) => pattern.test(c));
        if (at >= 0) { columns[key] = at; break; }
      }
    }
    const hasMoney = columns.amount !== undefined || (columns.debit !== undefined && columns.credit !== undefined);
    if (columns.date !== undefined && hasMoney) return { index, columns };
  }
  return null;
}

/** Some banks (Wells Fargo, for example) export rows with no header line. */
function guessColumns(rows: unknown[][], order: DateOrder): Partial<Record<Column, number>> | null {
  const row = rows[0]?.map((c) => String(c ?? '')) ?? [];
  const date = row.findIndex((c) => dateAtStart(c.trim(), order));
  const amount = row.findIndex((c, i) => i !== date && /\d\.\d{2}\)?-?$/.test(c.trim()) && parseAmount(c) !== null);
  if (date < 0 || amount < 0) return null;
  const description = row
    .map((c, i) => ({ i, n: i === date || i === amount ? -1 : c.replace(/[^a-z]/gi, '').length }))
    .sort((a, b) => b.n - a.n)[0]!.i;
  return { date, amount, description };
}

function toIso(cell: unknown, order: DateOrder): string | null {
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  const d = dateAtStart(String(cell ?? '').trim(), order);
  return d?.year ? iso(d.year, d.month, d.day) : null;
}

/** Reads rows from a CSV or Excel export. */
export function parseTable(rows: unknown[][], account: Account): ParsedFile {
  const header = findHeader(rows);
  const columns = header?.columns ?? guessColumns(rows, account.dateOrder);
  if (!columns) throw new Error('could not find the date and amount columns');
  const body = rows.slice(header ? header.index + 1 : 0);

  // One date order for the whole file: the account's usual one, unless some date is impossible in it.
  const other: DateOrder = account.dateOrder === 'mdy' ? 'dmy' : 'mdy';
  const score = (order: DateOrder) => body.filter((r) => toIso(r[columns.date!], order)).length;
  const order = score(other) > score(account.dateOrder) ? other : account.dateOrder;

  const out: RawRow[] = [];
  const warnings: string[] = [];
  let unread = 0;
  for (const row of body) {
    if (columns.status !== undefined && /pend/.test(normalize(String(row[columns.status] ?? '')))) continue;
    const date = toIso(row[columns.date!], order);
    let amount: number | null = null;
    if (columns.debit !== undefined && columns.credit !== undefined) {
      const debit = parseAmount(row[columns.debit]);
      const credit = parseAmount(row[columns.credit]);
      if (debit) amount = -Math.abs(debit);
      else if (credit) amount = Math.abs(credit);
    }
    if (amount === null && columns.amount !== undefined) amount = parseAmount(row[columns.amount]);
    if (!date || amount === null) {
      // Balance lines and footers have only one of the two and are not transactions.
      if (date && columns.description !== undefined && !/balance|saldo/.test(normalize(String(row[columns.description] ?? '')))) unread++;
      else if (!date && amount !== null && String(row[columns.date!] ?? '').trim()) unread++;
      continue;
    }
    if (amount === 0) continue;
    out.push({ date, amount, description: String(row[columns.description ?? -1] ?? '').replace(/\s+/g, ' ').trim() || '(no description)' });
  }
  if (unread) warnings.push(`${unread} row${unread === 1 ? '' : 's'} could not be read`);
  return { rows: out, signIsReliable: columns.debit !== undefined && columns.credit !== undefined, warnings };
}

/** Reads OFX, QFX and QBO downloads. These always mark money out as negative. */
export function parseOfx(text: string): ParsedFile {
  const rows: RawRow[] = [];
  const warnings: string[] = [];
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const block of text.split(/<STMTTRN>/i).slice(1)) {
    const body = block.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]!;
    const tag = (name: string) => decode(body.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'))?.[1]?.trim() ?? '');
    const posted = tag('DTPOSTED');
    const amount = parseAmount(tag('TRNAMT'));
    if (!/^\d{8}/.test(posted) || amount === null) { warnings.push('1 transaction could not be read'); continue; }
    const description = [tag('NAME'), tag('MEMO')].filter((v, i, all) => v && all.indexOf(v) === i).join(' ');
    rows.push({ date: `${posted.slice(0, 4)}-${posted.slice(4, 6)}-${posted.slice(6, 8)}`, amount, description: description || '(no description)' });
  }
  const tag = (name: string) => decode(text.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'))?.[1]?.trim() ?? ''), day = (v: string) => (/^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : undefined);
  const balance = parseAmount(text.match(/<LEDGERBAL>[\s\S]*?<BALAMT>([^<\r\n]*)/i)?.[1] ?? ''), credit = /<CCSTMTRS>/i.test(text), currency = tag('CURDEF');
  const identity: Identity = { ...(tag('ORG') ? { bank: tag('ORG') } : {}), type: credit ? 'credit' : /savings/i.test(tag('ACCTTYPE')) ? 'savings' : 'checking', ...(currency === 'USD' || currency === 'MXN' ? { currency } : {}), ...(/\d{4}$/.test(tag('ACCTID')) ? { last4: tag('ACCTID').slice(-4) } : {}) };
  // A card reports what is owed as a negative balance.
  const closing = balance === null ? undefined : credit ? Math.abs(balance) : balance;
  return { rows, signIsReliable: true, warnings, identity, from: day(tag('DTSTART')), through: day(tag('DTEND')), closingBalance: closing, ...(credit && closing !== undefined ? { obligation: { full: closing, minimum: 0, owed: closing } } : {}) };
}
