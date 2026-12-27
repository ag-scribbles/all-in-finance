// All-in finance. It runs only on this computer. What a person adds is kept in one folder: their statements by month, and "All-in finance.xlsx".
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadRates } from '../src/fx.ts';
import { BACKUP_LIMIT } from './backup.ts';
import { engine, LIMIT } from './engine.ts';
import { Problem } from './model.ts';
import { localToday } from './store.ts';

const project = join(dirname(fileURLToPath(import.meta.url)), '..');

async function body(request: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) { size += part.length; if (size > limit) throw new Problem('That file is too big.'); parts.push(part); }
  return Buffer.concat(parts);
}

export function app(root: string, today: () => string = localToday, load: typeof loadRates = loadRates) {
  const app = engine(root, today, load);
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, type: string, content: string | Uint8Array) => response.writeHead(status, {
      'content-type': type.startsWith('text/') || type.endsWith('json') ? `${type}; charset=utf-8` : type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    }).end(content);
    const host = String(request.headers.host ?? '');
    // Only pages of this app may ask, not another website open in the browser.
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) return send(403, 'text/plain', 'Not allowed');
    const path = new URL(request.url ?? '/', `http://${host}`).pathname;
    if (request.method === 'GET' && path === '/') return send(200, 'text/html', readFileSync(join(project, 'app', 'page.html'), 'utf8'));
    const weekly = request.method === 'GET' && path === '/report' ? app.report() : null;
    if (weekly !== null) return send(200, 'text/html', weekly);
    if (request.method !== 'POST' || !path.startsWith('/api/')) return send(404, 'text/plain', 'Not found');
    if (request.headers['x-all-in-finance'] !== '1' || (request.headers.origin && request.headers.origin !== `http://${host}`)) return send(403, 'text/plain', 'Not allowed');
    const question = path.slice('/api/'.length);
    let data: Buffer;
    try { data = await body(request, question === 'restore' ? BACKUP_LIMIT : LIMIT); }
    catch (e) { return send(409, 'application/json', JSON.stringify({ problem: e instanceof Problem ? e.message : 'The file did not arrive. Try again.' })); }
    const { status, result } = await app.handle(question, data, String(request.headers['x-file'] ?? ''));
    if (result instanceof Uint8Array) send(status, 'application/octet-stream', result); else send(status, 'application/json', JSON.stringify(result));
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
