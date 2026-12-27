// One file with everything a person has in the app, to keep safe or to move between the phone and the computer.
// It is a zip of their folder, so it can also be opened without the app.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { Problem } from './model.ts';
import { Workbook } from './workbook.ts';

export const BACKUP_LIMIT = 300 * 1024 * 1024;
const WORKBOOK = 'All-in finance.xlsx', NAMES = ['settings.json', 'setup.json', 'requests.json', 'rules.json', WORKBOOK], FOLDERS = ['statements/', 'data/', 'reports/'];

/** Only what the app itself writes. The daily copies stay behind, and so does the report, which is made again from the statements. */
const belongs = (name: string): boolean => (NAMES.includes(name) || FOLDERS.some((f) => name.startsWith(f))) && !name.endsWith('/')
  && !name.startsWith('data/backups/') && !name.startsWith('data/before restore') && name !== 'reports/weekly-report.html' && !/[\\\0:]/.test(name)
  && name.split('/').every((part) => part && !part.startsWith('.') && !part.startsWith('~$'));

function everything(root: string): Record<string, Uint8Array> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  return Object.fromEntries(files.map((f) => [relative(root, f).split(sep).join('/'), f] as const).filter(([name]) => belongs(name)).map(([name, f]) => [name, new Uint8Array(readFileSync(f))]));
}

const dateFile = (root: string) => join(root, 'data', 'last-backup.json');
export function lastBackup(root: string): string | null {
  return existsSync(dateFile(root)) ? (JSON.parse(readFileSync(dateFile(root), 'utf8')) as { date: string }).date : null;
}

export function packed(root: string, today: string): Uint8Array {
  const files = everything(root);
  if (!files['settings.json'] && !files[WORKBOOK]) throw new Problem('There is nothing to save yet.');
  const bytes = zipSync(files, { level: 6 });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(dateFile(root), JSON.stringify({ date: today }));
  return bytes;
}

/** Replaces everything with what is in the backup. It is checked first, so a wrong file changes nothing. */
export function restore(root: string, bytes: Uint8Array): void {
  const wrong = () => new Problem('That is not a backup of All-in finance.');
  let found: Record<string, Uint8Array>, total = 0;
  try {
    found = unzipSync(bytes, { filter: (f) => { total += f.originalSize; if (total > BACKUP_LIMIT) throw new Problem('That backup is too big.'); return !f.name.endsWith('/'); } });
  } catch (e) { throw e instanceof Problem ? e : wrong(); }
  // Someone may have zipped the whole folder by hand, so everything can be one folder deeper.
  const settings = Object.keys(found).filter((n) => /^([^/]+\/)?settings\.json$/.test(n)).sort((a, b) => a.length - b.length)[0];
  if (!settings) throw wrong();
  const inside = settings.slice(0, -'settings.json'.length);
  const files = Object.entries(found).filter(([n]) => n.startsWith(inside)).map(([n, data]) => [n.slice(inside.length), data] as const).filter(([n]) => belongs(n));
  try {
    for (const [name, data] of files) if (name.endsWith('.json')) JSON.parse(new TextDecoder().decode(data));
    const workbook = files.find(([n]) => n === WORKBOOK);
    if (workbook) { new Workbook(workbook[1]).close(); if (!files.some(([n]) => n === 'setup.json')) throw wrong(); }
  } catch { throw new Problem('That backup is damaged. Nothing was changed.'); }
  if (existsSync(join(root, `~$${WORKBOOK}`))) throw new Problem('The workbook is open in Excel. Close it there, then try again.');

  const before = everything(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  if (Object.keys(before).length) writeFileSync(join(root, 'data', 'before restore.zip'), zipSync(before, { level: 6 }));
  for (const name of Object.keys(before)) rmSync(join(root, name), { force: true });
  rmSync(join(root, 'reports', 'weekly-report.html'), { force: true });
  for (const [name, data] of files) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), data); }
}
