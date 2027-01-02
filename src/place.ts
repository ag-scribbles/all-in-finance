// Finds out whose statement a file is and what month it belongs to, and puts it in that month's folder.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { readKnownBank, type Statement } from './banks.ts';
import { accountFromFolder, findAccounts, monthFolder, type Settings } from './config.ts';
import { checkBalance, parseFile, readPositions, shouldFlip } from './import.ts';
import { readLines } from './parse-pdf.ts';
import { normalize } from './text.ts';
import { Unclear } from './papers.ts';
import type { Account, Currency, Holdings, Identity, Loan, ParsedFile } from './types.ts';

export const FILES = /\.(pdf|csv|tsv|txt|xlsx|ofx|qfx|qbo)$/i;

/** What the person says about a file from a bank that is not recognized. */
export type Answer = { bank: string; type: 'checking' | 'savings' | 'credit'; country: 'US' | 'MX'; currency: Currency; last4: string };
/** A loan or an investment: it changes what the person owes or has, not what they spend. */
export type Paper = { loan: Loan } | { holdings: Holdings };
export type Placed =
  | { state: 'filed'; folder: string; accounts: string[]; count: number; from: string | null; through: string; balance: 'ok' | 'off' | 'not shown'; offBy?: number; currencies: Currency[]; papers?: Paper[] }
  | { state: 'again'; folder: string; papers?: Paper[] }
  | { state: 'ask'; guess: Partial<Answer>; why?: string };

const BANKS: [name: string, words: RegExp, country?: 'US' | 'MX'][] = [
  ['Bank of America', /bank of america|bankofamerica/, 'US'], ['Wells Fargo', /wells ?fargo/, 'US'], ['Capital One', /capital ?one/, 'US'], ['Discover', /discover (bank|card|it)|discover\.com/, 'US'], ['U.S. Bank', /u\.?s\.? bank\b|usbank/, 'US'], ['PNC', /\bpnc\b/, 'US'], ['TD Bank', /\btd bank\b/, 'US'], ['Ally', /\bally (bank|financial)\b/, 'US'], ['SoFi', /\bsofi\b/, 'US'], ['Navy Federal', /navy federal/, 'US'], ['USAA', /\busaa\b/, 'US'], ['Truist', /\btruist\b/, 'US'], ['Fifth Third', /fifth third/, 'US'], ['Charles Schwab', /charles schwab/, 'US'], ['Chime', /\bchime\b/, 'US'], ['Synchrony', /synchrony/, 'US'], ['Barclays', /barclays/, 'US'], ['Chase', /\bchase\b/, 'US'],
  ['Banorte', /banorte/, 'MX'], ['Scotiabank', /scotiabank/, 'MX'], ['Inbursa', /inbursa/, 'MX'], ['Banregio', /banregio/, 'MX'], ['Hey Banco', /hey,? ?banco/, 'MX'], ['Nu', /\bnu (mexico|bn)\b|nu\.com\.mx/, 'MX'], ['Banco Azteca', /banco azteca/, 'MX'], ['BanCoppel', /bancoppel/, 'MX'], ['Afirme', /\bafirme\b/, 'MX'], ['BanBajio', /banbajio|banco del bajio/, 'MX'], ['Banamex', /banamex/, 'MX'], ['BBVA', /\bbbva\b/, 'MX'],
  ['Santander', /santander/], ['HSBC', /\bhsbc\b/], ['Citi', /\bciti(bank)?\b/], ['American Express', /american ?express|\bamex\b/],
];

/** A first guess from the text and the file name. The person confirms it. */
export function guess(text: string, file: string): Partial<Answer> {
  const plain = normalize(text), all = `${normalize(file).replace(/[_-]+/g, ' ')} ${plain}`, bank = BANKS.find(([, words]) => words.test(all));
  const spanish = (plain.match(/\b(saldo|cargos?|abonos?|fecha|cuenta|periodo|pesos|retiros?)\b/g)?.length ?? 0) > (plain.match(/\b(balance|date|account|withdrawals?|deposits?|statement|payment)\b/g)?.length ?? 0);
  const country = bank?.[2] ?? (spanish ? 'MX' : 'US');
  // A list of transactions names other accounts in its lines, such as "credit card payment", so only a PDF's own text and the file name count.
  const pdf = /\.pdf$/i.test(file), named = normalize(file).replace(/[_-]+/g, ' ');
  const credit = (pdf && /credit limit|minimum payment|credit card statement|limite de credito|pago minimo|tarjeta de credito/.test(plain)) || /credit card|\bcard\b|tarjeta|\btdc\b/.test(named);
  const last4 = (pdf ? /(?:account|card|cuenta|tarjeta|contrato)[^\d\n]{0,40}([\dx*•][\dx*• -]*)(?![\d.,]*\d)/i.exec(text)?.[1]?.match(/(\d{4})[ -]*$/)?.[1] : undefined) ?? /(?:^|\D)(\d{4})(?:\D|$)/.exec(file.replace(/20\d\d/g, ''))?.[1];
  return { ...(bank ? { bank: bank[0] } : {}), type: credit ? 'credit' : /savings|ahorro/.test(plain) && !/checking|cheques/.test(plain) ? 'savings' : 'checking', country, currency: country === 'MX' ? 'MXN' : 'USD', ...(last4 ? { last4 } : {}) };
}

/** The folder of an account, such as "US - Wells Fargo checking 1234". Its name says the country, the kind and the currency. */
export function accountName(a: Answer): string {
  const bank = a.bank.normalize('NFC').replace(/[^\p{L}\p{N} .&'-]+/gu, ' ').replace(/\b(credit|credito|card|tarjeta|debit|debito|tdc)\b/gi, ' ').replace(/\s+/g, ' ').replace(/^[ .-]+|[ .-]+$/g, '').slice(0, 40) || 'Bank';
  const foreign = a.country === 'MX' && a.currency === 'USD' ? ' USD' : '';
  return `${a.country} - ${bank} ${{ checking: 'checking', savings: 'savings', credit: 'credit card' }[a.type]}${foreign}${/^\d{4}$/.test(a.last4) ? ` ${a.last4}` : ''}`;
}

const last = (parsed: ParsedFile): string | undefined => parsed.through ?? parsed.rows.map((r) => r.date).sort().at(-1);

function everyFile(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') ? [] : e.isDirectory() ? everyFile(join(dir, e.name)) : [join(dir, e.name)])) : [];
}

/** Files a statement, or asks whose it is when the bank is not recognized. Nothing is kept when it cannot be read. */
export async function place(root: string, name: string, data: Buffer, settings: Settings, today: string, answer?: Answer): Promise<Placed> {
  const statements = join(root, 'statements'), hash = createHash('sha256').update(data).digest('hex');
  const same = everyFile(statements).find((f) => statSync(f).size === data.length && createHash('sha256').update(readFileSync(f)).digest('hex') === hash);
  const pdf = /\.pdf$/i.test(name), lines = pdf ? await readLines(new Uint8Array(data)) : null;
  let known: Statement[] | null = null;
  // A new layout of a known bank is read like any other.
  if (!answer || same) try { known = lines ? readKnownBank(lines, settings.owner) : await readPositions(name, data, today); } catch (e) { if (e instanceof Unclear && !same) throw e; }
  const papers = (known ?? []).flatMap(({ parsed: p }): Paper[] => (p.loan ? [{ loan: p.loan }] : p.holdings ? [{ holdings: p.holdings }] : []));
  if (same) return { state: 'again', folder: same.slice(statements.length + 1).replace(/[/\\][^/\\]*$/, ''), ...(papers.length ? { papers } : {}) };

  const save = (parts: string[], results: { account: Account; parsed: ParsedFile }[]): Placed => {
    const through = results.map((r) => last(r.parsed)).filter((d) => d !== undefined).sort().at(-1)!;
    if (through > `${Number(today.slice(0, 4)) + 1}` || through < '2000') throw new Error('its dates do not look right, so it was not added');
    const month = monthFolder(statements, through.slice(0, 7)), target = join(statements, month, ...parts), ext = extname(name);
    mkdirSync(target, { recursive: true });
    let to = join(target, name);
    for (let i = 2; existsSync(to); i++) to = join(target, `${name.slice(0, -ext.length)} (${i})${ext}`);
    writeFileSync(to, data);
    const checks = results.map((r) => checkBalance(r.parsed, r.account)), off = checks.find((c) => c.balance === 'off');
    return {
      state: 'filed', folder: join(month, ...parts).replaceAll('\\', '/'), accounts: results.map((r) => settings.names?.[r.account.name.slice(-4)] ?? r.account.name), count: results.reduce((n, r) => n + (r.parsed.loan?.payments.length ?? r.parsed.holdings?.funds.length ?? r.parsed.rows.length), 0),
      from: results.map((r) => r.parsed.from).filter((d) => d !== undefined).sort()[0] ?? null, through, balance: off ? 'off' : checks.every((c) => c.balance === 'ok') ? 'ok' : 'not shown', ...(off ? { offBy: off.balanceOffBy } : {}), currencies: [...new Set(results.map((r) => r.account.currency))], ...(papers.length ? { papers } : {}),
    };
  };

  if (!answer && known?.length && known.some((s) => s.parsed.rows.length || s.parsed.loan || s.parsed.from)) return save([], known);
  const text = lines ? lines.map((l) => l.text).join('\n') : data.toString('latin1').slice(0, 20_000);
  const found = guess(text, name), identity: Identity = /\.(ofx|qfx|qbo)$/i.test(name) ? (await parseFile(name, data, accountFromFolder('US - x'))).identity ?? {} : {};
  const merged: Partial<Answer> = { ...found, ...identity, ...(identity.currency ? { country: identity.currency === 'MXN' ? 'MX' : 'US' } : {}) };
  let account: Account | undefined;
  if (answer) account = accountFromFolder(accountName(answer));
  else if (merged.last4) {
    // Another statement of an account that was named before.
    const type = merged.type === 'credit' ? 'credit' : 'bank', fits = findAccounts(statements, settings).filter(({ account: a }) => a.name.endsWith(` ${merged.last4}`) && a.type === type && (!merged.bank || normalize(a.name).includes(normalize(merged.bank))));
    if (fits.length === 1) account = fits[0]!.account;
  }
  if (!account) return { state: 'ask', guess: merged };
  const parsed = await parseFile(name, data, account);
  if (!parsed.rows.length || !last(parsed)) throw new Error('no transactions were found in it. Download the same statement from the bank as CSV, OFX or QFX, and upload that');
  // The same sign check as when everything is read, so the balance is compared the right way.
  if (shouldFlip(parsed.rows, account, parsed.signIsReliable)) for (const row of parsed.rows) row.amount = -row.amount;
  return save([account.name], [{ account, parsed }]);
}
