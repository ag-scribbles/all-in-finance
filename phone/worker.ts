// The whole app, running on the phone, apart from the screen so that the screen never freezes while statements are read.
import { Buffer } from 'buffer';
import * as pdf from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import rules from '../rules.json' with { type: 'json' };
import template from '../src/report-template.html' with { type: 'text' };
import { engine } from '../app/engine.ts';
import { keep, openFolder } from './fs.ts';

type Question = { id: number; path: string; data: ArrayBuffer; file: string };
const phone = self as unknown as { postMessage(message: unknown, move?: Transferable[]): void; onmessage: ((e: { data: Question }) => void) | null };
const ROOT = '/My finances';
Object.assign(globalThis, { pdfjsWorker: pdf }); // PDFs are read right here, without starting another worker.

let app: ReturnType<typeof engine> | null = null, elsewhere = false;

/** Two open windows would write over each other, so the newest one takes over. */
function takeOver(): Promise<void> {
  return new Promise((ready) => {
    if (!navigator.locks) return ready();
    navigator.locks.request('all-in-finance', { steal: true }, () => { ready(); return new Promise(() => {}); }).catch(() => { elsewhere = true; });
  });
}
async function start() {
  await openFolder('all-in-finance', ROOT, { '/app/rules.json': JSON.stringify(rules), '/app/src/report-template.html': template });
  app = engine(ROOT);
}

async function answer(q: Question): Promise<{ status: number; result: unknown }> {
  const problem = (text: string) => ({ status: 409, result: { problem: text } });
  if (elsewhere) return problem('The app is open in another window. Use that one, or close this one and open it again.');
  try { if (!app) await start(); }
  catch (e) { console.error(e); return problem('The app could not open what is saved on this phone. Private browsing can cause this. Close the app and open it again.'); }
  if (q.path === 'report') return { status: 200, result: { html: app!.report() } };
  const reply = await app!.handle(q.path, Buffer.from(q.data), q.file);
  if (elsewhere) return problem('The app was opened in another window, so this was not saved here.');
  try { await keep(); }
  catch (e) { console.error(e); app = null; return problem('The phone has no room left, so this was not saved. Free some space and try again.'); }
  return reply;
}

const ready = takeOver();
let turn: Promise<unknown> = ready;
phone.onmessage = ({ data: q }) => {
  turn = turn.then(() => answer(q)).catch((e) => { console.error(e); return { status: 500, result: { problem: 'Something went wrong. Close the app and open it again.' } }; })
    .then((reply) => { phone.postMessage({ id: q.id, ...(reply as object) }); });
};
