// Makes the phone version in phone/site: a few files that any web host can serve. Nothing in them belongs to a person.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { ocrLetters, ocrProgram } from '../src/ocr-files.ts';

const here = dirname(fileURLToPath(import.meta.url)), project = join(here, '..'), site = join(here, 'site');
rmSync(site, { recursive: true, force: true });
mkdirSync(site, { recursive: true });

const made = await build({
  entryPoints: [join(here, 'worker.ts')], outfile: join(site, 'worker.js'), bundle: true, minify: true, format: 'iife', platform: 'browser', target: ['safari16.4', 'chrome111'],
  define: { 'import.meta.url': '"file:///app/src/app.ts"', global: 'globalThis' }, inject: [join(here, 'node.ts')], legalComments: 'eof', loader: { '.html': 'text' }, logLevel: 'warning', metafile: true,
  alias: { 'node:fs': join(here, 'fs.ts'), 'node:crypto': join(here, 'crypto.ts'), 'node:url': join(here, 'node.ts'), 'node:path': 'path-browserify', 'read-excel-file/node': 'read-excel-file/web-worker' },
  external: ['fs', 'path', 'crypto'], // The text reader asks for them only on a computer.
  plugins: [{ name: 'text reader', setup: (b) => { b.onResolve({ filter: /ocr-files\.ts$/ }, () => ({ path: join(here, 'ocr-files.ts') })); } }],
});

const policy = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; manifest-src 'self'; connect-src 'self' https://api.frankfurter.dev; frame-src 'self'; base-uri 'none'; form-action 'none'";
const head = `<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="description" content="Upload your bank statements and get your money, your debts and a plan on one screen. Everything stays on your phone.">
<meta name="theme-color" content="#f4f5f1" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#10130f" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-title" content="All-in finance">
<link rel="manifest" href="app.webmanifest"><link rel="apple-touch-icon" href="icon-180.png">
<script src="screen.js"></script>`;
const page = readFileSync(join(project, 'app', 'page.html'), 'utf8').replace('<title>', () => `${head}\n<title>`);
if (!page.includes('screen.js')) throw new Error('The page has no title to put the phone parts before.');
writeFileSync(join(site, 'index.html'), page);
writeFileSync(join(site, 'reader.wasm'), await ocrProgram());
writeFileSync(join(site, 'letters.bin'), await ocrLetters());
cpSync(join(here, 'screen.js'), join(site, 'screen.js'));
cpSync(join(here, 'icons'), site, { recursive: true });
cpSync(join(project, 'LICENSE'), join(site, 'LICENSE.txt'));
writeFileSync(join(site, 'app.webmanifest'), JSON.stringify({
  id: './', name: 'All-in finance', short_name: 'All-in finance', description: 'Your money, your debts and a plan on one screen. Everything stays on your phone.', start_url: './', scope: './', display: 'standalone', lang: 'en',
  background_color: '#f4f5f1', theme_color: '#123f33', categories: ['finance'],
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icon-full-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
}, null, 1));
const names = ['index.html', 'worker.js', 'reader.wasm', 'letters.bin', 'screen.js', 'app.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const version = createHash('sha256').update(Buffer.concat(names.map((n) => readFileSync(join(site, n))))).digest('hex').slice(0, 12);
writeFileSync(join(site, 'offline.js'), readFileSync(join(here, 'offline.js'), 'utf8').replace('/*VERSION*/', `all-in-finance-${version}`).replace('/*FILES*/', ['./', ...names.slice(1)].map((n) => `'${n}'`).join(', ')));
writeFileSync(join(site, '.nojekyll'), '');
console.log(`The phone version is in ${site} (${Math.round(Object.values(made.metafile.outputs).reduce((sum, o) => sum + o.bytes, 0) / 1024)} KB, version ${version})`);
