// The person's folder on the phone. The app reads and writes files as it does on a computer. Here they live in memory,
// and after each question the changed ones are kept in the browser's own database (IndexedDB), all together or not at all.
import { Buffer } from 'buffer';
import { dirname, join } from 'node:path';

type File = { data: Uint8Array; mtimeMs: number };
let files = new Map<string, File>(), folders = new Set<string>(['/']);
const changed = new Set<string>();
let clock = 0;

const pathOf = (p: string | URL): string => (typeof p === 'string' ? join('/', p) : decodeURIComponent(p.pathname));
const missing = (p: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });
const put = (path: string, data: Uint8Array): void => { clock = Math.max(Date.now(), clock + 1); files.set(path, { data, mtimeMs: clock }); };

export function existsSync(p: string | URL): boolean { const path = pathOf(p); return files.has(path) || folders.has(path); }
export function mkdirSync(p: string, _options?: unknown): void { for (let path = pathOf(p); !folders.has(path); path = dirname(path)) folders.add(path); }
export function readFileSync(p: string | URL, encoding?: string): string | Buffer {
  const path = pathOf(p), file = files.get(path);
  if (!file) throw missing(path);
  return encoding ? new TextDecoder().decode(file.data) : Buffer.from(file.data);
}
export function writeFileSync(p: string, content: string | Uint8Array): void {
  const path = pathOf(p);
  if (!folders.has(dirname(path))) throw missing(path);
  put(path, typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content));
  changed.add(path);
}
export function rmSync(p: string, options: { force?: boolean; recursive?: boolean } = {}): void {
  const path = pathOf(p);
  if (files.delete(path)) { changed.add(path); return; }
  if (options.recursive && folders.has(path)) {
    for (const f of [...files.keys()]) if (f.startsWith(`${path}/`)) { files.delete(f); changed.add(f); }
    for (const f of [...folders]) if (f === path || f.startsWith(`${path}/`)) folders.delete(f);
  } else if (!options.force) throw missing(path);
}
export function copyFileSync(from: string, to: string): void { writeFileSync(to, readFileSync(from)); }
export function renameSync(from: string, to: string): void { copyFileSync(from, to); rmSync(from); }
export function statSync(p: string): { mtimeMs: number; size: number } {
  const path = pathOf(p), file = files.get(path);
  if (!file) throw missing(path);
  return { mtimeMs: file.mtimeMs, size: file.data.length };
}

class Entry {
  name: string; parentPath: string; private folder: boolean;
  constructor(path: string, folder: boolean) { this.name = path.slice(path.lastIndexOf('/') + 1); this.parentPath = dirname(path); this.folder = folder; }
  isFile(): boolean { return !this.folder; }
  isDirectory(): boolean { return this.folder; }
}
export function readdirSync(p: string, options: { recursive?: boolean; withFileTypes?: boolean } = {}): (string | Entry)[] {
  const path = pathOf(p), start = path === '/' ? '/' : `${path}/`;
  if (!folders.has(path)) throw missing(path);
  const inside = (f: string) => f !== path && f.startsWith(start) && (options.recursive || !f.slice(start.length).includes('/'));
  const found = [...[...folders].filter(inside).map((f) => [f, true] as const), ...[...files.keys()].filter(inside).map((f) => [f, false] as const)].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return found.map(([f, folder]) => (options.withFileTypes ? new Entry(f, folder) : f.slice(start.length)));
}

// ---------- the browser's database
const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((yes, no) => { request.onsuccess = () => yes(request.result); request.onerror = () => no(request.error); });
let database: IDBDatabase;

/** Opens what was kept before. `own` are the files that come with the app, which are not kept. */
export async function openFolder(name: string, root: string, own: Record<string, string>): Promise<void> {
  if (!database) {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    database = await done(request);
  }
  const store = database.transaction('files').objectStore('files');
  const [names, contents] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
  files = new Map(); folders = new Set(['/']); changed.clear();
  for (const [path, text] of Object.entries(own)) { mkdirSync(dirname(path)); put(path, new TextEncoder().encode(text)); }
  mkdirSync(root);
  names.forEach((path, i) => { mkdirSync(dirname(String(path))); put(String(path), contents[i] as Uint8Array); });
}

/** Keeps what changed. If the phone has no room, none of it is kept. */
export async function keep(): Promise<void> {
  if (!changed.size) return;
  const transaction = database.transaction('files', 'readwrite', { durability: 'strict' }), store = transaction.objectStore('files');
  const saved = new Promise<void>((yes, no) => { transaction.oncomplete = () => yes(); transaction.onabort = transaction.onerror = () => no(transaction.error); });
  for (const path of changed) { const file = files.get(path); if (file) store.put(file.data, path); else store.delete(path); }
  changed.clear();
  await saved;
}
