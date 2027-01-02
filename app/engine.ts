// Answers what the screen asks: files statements, makes the plan, and saves what the person types.
// It does not know how the question arrived, so the computer (server.ts) and the phone (../phone) use the same one.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { loadSettings, type Settings, saveSettings } from '../src/config.ts';
import { loadRates } from '../src/fx.ts';
import { type Answer, FILES, place, type Placed } from '../src/place.ts';
import { readPicture } from '../src/ocr.ts';
import { readStatements, rulesOf } from '../src/read.ts';
import { gather, knownFrom, learnedOwners, readActivity, type Shot } from './activity.ts';
import { lastBackup, packed, restore } from './backup.ts';
import { buildWorkbook, loanCategory } from './build.ts';
import type { Read } from './cards.ts';
import { draftOf } from './draft.ts';
import { type Covered, banksOf, statementsDue } from './due.ts';
import { type Action, type PictureLine, Problem } from './model.ts';
import { changeRequests, loadRequests, promptFor } from './requests.ts';
import { type Get, Market } from './market.ts';
import { Rate } from './rate.ts';
import { rebuild, setupNow } from './rebuild.ts';
import { choose, chosen, sortStores } from './sorting.ts';
import { findAccounts, learnedScreens, learnScreens, placesOf } from './screens.ts';
import { type Proposal, propose } from './papers.ts';
import { checkSetup, type Countries, onlyCurrency, planYear, type Setup } from './setup.ts';
import { localToday, Store } from './store.ts';

export const LIMIT = 30 * 1024 * 1024;
export const WORKBOOK = 'All-in finance.xlsx';

/** The statements that are in the folders already. */
function filed(root: string): { name: string; folder: string }[] {
  const dir = join(root, 'statements');
  return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && FILES.test(e.name)).map((e) => ({ name: e.name, folder: relative(dir, e.parentPath).split(sep).join('/') })).filter((f) => f.folder).sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name)) : [];
}

type Load = typeof loadRates;

function open(root: string, today: () => string, load: Load, get?: Get) {
  mkdirSync(root, { recursive: true });
  const file = join(root, WORKBOOK), setupFile = join(root, 'setup.json'), store = new Store(file, join(root, 'data', 'backups'), today);
  const rate = new Rate(root, today, load), pending = new Map<string, { name: string; data: Buffer }>();
  let settings = loadSettings(root), reading = false, uploads = 0, sorted: string[] = [];
  const two = () => settings.countries === 'both';
  const report = <T>(name: string): T[] => { const f = join(root, 'reports', name); return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T[]) : []; };
  const market = new Market(root, get); store.prices = () => market.prices;
  store.read = () => report<Read>('cards.json'); store.canceled = () => settings.canceled ?? [];
  const setup = (): Setup => JSON.parse(readFileSync(setupFile, 'utf8')) as Setup;
  const who = () => ({ name: settings.name ?? '', owner: settings.owner ?? '', countries: settings.countries, main: settings.baseCurrency });

  /** What the screen shows. Before the first plan, only who the person is and what they uploaded. */
  const now = () => {
    const day = today();
    if (!store.exists) return { needsSetup: true, today: day, started: existsSync(join(root, 'settings.json')), who: who(), filed: filed(root) };
    const fx = two() ? rate.wanted() : null;
    if (fx) store.setRate(fx);
    store.closeWeeks(); store.settle();
    const read = report<Read>('cards.json'), state = store.state(), cards = store.cards(read), linked = new Set(cards.map((c) => c.account));
    return { ...state, name: settings.name ?? '', rate: rate.info(), market: market.info(store.symbols(), day), statements: statementsDue(report<Covered>('statements.json'), day), banks: banksOf(report<Covered>('statements.json')), cards, newCards: read.filter((r) => !linked.has(r.account)), nextYear: planYear(day) > state.year ? planYear(day) : null, hasReport: existsSync(join(root, 'reports', 'weekly-report.html')), lastBackup: lastBackup(root) };
  };
  const refresh = async () => { await Promise.race([Promise.all([two() && rate.refresh(), store.exists && market.refresh(store.symbols())]), new Promise((done) => setTimeout(done, 3000))]); };

  /** Reads every statement, one reading at a time. */
  async function read() {
    if (reading) throw new Problem('The statements are being read already.');
    reading = true;
    try { const result = await readStatements(root, today(), load); rate.reload(); return result; } finally { reading = false; }
  }
  const addLines = () => { const csv = join(root, 'reports', 'all-transactions.csv'); return existsSync(csv) ? store.addStatements(readFileSync(csv, 'utf8'), chosen(root)) : { added: 0, matched: 0 }; };

  /** The statements call a bill in their own way. This teaches the app what the person said it is. */
  function learn(s: Setup): void {
    const known = [...s.bills.filter((b) => b.match).map((b) => ({ match: b.match!, ...(b.near ? { near: b.near } : {}), kind: 'expense' as const, category: b.category })), ...s.debts.filter((d) => d.kind === 'loan' && d.match).map((d) => ({ match: d.match!, kind: 'expense' as const, category: loanCategory(d.name) }))];
    settings = { ...settings, name: s.name, owner: s.owner, countries: s.countries, baseCurrency: s.main, known, ...(s.countries === 'both' ? { fallbackRate: s.rate } : {}) };
    saveSettings(root, settings);
  }
  const saveSetup = (s: Setup) => { writeFileSync(`${setupFile}.saving`, JSON.stringify(s, null, 2)); renameSync(`${setupFile}.saving`, setupFile); };

  /** Files one statement, or keeps it aside and asks whose it is. */
  async function file1(name: string, data: Buffer, answer?: Answer): Promise<Omit<Placed, 'papers'> & { id?: string; name: string; paper?: boolean; papers?: Proposal[] }> {
    let placed: Placed;
    try { placed = await place(root, name, data, settings, today(), answer); }
    catch (e) { if (e instanceof Problem) throw e; if (!(e instanceof Error) || e instanceof TypeError || e instanceof RangeError || /Exception$/.test(e.name)) { console.error(e); throw new Problem(`${name}: it could not be read. Download the same statement as CSV or OFX, and upload that.`); } throw new Problem(`${name}: ${e.message}.`); }
    if (placed.state === 'ask') { const id = String(++uploads); pending.set(id, { name, data }); if (pending.size > 100) pending.delete(pending.keys().next().value!); return { ...placed, id, name }; }
    const only = onlyCurrency(settings.countries);
    if (placed.state === 'filed' && only && placed.currencies.some((c) => c !== only)) {
      if (!store.exists) { settings = { ...settings, countries: 'both' }; saveSettings(root, settings); } // Before the first plan it costs nothing to follow the statements.
      else { rmSync(join(root, 'statements', placed.folder, name), { force: true }); throw new Problem(`${name}: this account is in ${only === 'USD' ? 'pesos' : 'dollars'}. Press Change your plan and pick both countries first, then upload it again.`); }
    }
    const papers = placed.papers && store.exists ? propose(placed.papers, store.state(), market.prices, learnedScreens(root)) : [];
    return { ...placed, name, paper: !!placed.papers, papers };
  }

  async function answer(path: string, data: Buffer, fileName: string): Promise<unknown> {
    const json = <T>() => JSON.parse(data.toString('utf8') || 'null') as T;
    if (path === 'state') { await refresh(); return now(); } // Without internet the app opens anyway, with the last rate.
    if (path === 'market') { const { key, refresh: again } = json<{ key?: string | null; refresh?: boolean }>(); if (key !== undefined) market.setKey(key); await market.refresh(store.symbols(), key !== undefined || again); return now(); }
    if (path === 'requests') {
      const wanted = json<Parameters<typeof changeRequests>[1] | null>(), list = wanted ? changeRequests(root, wanted, today()) : loadRequests(root);
      return { list, prompt: promptFor(list, existsSync(join(root, 'settings.json')) ? settings.countries : null) };
    }
    if (path === 'upload') {
      const name = decodeURIComponent(fileName).replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/^\.+/, '').trim().slice(-120);
      if (!FILES.test(name)) throw new Problem(`${name || 'That file'}: use a PDF, CSV, Excel (.xlsx), OFX, QFX or QBO file.`);
      if (/\.pdf$/i.test(name) && data.subarray(0, 1024).indexOf('%PDF-') < 0) throw new Problem(`${name}: this is not a PDF.`);
      return file1(name, data);
    }
    if (path === 'whose') {
      const { id, answer: a } = json<{ id: string; answer: Answer }>(), waiting = pending.get(String(id));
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
    if (path === 'who') {
      const w = json<{ name: string; owner: string; countries: Countries; main: 'USD' | 'MXN' }>();
      if (store.exists) throw new Problem('Your plan exists already. Press Change your plan.');
      if (!['US', 'MX', 'both'].includes(w.countries)) throw new Problem('Pick where you have accounts.');
      settings = { ...settings, name: String(w.name ?? '').trim().slice(0, 40), owner: String(w.owner ?? '').trim().slice(0, 80), countries: w.countries, baseCurrency: onlyCurrency(w.countries) ?? (w.main === 'MXN' ? 'MXN' : 'USD') } as Settings;
      saveSettings(root, settings);
      return now();
    }
    if (path === 'draft') {
      if (store.exists) throw new Problem('Your plan exists already.');
      const result = await read();
      await refresh();
      const info = rate.info(), fx = info.estimate ?? result.summary?.latestRate?.rate ?? null;
      const draft = draftOf(result, settings, who(), fx ?? 18, today());
      return { draft: { ...draft, rate: two() ? fx : 1 }, problems: result.problems };
    }
    if (path === 'create') {
      if (store.exists) throw new Problem('Your plan exists already.');
      const s = checkSetup(json<unknown>(), today()), accounts = report<Covered>('statements.json').map((c) => c.account);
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

    if (path === 'undo') {
      store.undo();
      if (sorted.length) choose(root, sorted, 'Other'); // The person does not want those categories.
      sorted = [];
      return now();
    }
    if (path === 'sort') {
      const list = store.openInExcel ? [] : await sortStores(root, () => store.state().entries, () => store.state().categories);
      if (!list.length || store.openInExcel) return { list: [], state: now() };
      store.change({ do: 'sort', list: list.map(({ row, category }) => ({ row, category })) });
      sorted = list.map((x) => x.what);
      return { list, state: now() };
    }
    if (path === 'change') {
      const action = json<Action>(), csv = join(root, 'reports', 'all-transactions.csv');
      if (action.do === 'unmatch' && !existsSync(csv)) throw new Problem('Read the statements first.');
      const was = action.do === 'edit' ? store.state().entries.find((e) => e.row === action.row) : undefined;
      store.change(action);
      sorted = [];
      if (action.do === 'edit' && was && was.type === 'Spending' && action.type === 'Spending' && action.category !== was.category) choose(root, [was.what], action.category);
      if (action.do === 'unmatch') addLines(); // Brings back the bank's own line.
      if (action.do === 'number' && action.name === 'fx') rate.fix();
      return now();
    }
    if (path === 'screenshot') {
      const read = await readPicture(new Uint8Array(data)).catch((e: Error) => { console.error(e); throw new Problem('That picture could not be read. Use a PNG or JPG screenshot.'); });
      const { shot, rest } = readActivity(read, today()), cards = store.cards(report<Read>('cards.json'));
      return { shot, found: findAccounts(rest, placesOf(store.state(), cards), learnedScreens(root), shot.items.length > 0) };
    }
    if (path === 'gather') {
      const { shots, said } = json<{ shots: Shot[]; said: (string | null)[] }>(), state = store.state();
      return gather(shots, said, { today: today(), accounts: state.accounts, entries: knownFrom(state.entries), learned: learnedScreens(root), rules: rulesOf(root), owner: settings.owner, known: settings.known, fx: state.fx, mine: chosen(root) });
    }
    if (path === 'accounts') {
      const { list, lines, fills, said, shots, owners } = json<{ list: Action[]; lines?: PictureLine[]; fills?: { row: number; account: string }[]; said?: { key: string; to: string }[]; shots?: Shot[]; owners?: (string | null)[] }>();
      if (!Array.isArray(list) || list.some((a) => !['balance', 'owed', 'asset', 'rate', 'market', 'newAsset'].includes(a.do))) throw new Problem('That cannot be saved from a file.');
      store.addPictures(list, lines, fills);
      sorted = [];
      learnScreens(root, [...(said ?? []), ...learnedOwners(shots ?? [], owners ?? [])]);
      return now();
    }
    if (path === 'rate') {
      const { value, fee } = json<{ value: number | null; fee?: number }>();
      if (store.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
      if (value === null) { rate.estimate(); await rate.refresh(true); } else rate.type(value, fee);
      return now();
    }
    if (path === 'try') return store.tryOut(json<Action[]>());
    if (path === 'plan') return { setup: setupNow(store.workbook, setup()), nextYear: planYear(today()) };
    if (path === 'replan') {
      const { setup: input, newYear } = json<{ setup: Setup; newYear?: boolean }>(), before = setup(), day = today();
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
    if (path === 'statements') {
      if (store.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
      const { problems } = await read();
      return { ...addLines(), problems, state: now() };
    }
    return undefined;
  }

  return { answer, read, get busy() { return reading; }, get settings() { return settings; } };
}

export type Reply = { status: number; result: unknown };

export function engine(root: string, today: () => string = localToday, load: Load = loadRates, get?: Get) {
  let inside = open(root, today, load, get);

  async function answer(path: string, data: Buffer, fileName: string): Promise<unknown> {
    if (path === 'backup') return packed(root, today());
    if (path === 'workbook') {
      const file = join(root, WORKBOOK);
      if (!existsSync(file)) throw new Problem('Make your plan first.');
      return new Uint8Array(readFileSync(file));
    }
    if (path === 'restore') {
      if (inside.busy) throw new Problem('The statements are being read. Try again in a moment.');
      restore(root, data);
      inside = open(root, today, load, get);
      // The report is made again from the statements, never taken from the backup.
      try { await inside.read(); } catch (e) { console.error(e); }
      return inside.answer('state', Buffer.from(''), '');
    }
    return inside.answer(path, data, fileName);
  }

  return {
    /** Answers one question. Bytes come back as they are, everything else as JSON. Undefined: there is no such question. */
    async handle(path: string, data: Buffer, fileName = ''): Promise<Reply> {
      try {
        const result = await answer(path, data, fileName);
        return result === undefined ? { status: 404, result: { problem: 'Not found' } } : { status: 200, result };
      } catch (e) {
        if (e instanceof Problem) return { status: 409, result: { problem: e.message } };
        console.error(e);
        return { status: 500, result: { problem: 'Something went wrong, and nothing was saved.' } };
      }
    },
    report(): string | null { const f = join(root, 'reports', 'weekly-report.html'); return existsSync(f) ? readFileSync(f, 'utf8') : null; },
  };
}
