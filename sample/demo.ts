// Shows the app with a made-up person. Nothing here is real, and it never touches your own folder.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { app } from '../app/server.ts';
import { localToday } from '../app/store.ts';
import { people } from './people.ts';

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: { who: { type: 'string', default: 'us' }, port: { type: 'string', default: '4758' }, open: { type: 'boolean', default: false } } });
const who = args.who as 'us' | 'mx' | 'both', person = people(localToday())[who];
if (!person) throw new Error('Use --who us, --who mx or --who both.');
const files = join(here, 'statements to try', who), root = join(here, 'demo data', who);

// The files, to try the upload by hand.
rmSync(files, { recursive: true, force: true });
mkdirSync(files, { recursive: true });
for (const f of person.files) writeFileSync(join(files, f.name), f.data);

const fresh = !existsSync(join(root, 'All-in finance.xlsx'));
if (fresh) rmSync(root, { recursive: true, force: true });
const server = app(root);
await new Promise<void>((done) => server.listen(Number(args.port), '127.0.0.1', done));
const address = `http://localhost:${(server.address() as AddressInfo).port}`;
if (fresh) {
  const ask = async (path: string, data: unknown, name?: string) => {
    const r = await fetch(`${address.replace('localhost', '127.0.0.1')}/api/${path}`, { method: 'POST', headers: { 'x-all-in-finance': '1', ...(name ? { 'x-file': encodeURIComponent(name) } : {}) }, body: data instanceof Uint8Array ? new Uint8Array(data) : JSON.stringify(data) });
    const answer = await r.json() as any; // What the page gets.
    if (!r.ok) throw new Error(answer.problem);
    return answer;
  };
  await ask('who', person);
  for (const f of person.files) { const r = await ask('upload', f.data, f.name); if (r.state === 'ask') await ask('whose', { id: r.id, answer: f.answer }); }
  const { draft } = await ask('draft', null), pesos = who === 'mx';
  await ask('create', {
    ...draft, cash: draft.lastCash ?? (pesos ? 12000 : 2600), retire: { age: 34, at: 65, monthly: pesos ? 18000 : 2500 },
    debts: draft.debts.map((d: any) => ({ ...d, owed: d.owed ?? (d.currency === 'MXN' ? 850000 : 11200), rate: d.rate ?? 9 })),
    assets: [{ name: 'Retirement account', kind: 'Retirement', amount: pesos ? 90000 : 8500, currency: draft.main, growth: 4, each: pesos ? 1500 : 250 }, ...(who === 'both' ? [{ name: 'House', kind: 'Other', amount: 1400000, currency: 'MXN', growth: 0, each: 0 }] : [])],
  });
}
console.log(`\n  The demo is ready: ${address}\n  Everything in it is made up. Its statements are in: ${files}\n\n  Close this window, or press Control+C, when you are done.\n`);
if (args.open) { const [c, ...rest] = process.platform === 'darwin' ? ['open', address] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', address] : ['xdg-open', address]; spawn(c!, rest, { stdio: 'ignore' }).on('error', () => {}); }
