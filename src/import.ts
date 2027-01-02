import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Account, Holdings, Installment, Loan, Obligation, ParsedFile, RawRow } from './types.ts';
import type { AccountFolders } from './config.ts';
import { parseCsv, parseOfx, parseTable } from './parse-table.ts';
import { type Line, parseStatementLines, readLines } from './parse-pdf.ts';
import { drawnText } from './pictures.ts';
import { yearlyRate } from './rate.ts';
import { readKnownBank, type Statement } from './banks.ts';
import { holdingsOfx, holdingsTable } from './papers.ts';
import { normalize, round2 } from './text.ts';

export interface FileReport {
  account: string;
  file: string;
  rows: number;
  /** "ok" and "off" compare the rows with the opening and closing balance printed on the statement. */
  balance: 'ok' | 'off' | 'not shown';
  balanceOffBy?: number;
  notes: string[];
  error?: string;
}

export interface ImportedRow extends RawRow { file: string }

function decode(data: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data); // common in Mexican bank exports
  }
}

export async function parseFile(name: string, data: Buffer, account: Account): Promise<ParsedFile> {
  switch (extname(name).toLowerCase()) {
    case '.pdf': return parseStatementLines(await readLines(new Uint8Array(data)), account);
    case '.ofx': case '.qfx': case '.qbo': return parseOfx(decode(data));
    case '.csv': case '.txt': case '.tsv': return parseTable(parseCsv(decode(data)), account);
    case '.xlsx': {
      const { readSheet } = await import('read-excel-file/node');
      return parseTable(await readSheet(data), account);
    }
    case '.xls': throw new Error('old Excel format. Open it and save it as .xlsx or .csv');
    default: throw new Error('unknown file type. Use CSV, Excel (.xlsx), OFX, QFX or PDF');
  }
}

/** What an account of investments has, when the file is a list of its positions. */
export async function readPositions(name: string, data: Buffer, today: string): Promise<Statement[] | null> {
  const kind = extname(name).toLowerCase();
  if (/^\.(ofx|qfx|qbo)$/.test(kind)) return holdingsOfx(decode(data), today);
  if (/^\.(csv|txt|tsv)$/.test(kind)) return holdingsTable(parseCsv(decode(data)), name, today);
  if (kind === '.xlsx') { const { readSheet } = await import('read-excel-file/node'); return holdingsTable(await readSheet(data), name, today); }
  return null;
}

/** Credit card files disagree on whether a purchase is positive or negative. Purchases must end up negative. */
export function shouldFlip(rows: RawRow[], account: Account, signIsReliable: boolean): boolean {
  if (account.flipSign !== undefined) return account.flipSign;
  if (account.type !== 'credit' || signIsReliable || !rows.length) return false;
  const payment = rows.find((r) => /\b(payment|autopay|su pago|pago recibido|pago tdc|gracias)\b/.test(normalize(r.description)));
  if (payment) return payment.amount < 0;
  return rows.filter((r) => r.amount > 0).length > rows.length / 2;
}

export function checkBalance(parsed: ParsedFile, account: Account): Pick<FileReport, 'balance' | 'balanceOffBy'> {
  const { openingBalance: open, closingBalance: close } = parsed;
  if (open === undefined || close === undefined) return { balance: 'not shown' };
  const total = parsed.rows.reduce((sum, r) => sum + r.amount, 0);
  // A card balance is money owed, so spending raises it.
  const off = round2(account.type === 'credit' ? close - (open - total) : close - (open + total));
  return Math.abs(off) < 0.01 ? { balance: 'ok' } : { balance: 'off', balanceOffBy: off };
}

/**
 * Overlapping downloads repeat transactions. For each day and amount, keep as many as the file that lists the most,
 * so two real $5 coffees in one file stay two, and the same coffee in two files stays one.
 */
export function mergeFiles(files: ImportedRow[][]): ImportedRow[] {
  const best = new Map<string, ImportedRow[]>();
  for (const rows of files) {
    const own = new Map<string, ImportedRow[]>();
    for (const row of rows) {
      const key = `${row.date}|${row.amount.toFixed(2)}`;
      own.set(key, [...(own.get(key) ?? []), row]);
    }
    for (const [key, list] of own) if (list.length > (best.get(key)?.length ?? 0)) best.set(key, list);
  }
  return [...best.values()].flat().sort((a, b) => a.date.localeCompare(b.date));
}

export interface Imported {
  account: Account;
  rows: ImportedRow[];
  /** First and last day the statements cover. Null when a file does not say. */
  from: string | null;
  through: string | null;
  /** From the newest statement. */
  obligation?: Obligation;
  /** The yearly interest of a card, from the newest statement that says it. */
  annualRate?: number;
  plans?: Installment[];
  /** The balance on the newest statement, and the days that all of them cover. */
  closing?: number;
  days: number;
  /** The last bill was paid in full, and no interest was charged. */
  paysInFull?: boolean;
}

/** The payments cover the balance before them, and there is no interest. A card without an earlier balance says nothing. */
function paidInFull({ openingBalance: open, rows }: ParsedFile): boolean {
  const interest = rows.some((r) => r.amount < 0 && /\b(interest|interes|intereses)\b/.test(normalize(r.description)));
  const paid = rows.filter((r) => r.amount > 0).reduce((n, r) => n + r.amount, 0);
  return !interest && (open === undefined || open < 1 || paid >= open - 1);
}

/** How many different days the statements cover. A file that does not say goes from its first to its last transaction. */
function daysCovered(parsed: ParsedFile[]): number {
  const spans = parsed.flatMap((p) => { const dates = p.rows.map((r) => r.date).sort(), from = p.from ?? dates[0], through = p.through ?? dates.at(-1); return from && through ? [[Date.parse(from), Date.parse(through)] as const] : []; }).sort((a, b) => a[0] - b[0]);
  let days = 0, end = -Infinity;
  for (const [from, through] of spans) { if (through > end) { days += (through - Math.max(from, end + 864e5)) / 864e5 + 1; end = through; } }
  return Math.round(days);
}

interface Source { path: string; account?: Account }

/** The lines of the PDFs read before, so that only new files take time. */
const read = new Map<string, { stamp: string; lines: Line[] }>();
async function linesOf(path: string): Promise<Line[]> {
  const { mtimeMs, size } = statSync(path), stamp = `${mtimeMs}-${size}`, before = read.get(path);
  if (before?.stamp === stamp) return before.lines;
  const lines = await readLines(new Uint8Array(readFileSync(path)));
  read.set(path, { stamp, lines });
  return lines;
}

/** Reads every file. PDFs from known banks name their own account. Other files belong to the folder they are in. */
const rateOf = (parsed: ParsedFile[]): number | undefined => parsed.toSorted((a, b) => (b.through ?? '').localeCompare(a.through ?? '')).map((p) => p.annualRate ?? p.obligation?.annualRate).find((r) => r !== undefined);
const drawn = new Map<string, number | undefined>();
async function drawnRate(path: string): Promise<number | undefined> {
  const data = readFileSync(path), key = `${path} ${data.length}`;
  if (!drawn.has(key)) drawn.set(key, await drawnText(new Uint8Array(data)).then(yearlyRate, (e) => { console.error('The interest of a statement could not be read from its picture.', (e as Error).message); return undefined; }));
  return drawn.get(key);
}

export async function importAll(statementsDir: string, folders: AccountFolders[], loose: string[], names: Record<string, string> = {}, owner?: string): Promise<{ accounts: Imported[]; loans: Loan[]; holdings: Holdings[]; files: FileReport[] }> {
  const sources: Source[] = [
    ...loose.map((path) => ({ path })),
    ...folders.flatMap(({ account, dirs }) => dirs.flatMap((dir) => readdirSync(join(statementsDir, dir)).filter((f) => !f.startsWith('.')).map((f) => ({ path: join(dir, f), account })))),
    // Screenshots are kept next to the statements, but they hold no transactions to read.
  ].filter((s) => !/\.(png|jpe?g|heic|webp)$/i.test(s.path)).sort((a, b) => a.path.localeCompare(b.path));
  const files: FileReport[] = [];
  const byAccount = new Map<string, { account: Account; perFile: ImportedRow[][]; parsed: ParsedFile[] }>();
  const loans = new Map<string, Loan>(), holdings = new Map<string, Holdings>();
  const at = new Map<ParsedFile, string>();
  const add = (account: Account, parsed: ParsedFile, file: string) => {
    at.set(parsed, file);
    const report: FileReport = { account: account.name, file, rows: parsed.rows.length, balance: 'not shown', notes: [] };
    files.push(report);
    if (parsed.loan) {
      // The payments left a bank account that is already counted, so they are not transactions here.
      report.rows = parsed.loan.payments.length;
      Object.assign(report, checkBalance(parsed, account));
      report.notes.push('loan statement, used in the dashboard only');
      if ((loans.get(account.name)?.through ?? '') < parsed.loan.through) loans.set(account.name, parsed.loan);
      return;
    }
    if (parsed.holdings) {
      // What was bought inside the account is not spending.
      report.rows = parsed.holdings.funds.length;
      if ((holdings.get(account.name)?.through ?? '') < parsed.holdings.through) holdings.set(account.name, parsed.holdings);
      return;
    }
    const entry = byAccount.get(account.name) ?? { account, perFile: [], parsed: [] };
    byAccount.set(account.name, entry);
    if (parsed.from && entry.parsed.some((p) => p.from === parsed.from && p.through === parsed.through)) {
      report.notes.push('same statement as another file, so it was counted once');
      return;
    }
    if (shouldFlip(parsed.rows, account, parsed.signIsReliable)) {
      for (const row of parsed.rows) row.amount = -row.amount;
      report.notes.push('purchases were listed as positive, so signs were reversed');
    }
    report.notes.push(...parsed.warnings);
    Object.assign(report, checkBalance(parsed, account));
    if (!parsed.rows.length && !parsed.from) report.error = 'no transactions found';
    entry.perFile.push(parsed.rows.map((r) => ({ ...r, file })));
    entry.parsed.push(parsed);
  };
  for (const { path, account } of sources) {
    try {
      const lines = extname(path).toLowerCase() === '.pdf' ? await linesOf(join(statementsDir, path)) : null;
      // A file in an account folder was put there on purpose, so the folder decides.
      const known = account ? null : lines ? readKnownBank(lines, owner) : await readPositions(path, readFileSync(join(statementsDir, path)), new Date().toISOString().slice(0, 10));
      if (known) {
        for (const s of known) {
          const given = names[s.account.name.slice(-4)];
          add(given ? { ...s.account, name: given } : s.account, s.parsed, path);
        }
      } else if (account) add(account, lines ? parseStatementLines(lines, account) : await parseFile(path, readFileSync(join(statementsDir, path)), account), path);
      else throw new Error('this bank is not recognized. Upload the file in the app, and it will ask whose it is');
    } catch (error) {
      files.push({ account: account?.name ?? '', file: path, rows: 0, balance: 'not shown', notes: [], error: error instanceof TypeError ? 'the bank may have a new layout, so nothing was read from this file. Download the transactions as CSV or OFX and upload that' : (error as Error).message });
    }
  }
  for (const { account } of folders) if (!byAccount.has(account.name)) byAccount.set(account.name, { account, perFile: [], parsed: [] });
  const accounts = [...byAccount.values()].map(({ account, perFile, parsed }): Imported => {
    const rows = mergeFiles(perFile);
    const newest = parsed.toSorted((a, b) => (a.through ?? '').localeCompare(b.through ?? '')).at(-1);
    const starts = parsed.map((p) => p.from).filter((d) => d !== undefined).sort();
    return { account, rows, from: starts[0] ?? null, through: newest?.through ?? rows.at(-1)?.date ?? null, obligation: newest?.obligation, annualRate: rateOf(parsed), plans: newest?.plans, closing: newest?.closingBalance, days: daysCovered(parsed), paysInFull: newest ? paidInFull(newest) : undefined };
  }).sort((a, b) => a.account.name.localeCompare(b.account.name));
  // Some banks draw the interest as a picture. It is read from the newest statement of each card that did not say it as text.
  for (const a of accounts) if (a.account.type === 'credit' && a.annualRate === undefined) {
    const file = byAccount.get(a.account.name)!.parsed.toSorted((x, y) => (y.through ?? '').localeCompare(x.through ?? '')).map((p) => at.get(p)!).find((f) => /\.pdf$/i.test(f));
    if (file) a.annualRate = await drawnRate(join(statementsDir, file));
  }
  for (const a of accounts) if (a.obligation && a.annualRate) a.obligation = { ...a.obligation, annualRate: a.annualRate };
  return { accounts, loans: [...loans.values()], holdings: [...holdings.values()], files };
}

/** A bank account in the statements: what it had when each month began, and on the last day they cover. The first month begins on `from`. */
export type BankMonths = { currency: Account['currency']; from: string; closing: number; starts: Record<string, number> };
export function bankMonths({ account, rows, from, through, closing }: Imported): BankMonths | undefined {
  if (account.type !== 'bank' || !from || !through || closing === undefined) return undefined;
  const before = (day: string) => Math.round((closing - rows.reduce((sum, r) => (r.date >= day && r.date <= through ? sum + r.amount : sum), 0)) * 100) / 100, starts: Record<string, number> = {};
  for (let month = from.slice(0, 7), after = new Date(Date.parse(through) + 864e5).toISOString().slice(0, 7); month <= after; month = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7)) starts[month] = before(`${month}-01`);
  return { currency: account.currency, from, closing, starts };
}
