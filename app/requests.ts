// What the person would like the app to do better, and the prompt that hands it to Claude.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Settings } from '../src/config.ts';
import { Problem } from './problem.ts';

/** `done` is the day it was solved. `answer` says how, in a sentence that Claude writes. */
export interface Request { id: number; date: string; page: string; text: string; done?: string; answer?: string }
type Ask = { do: 'add'; text: string; page?: string } | { do: 'done' | 'reopen' | 'remove'; id: number };

export const REQUESTS = 'requests.json';
const LONGEST = 2000, PAGES = ['Setup', 'Today', 'Plan', 'Debts', 'Installments', 'Goals', 'History'];

export function loadRequests(root: string): Request[] {
  const file = join(root, REQUESTS);
  if (!existsSync(file)) return [];
  try {
    const list: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(list) && list.every((r) => r && Number.isInteger(r.id) && typeof r.text === 'string')) return list as Request[];
  } catch { /* The message below says it. */ }
  throw new Problem(`The file ${REQUESTS} in your folder cannot be read. Fix it, or move it away to start a new list.`);
}

export function changeRequests(root: string, ask: Ask, today: string): Request[] {
  let list = loadRequests(root);
  if (ask.do === 'add') {
    const text = String(ask.text ?? '').trim();
    if (!text) throw new Problem('Write what you need first.');
    if (text.length > LONGEST) throw new Problem(`That is too long. Use up to ${LONGEST.toLocaleString('en-US')} characters.`);
    list = [...list, { id: Math.max(0, ...list.map((r) => r.id)) + 1, date: today, page: PAGES.includes(ask.page ?? '') ? ask.page! : 'Today', text }];
  } else {
    const found = list.find((r) => r.id === ask.id);
    if (!found) throw new Problem('That request is not in the list anymore.');
    if (ask.do === 'remove') list = list.filter((r) => r !== found);
    else if (ask.do === 'done') found.done = today;
    else if (ask.do === 'reopen') { delete found.done; delete found.answer; }
    else throw new Problem('The app does not know how to do that.');
  }
  const file = join(root, REQUESTS);
  writeFileSync(`${file}.saving`, JSON.stringify(list, null, 2));
  renameSync(`${file}.saving`, file);
  return list;
}

const WHERE: Record<Settings['countries'], string> = { US: 'the United States', MX: 'Mexico', both: 'both the United States and Mexico' };

/** Has only what the person wrote and where they bank: no name, no amounts, nothing from the statements. `countries` is null until they say it. */
export function promptFor(list: Request[], countries: Settings['countries'] | null): string {
  const open = list.filter((r) => !r.done);
  if (!open.length) return '';
  return `Improve this app, All-in finance, for the person who uses it. Read CLAUDE.md in this folder first and follow it.

${countries ? `They have bank accounts in ${WHERE[countries]}. ` : ''}This is what they asked for, in their own words:

${open.map((r) => `${r.id}. (${r.date}, on the ${r.page} screen)\n${r.text.split(/\r?\n/).map((l) => `   > ${l}`).join('\n')}`).join('\n\n')}

For each one, work out what they need, not only what they wrote. Ask if it could mean two different things. Then build it, test it with the made-up people, and mark it as done with a short answer, as CLAUDE.md explains.`;
}
