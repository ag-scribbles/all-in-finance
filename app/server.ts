// All-in finance. It runs only on this computer. What a person adds is kept in one folder: their statements by month, and "All-in finance.xlsx".
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadSettings, type Settings, saveSettings } from '../src/config.ts';
import { loadRates } from '../src/fx.ts';
import { type Answer, FILES, place, type Placed } from '../src/place.ts';
import { readStatements } from '../src/read.ts';
import { buildWorkbook, loanCategory } from './build.ts';
import type { Read } from './cards.ts';
import { draftOf } from './draft.ts';
import { type Covered, statementsDue } from './due.ts';
import { type Action, Problem } from './model.ts';
import { changeRequests, loadRequests, promptFor } from './requests.ts';
import { Rate } from './rate.ts';
import { rebuild, setupNow } from './rebuild.ts';
import { checkSetup, type Countries, onlyCurrency, planYear, type Setup } from './setup.ts';
import { localToday, Store } from './store.ts';

const project = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 30 * 1024 * 1024;
export const WORKBOOK = 'All-in finance.xlsx';

async function body(request: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) { size += part.length; if (size > LIMIT) throw new Problem('That file is too big.'); parts.push(part); }
  return Buffer.concat(parts);
}

/** The statements that are in the folders already. */
function filed(root: string): { name: string; folder: string }[] {
  const dir = join(root, 'statements');
  return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && FILES.test(e.name)).map((e) => ({ name: e.name, folder: relative(dir, e.parentPath).split(sep).join('/') })).filter((f) => f.folder).sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name)) : [];
}

type Load = typeof loadRates;

export function app(root: string, today: () => string = localToday, load: Load = loadRates) {
  mkdirSync(root, { recursive: true });
  const file = join(root, WORKBOOK), setupFile = join(root, 'setup.json'), store = new Store(file, join(root, 'data', 'backups'), today);
  const rate = new Rate(root, today, load), pending = new Map<string, { name: string; data: Buffer }>();
  let settings = loadSettings(root), reading = false, uploads = 0;
  const two = () => settings.countries === 'both';
  const report = <T>(name: string): T[] => { const f = join(root, 'reports', name); return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T[]) : []; };
  const setup = (): Setup => JSON.parse(readFileSync(setupFile, 'utf8')) as Setup;
  const who = () => ({ name: settings.name ?? '', owner: settings.owner ?? '', countries: settings.countries, main: settings.baseCurrency });

  /** What the screen shows. Before the first plan, only who the person is and what they uploaded. */
  const now = () => {
    const day = today();
    if (!store.exists) return { needsSetup: true, today: day, started: existsSync(join(root, 'settings.json')), who: who(), filed: filed(root) };
    const fx = two() ? rate.wanted() : null;
    if (fx) store.setRate(fx);
    store.closeWeeks();
    const read = report<Read>('cards.json'), state = store.state(), cards = store.cards(read), linked = new Set(cards.map((c) => c.account));
    return { ...state, name: settings.name ?? '', rate: rate.info(), statements: statementsDue(report<Covered>('statements.json'), day), cards, newCards: read.filter((r) => !linked.has(r.account)), nextYear: planYear(day) > state.year ? planYear(day) : null, hasReport: existsSync(join(root, 'reports', 'weekly-report.html')) };
  };
  const refresh = async () => { if (two()) await Promise.race([rate.refresh(), new Promise((done) => setTimeout(done, 3000))]); };
  const page = () => readFileSync(join(project, 'app', 'page.html'), 'utf8');

  /** Reads every statement, one reading at a time. */
  async function read() {
    if (reading) throw new Problem('The statements are being read already.');
    reading = true;
    try { return await readStatements(root, today(), load); } finally { reading = false; }
  }
  const addLines = () => { const csv = join(root, 'reports', 'all-transactions.csv'); return existsSync(csv) ? store.addStatements(readFileSync(csv, 'utf8')) : { added: 0, matched: 0 }; };

  /** The statements call a bill in their own way. This teaches the app what the person said it is. */
  function learn(s: Setup): void {
    const known = [...s.bills.filter((b) => b.match).map((b) => ({ match: b.match!, ...(b.near ? { near: b.near } : {}), kind: 'expense' as const, category: b.category })), ...s.debts.filter((d) => d.kind === 'loan' && d.match).map((d) => ({ match: d.match!, kind: 'expense' as const, category: loanCategory(d.name) }))];
    settings = { ...settings, name: s.name, owner: s.owner, countries: s.countries, baseCurrency: s.main, known, ...(s.countries === 'both' ? { fallbackRate: s.rate } : {}) };
    saveSettings(root, settings);
  }
  const saveSetup = (s: Setup) => { writeFileSync(`${setupFile}.saving`, JSON.stringify(s, null, 2)); renameSync(`${setupFile}.saving`, setupFile); };

  /** Files one statement, or keeps it aside and asks whose it is. */
  async function file1(name: string, data: Buffer, answer?: Answer): Promise<Placed & { id?: string; name: string }> {
    let placed: Placed;
    try { placed = await place(root, name, data, settings, today(), answer); }
    catch (e) { if (e instanceof Problem) throw e; if (!(e instanceof Error) || e instanceof TypeError || e instanceof RangeError || /Exception$/.test(e.name)) { console.error(e); throw new Problem(`${name}: it could not be read. Download the same statement as CSV or OFX, and upload that.`); } throw new Problem(`${name}: ${e.message}.`); }
    if (placed.state === 'ask') { const id = String(++uploads); pending.set(id, { name, data }); if (pending.size > 100) pending.delete(pending.keys().next().value!); return { ...placed, id, name }; }
    const only = onlyCurrency(settings.countries);
    if (placed.state === 'filed' && only && placed.currencies.some((c) => c !== only)) {
      if (!store.exists) { settings = { ...settings, countries: 'both' }; saveSettings(root, settings); } // Before the first plan it costs nothing to follow the statements.
      else { rmSync(join(root, 'statements', placed.folder, name), { force: true }); throw new Problem(`${name}: this account is in ${only === 'USD' ? 'pesos' : 'dollars'}. Press Change your plan and pick both countries first, then upload it again.`); }
    }
    return { ...placed, name };
  }

  async function answer(request: IncomingMessage, path: string): Promise<unknown> {
    const json = async <T>() => JSON.parse(String(await body(request)) || 'null') as T;
    if (path === '/api/state') { await refresh(); return now(); } // Without internet the app opens anyway, with the last rate.
    if (path === '/api/requests') {
      const wanted = await json<Parameters<typeof changeRequests>[1] | null>(), list = wanted ? changeRequests(root, wanted, today()) : loadRequests(root);
      return { list, prompt: promptFor(list, existsSync(join(root, 'settings.json')) ? settings.countries : null) };
    }
    if (path === '/api/upload') {
      const name = decodeURIComponent(String(request.headers['x-file'] ?? '')).replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/^\.+/, '').trim().slice(-120), data = await body(request);
      if (!FILES.test(name)) throw new Problem(`${name || 'That file'}: use a PDF, CSV, Excel (.xlsx), OFX, QFX or QBO file.`);
      if (/\.pdf$/i.test(name) && data.subarray(0, 1024).indexOf('%PDF-') < 0) throw new Problem(`${name}: this is not a PDF.`);
      return file1(name, data);
    }
    if (path === '/api/whose') {
      const { id, answer: a } = await json<{ id: string; answer: Answer }>(), waiting = pending.get(String(id));
      if (!waiting) throw new Problem('Upload that file again.');
      const bank = String(a?.bank ?? '').trim();
      if (!bank) throw new Problem('Type the name of the bank.');
      if (!['checking', 'savings', 'credit'].includes(a.type) || !['US', 'MX'].includes(a.country) || !['USD', 'MXN'].includes(a.currency)) throw new Problem('Pick what kind of account it is.');
      const last4 = String(a.last4 ?? '').trim();
      if (last4 && !/^\d{4}$/.test(last4)) throw new Problem('Type the last four digits, or leave them empty.');
      const placed = await file1(waiting.name, waiting.data, { ...a, bank, last4 });
      pending.delete(String(id));
      return placed;
    }
    if (path === '/api/who') {
      const w = await json<{ name: string; owner: string; countries: Countries; main: 'USD' | 'MXN' }>();
      if (store.exists) throw new Problem('Your plan exists already. Press Change your plan.');
      if (!['US', 'MX', 'both'].includes(w.countries)) throw new Problem('Pick where you have accounts.');
      settings = { ...settings, name: String(w.name ?? '').trim().slice(0, 40), owner: String(w.owner ?? '').trim().slice(0, 80), countries: w.countries, baseCurrency: onlyCurrency(w.countries) ?? (w.main === 'MXN' ? 'MXN' : 'USD') } as Settings;
      saveSettings(root, settings);
      return now();
    }
    if (path === '/api/draft') {
      if (store.exists) throw new Problem('Your plan exists already.');
      const result = await read();
      await refresh();
      const info = rate.info(), fx = info.estimate ?? result.summary?.latestRate?.rate ?? null;
      const draft = draftOf(result, settings, who(), fx ?? 18, today());
      return { draft: { ...draft, rate: two() ? fx : 1 }, problems: result.problems };
    }
    if (path === '/api/create') {
      if (store.exists) throw new Problem('Your plan exists already.');
      const s = checkSetup(await json<unknown>(), today()), accounts = report<Covered>('statements.json').map((c) => c.account);
      if (s.countries !== 'both' && settings.countries === 'both' && [...report<Covered>('statements.json')].some((c) => c.account.startsWith(s.countries === 'US' ? 'MX' : 'US'))) throw new Problem('Your statements are in two currencies, so the plan needs both.');
      learn(s);
      // Read again, so that the lines get the categories the person chose.
      if (accounts.length) await read();
      const made = buildWorkbook(s, accounts).bytes;
      saveSetup(s);
      store.replace(made);
      if (two()) { await refresh(); const market = rate.info().market; if (market && Math.abs(s.rate / market - 1) <= 0.1 && Math.abs(s.rate / market - 1) > 0.0005) rate.type(s.rate); }
      const { added } = addLines();
      return { state: now(), added };
    }
    if (!store.exists) throw new Problem('Make your plan first.');

    if (path === '/api/undo') { store.undo(); return now(); }
    if (path === '/api/change') {
      const action = await json<Action>(), csv = join(root, 'reports', 'all-transactions.csv');
      if (action.do === 'unmatch' && !existsSync(csv)) throw new Problem('Read the statements first.');
      store.change(action);
      if (action.do === 'unmatch') addLines(); // Brings back the bank's own line.
      if (action.do === 'number' && action.name === 'fx') rate.fix();
      return now();
    }
    if (path === '/api/rate') {
      const { value, fee } = await json<{ value: number | null; fee?: number }>();
      if (store.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
      if (value === null) { rate.estimate(); await rate.refresh(true); } else rate.type(value, fee);
      return now();
    }
    if (path === '/api/try') return store.tryOut(await json<Action[]>());
    if (path === '/api/plan') return { setup: setupNow(store.workbook, setup()), nextYear: planYear(today()) };
    if (path === '/api/replan') {
      const { setup: input, newYear } = await json<{ setup: Setup; newYear?: boolean }>(), before = setup(), day = today();
      if (store.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
      if (newYear && planYear(day) <= before.year) throw new Problem('It is too early for the next plan.');
      const old = new Set([...before.bills, ...before.incomes, ...before.debts].map((x) => x.name)), added = <T extends { name: string }>(list: T[]) => (newYear ? list.map((x) => ({ ...x, since: undefined })) : (list ?? []).map((x) => (old.has(String(x.name).trim()) ? x : { ...x, since: day })));
      const wanted = { ...input, year: newYear ? planYear(day) : before.year, from: newYear ? day : before.from, bills: added(input.bills), incomes: added(input.incomes), debts: added(input.debts), once: newYear ? input.once.filter((o) => o.date >= day) : input.once };
      const next = checkSetup(wanted, day), live = setupNow(store.workbook, before);
      if (newYear) { const keep = join(root, 'data', 'years'); mkdirSync(keep, { recursive: true }); writeFileSync(join(keep, `${before.year} ${WORKBOOK}`), readFileSync(file)); }
      const made = rebuild(store.workbook, live, next, newYear);
      learn(next);
      saveSetup(next);
      store.replace(made.bytes);
      if (made.replan) store.change({ do: 'replan' });
      store.forget();
      return now();
    }
    if (path === '/api/statements') {
      if (store.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
      const { problems } = await read();
      return { ...addLines(), problems, state: now() };
    }
    return undefined;
  }

  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, type: string, content: string) => response.writeHead(status, {
      'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    }).end(content);
    const host = String(request.headers.host ?? '');
    // Only pages of this app may ask, not another website open in the browser.
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) return send(403, 'text/plain', 'Not allowed');
    const path = new URL(request.url ?? '/', `http://${host}`).pathname, weekly = join(root, 'reports', 'weekly-report.html');
    if (request.method === 'GET' && path === '/') return send(200, 'text/html', page());
    if (request.method === 'GET' && path === '/report' && existsSync(weekly)) return send(200, 'text/html', readFileSync(weekly, 'utf8'));
    if (request.method !== 'POST' || !path.startsWith('/api/')) return send(404, 'text/plain', 'Not found');
    if (request.headers['x-all-in-finance'] !== '1' || (request.headers.origin && request.headers.origin !== `http://${host}`)) return send(403, 'text/plain', 'Not allowed');
    try {
      const result = await answer(request, path);
      if (result === undefined) send(404, 'text/plain', 'Not found'); else send(200, 'application/json', JSON.stringify(result));
    } catch (e) {
      if (!(e instanceof Problem)) console.error(e);
      send(e instanceof Problem ? 409 : 500, 'application/json', JSON.stringify({ problem: e instanceof Problem ? e.message : 'Something went wrong, and nothing was saved. The Terminal window says why.' }));
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: args } = parseArgs({ options: { root: { type: 'string', default: join(project, 'My finances') }, port: { type: 'string', default: '4757' }, open: { type: 'boolean', default: false } } });
  const root = resolve(args.root), address = `http://localhost:${args.port}`;
  const show = () => {
    if (!args.open) return;
    const [command, ...rest] = process.platform === 'darwin' ? ['open', address] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', address] : ['xdg-open', address];
    spawn(command!, rest, { stdio: 'ignore' }).on('error', () => console.log(`  Open this address in your browser: ${address}`));
  };
  const server = app(root);
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.log(`The app is running already: ${address}`);
    show();
  });
  server.listen(Number(args.port), '127.0.0.1', () => {
    console.log(`\n  All-in finance is ready: ${address}\n\n  Your statements and your plan are in: ${root}\n\n  Keep this window open while you use it. Close it when you are done.\n`);
    show();
  });
}
