// Reads every statement in the folder and writes what they say: reports/all-transactions.csv, statements.json, cards.json and weekly-report.html.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Rules } from './classify.ts';
import { findAccounts, loadSettings, misplacedFiles } from './config.ts';
import { loadRates, type Rates } from './fx.ts';
import { bankMonths, importAll, type Imported } from './import.ts';
import { ledgerCsv, reportHtml } from './report.ts';
import { summarize, type Summary, toTransactions } from './summary.ts';
import type { Holdings, Loan } from './types.ts';

const project = join(dirname(fileURLToPath(import.meta.url)), '..');
export const rulesOf = (root: string): Rules => JSON.parse(readFileSync(existsSync(join(root, 'rules.json')) ? join(root, 'rules.json') : join(project, 'rules.json'), 'utf8')) as Rules;

export type Reading = { summary: Summary | null; accounts: Imported[]; loans: Loan[]; holdings: Holdings[]; problems: string[] };

export async function readStatements(root: string, today: string, load: typeof loadRates = loadRates): Promise<Reading> {
  const settings = loadSettings(root), statements = join(root, 'statements'), folders = findAccounts(statements, settings);
  const { accounts, loans, holdings, files } = await importAll(statements, folders, misplacedFiles(statements), settings.names, settings.owner);
  const problems = files.flatMap((f) => (f.error ? [`${f.file}: ${f.error}`] : f.balance === 'off' ? [`${f.file}: the amounts read are ${Math.abs(f.balanceOffBy!).toFixed(2)} away from the balance on the statement, so some lines may be missing or wrong`] : []));
  const dates = accounts.flatMap((i) => i.rows.map((r) => r.date)).sort();
  if (!dates.length) return { summary: null, accounts, loans, holdings, problems };
  let rates: Rates = {}, problem: string | undefined;
  // Someone with one currency needs no rates, so nothing is downloaded.
  if (settings.countries === 'both') ({ rates, problem } = await load(join(root, 'data', 'fx.json'), dates[0]!, dates.at(-1)!, today));
  const fallback = settings.countries === 'both' ? settings.fallbackRate : 1;
  const summary = summarize({ imported: accounts, files, settings, rates, today, ratesProblem: problem, rules: rulesOf(root), transactions: accounts.flatMap((i) => toTransactions(i.account, i.rows, rates, fallback)) });
  const reports = join(root, 'reports'), save = (name: string, content: string) => writeFileSync(join(reports, name), content);
  mkdirSync(reports, { recursive: true });
  save('weekly-report.html', reportHtml(summary, settings.countries === 'both'));
  save('all-transactions.csv', ledgerCsv(summary));
  // The app uses these dates to say when the next statement is ready.
  save('statements.json', JSON.stringify(accounts.filter((i) => i.through).map((i) => ({ account: i.account.name, through: i.through, bank: i.account.type === 'bank' ? bankMonths(i) ?? null : undefined })), null, 1));
  // What each card asks for, for the payments and installments in the app.
  save('cards.json', JSON.stringify(accounts.filter((i) => i.account.type === 'credit' && i.through && i.obligation).map((i) => ({ account: i.account.name, closes: i.through, due: i.obligation?.due, full: i.obligation?.full ?? 0, minimum: i.obligation?.minimum ?? 0, owed: i.obligation?.owed ?? 0, plans: i.plans ?? [] })), null, 1));
  return { summary, accounts, loans, holdings, problems };
}
