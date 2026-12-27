import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Account, Currency } from './types.ts';
import type { KnownTransaction, CanceledCharge } from './classify.ts';
import { normalize } from './text.ts';

export interface Settings {
  baseCurrency: Currency;
  /** Where the person has accounts. With one country, nothing is converted. */
  countries: 'US' | 'MX' | 'both';
  weekStartsOn: 'monday' | 'sunday';
  /** Pesos per dollar, used only for days when no published rate could be downloaded. */
  fallbackRate: number | null;
  /** Shown at the top of the report. */
  note?: string;
  /** What the app calls the person. */
  name?: string;
  /** Your name as banks print it. Transfers that name you are between your own accounts. */
  owner?: string;
  /** Nicer account names, by the last four digits, for example { "1234": "US - Blue card" }. */
  names?: Record<string, string>;
  /** Transactions you have explained, for example a mortgage the bank only calls "payment to third parties". */
  known?: KnownTransaction[];
  /** Subscriptions you canceled. A charge after `since` is flagged. */
  canceled?: CanceledCharge[];
  accounts: Record<string, Partial<Omit<Account, 'name'>>>;
}

export function saveSettings(root: string, settings: Settings): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'settings.json'), JSON.stringify(settings, null, 2));
}

export function loadSettings(root: string): Settings {
  const defaults: Settings = { baseCurrency: 'USD', countries: 'US', weekStartsOn: 'monday', fallbackRate: null, accounts: {} };
  const file = join(root, 'settings.json');
  return existsSync(file) ? { ...defaults, ...JSON.parse(readFileSync(file, 'utf8')) } : defaults;
}

/** "MX - BBVA credit" says it all: Mexico, pesos, credit card. settings.json can override any part. */
export function accountFromFolder(name: string, overrides: Partial<Omit<Account, 'name'>> = {}): Account {
  const plain = normalize(name);
  const country = overrides.country ?? (/^(mx|mexico)\b/.test(plain) ? 'MX' : /^(us|usa)\b/.test(plain) ? 'US' : undefined);
  if (!country) throw new Error(`The account folder "${name}" must start with "US" or "MX", for example "US - ${name}".`);
  const mexican = country === 'MX';
  return {
    name,
    country,
    currency: overrides.currency ?? (/\b(usd|dolares|dollars)\b/.test(plain) ? 'USD' : mexican ? 'MXN' : 'USD'),
    type: overrides.type ?? (/\b(credit|credito|tarjeta|card|tdc|amex)\b/.test(plain) && !/\b(debit|debito)\b/.test(plain) ? 'credit' : 'bank'),
    dateOrder: overrides.dateOrder ?? (mexican ? 'dmy' : 'mdy'),
    flipSign: overrides.flipSign,
  };
}

export interface AccountFolders { account: Account; dirs: string[] }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const subfolders = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort();

/** Every month folder that exists, as paths under statements/, for example "2026/11 - November". */
function monthFolders(statementsDir: string): string[] {
  return subfolders(statementsDir).filter((y) => /^\d{4}$/.test(y))
    .flatMap((year) => subfolders(join(statementsDir, year)).filter((m) => /^(0?[1-9]|1[0-2])(?!\d)/.test(m)).map((month) => join(year, month)));
}

/** Finds account folders inside each month. The same account in several months is one account. */
export function findAccounts(statementsDir: string, settings: Settings): AccountFolders[] {
  if (!existsSync(statementsDir)) return [];
  const found = new Map<string, AccountFolders>();
  for (const month of monthFolders(statementsDir)) {
    for (const folder of subfolders(join(statementsDir, month))) {
      const name = folder.normalize('NFC');
      const key = normalize(name);
      const entry = found.get(key) ?? { account: accountFromFolder(name, settings.accounts[name]), dirs: [] };
      entry.dirs.push(join(month, folder));
      found.set(key, entry);
    }
  }
  return [...found.values()].sort((a, b) => a.account.name.localeCompare(b.account.name));
}

/** Statement files sitting outside an account folder, which would otherwise be skipped without a word. */
export function misplacedFiles(statementsDir: string): string[] {
  if (!existsSync(statementsDir)) return [];
  const years = subfolders(statementsDir).filter((y) => /^\d{4}$/.test(y));
  const stray = subfolders(statementsDir).filter((f) => !years.includes(f));
  const files = ['', ...years, ...years.flatMap((y) => subfolders(join(statementsDir, y)).map((m) => join(y, m)))].flatMap((dir) =>
    readdirSync(join(statementsDir, dir), { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => join(dir, e.name)));
  return [...stray, ...files];
}

/** The folder of a month, such as "2026/12 - December". It is made when it does not exist. */
export function monthFolder(statementsDir: string, month: string): string {
  const [year, number] = month.split('-') as [string, string];
  const existing = existsSync(statementsDir) ? monthFolders(statementsDir).find((f) => f.startsWith(year) && parseInt(f.slice(5), 10) === Number(number)) : undefined;
  const folder = existing ?? join(year, `${number} - ${MONTHS[Number(number) - 1]}`);
  mkdirSync(join(statementsDir, folder), { recursive: true });
  return folder;
}
