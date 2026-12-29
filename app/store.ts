// Opens and saves the workbook file. Every save keeps the rest of the file as it is, and the first one of each day keeps a backup.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { CanceledCharge } from '../src/classify.ts';
import type { Read } from './cards.ts';
import { type Action, cardState, type Edit, editsFor, futureOf, type PictureLine, pictureEdits, Problem, results, settleEdits, stateOf, symbolsOf, statementEdits, weekEdits } from './model.ts';
import type { Prices } from './market.ts';
import { Workbook } from './workbook.ts';

const UNDO = 30, BACKUPS = 30;

export function localToday(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export class Store {
  private file: string;
  private backups: string;
  private today: () => string;
  private book: Workbook | null = null;
  private version = '';
  private loadedOn = '';
  private earlier: Uint8Array[] = [];

  constructor(file: string, backups: string, today: () => string = localToday) { this.file = file; this.backups = backups; this.today = today; }

  private stamp(): string {
    if (!existsSync(this.file)) throw new Problem(`"${basename(this.file)}" is not in the folder. Put it back and try again.`);
    const { mtimeMs, size } = statSync(this.file);
    return `${mtimeMs}-${size}`;
  }

  /** Excel keeps a hidden "~$" file next to a workbook while it is open. */
  get openInExcel(): boolean { return existsSync(join(dirname(this.file), `~$${basename(this.file)}`)); }

  /** The workbook as it is on disk now. */
  private current(): Workbook {
    const stamp = this.stamp();
    if (!this.book || stamp !== this.version || this.loadedOn !== this.today()) {
      if (this.version && stamp !== this.version) this.earlier = [];
      this.load(readFileSync(this.file));
      this.version = stamp;
    }
    return this.book!;
  }

  private load(bytes: Uint8Array): void {
    const next = new Workbook(bytes);
    this.book?.close();
    this.book = next;
    this.loadedOn = this.today();
  }

  /** What the statements say about the cards, and the subscriptions that were canceled. The app sets them. */
  read: () => Read[] = () => [];
  canceled: () => CanceledCharge[] = () => [];
  /** Closing prices of what the accounts hold. */
  prices: () => Prices = () => ({});

  state() { return { ...stateOf(this.current(), this.today(), this.canceled(), this.prices()), openInExcel: this.openInExcel, canUndo: this.earlier.length > 0 }; }

  /** The symbols that the accounts follow. */
  symbols(): string[] { return symbolsOf(this.current()); }

  cards(read: Read[]) { return cardState(this.current(), read, this.today()); }

  /** What would change, without saving. */
  tryOut(actions: Action[]) {
    const book = this.current();
    return book.asIf(actions.flatMap((a) => editsFor(book, a, this.today(), this.read())), () => ({ ...results(book), future: futureOf(book) }));
  }

  change(action: Action) {
    this.save(editsFor(this.current(), action, this.today(), this.read()));
    return this.state();
  }

  /** The exchange rate of the day. It is not a step to undo. It waits while Excel has the workbook open. */
  setRate(fx: number): void {
    const book = this.current();
    if (this.openInExcel || Math.abs(Number(book.value('fx')) - fx) < 0.0001) return;
    this.save([{ ...book.named('fx'), value: fx }], false);
  }

  /** Closes the weeks that ended. Like the rate, it is not a step to undo. */
  closeWeeks(): void { if (!this.openInExcel) this.save(weekEdits(this.current(), this.today()), false); }

  /** Brings what the cards owe up to date, after a new day or a new statement. */
  settle(): void { if (!this.openInExcel && settleEdits(this.current(), this.read(), this.today(), this.prices()).length) this.save([() => []], false); }

  addStatements(csv: string, mine?: (what: string) => string | null): { added: number; matched: number } {
    const { edits, added, matched } = statementEdits(this.current(), csv, mine);
    this.save(edits);
    return { added, matched };
  }

  /** What the pictures say: transactions first, then balances. It is saved, and undone, as one. */
  addPictures(actions: Action[], lines: PictureLine[] = [], fills: { row: number; account: string }[] = []) {
    if (!actions.length && !lines.length && !fills.length) throw new Problem('There is nothing to save.');
    this.save([() => pictureEdits(this.book!, lines, fills), ...actions.map((a) => () => editsFor(this.book!, a, this.today(), this.read()))]);
    return this.state();
  }

  private save(change: Edit[] | (() => Edit[])[], undoable = true): void {
    if (!change.length) return;
    const steps = typeof change[0] === 'function' ? (change as (() => Edit[])[]) : [() => change as Edit[]];
    this.checkClosed();
    const before = readFileSync(this.file), book = this.current();
    // A long list needs more rows than the ones being calculated.
    let longer = false;
    try {
      for (const step of steps) {
        const edits = step(); // Each one starts from what the one before left.
        longer ||= edits.some((e) => e.sheet === 'Entries' && Number(e.cell.replace(/\D+/, '')) >= book.calculated);
        book.set(edits);
      }
      for (let i = 0; i < 30; i++) { // A purchase on a card is owed from now on.
        const settled = settleEdits(book, this.read(), this.today(), this.prices());
        if (!settled.length) break;
        book.set(settled);
      }
      const bytes = book.bytes();
      this.write(bytes, before);
      if (longer) this.load(bytes);
    } catch (e) {
      this.book?.close();
      this.book = null; // Read the file again, so the screen never shows something that was not saved.
      throw e;
    }
    if (!undoable) return;
    this.earlier.push(before);
    if (this.earlier.length > UNDO) this.earlier.shift();
  }

  /** Puts a workbook made again in the place of this one. The one before is kept in the backups. */
  replace(bytes: Uint8Array): void {
    if (existsSync(this.file)) {
      this.checkClosed();
      const before = readFileSync(this.file);
      mkdirSync(this.backups, { recursive: true });
      writeFileSync(join(this.backups, `Before a plan change ${new Date().toISOString().replace(/[:.]/g, '-')}.xlsx`), before);
      this.write(bytes, before);
    } else { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, bytes); this.version = this.stamp(); }
    this.earlier = [];
    this.load(bytes);
  }

  /** Nothing before this can be undone. */
  forget(): void { this.earlier = []; }

  get exists(): boolean { return existsSync(this.file); }
  /** The workbook, for reading. */
  get workbook(): Workbook { return this.current(); }

  undo() {
    this.checkClosed();
    this.current();
    const bytes = this.earlier.pop();
    if (!bytes) throw new Problem('There is nothing to undo.');
    this.write(bytes, readFileSync(this.file));
    this.load(bytes);
    return this.state();
  }

  private checkClosed(): void {
    if (this.openInExcel) throw new Problem('The workbook is open in Excel. Close it there, then try again.');
  }

  private write(bytes: Uint8Array, before: Uint8Array): void {
    mkdirSync(this.backups, { recursive: true });
    const backup = join(this.backups, `${basename(this.file, '.xlsx')} ${this.today()}.xlsx`);
    if (!existsSync(backup)) {
      writeFileSync(backup, before);
      for (const old of readdirSync(this.backups).filter((f) => /\d{4}-\d\d-\d\d\.xlsx$/.test(f)).sort().slice(0, -BACKUPS)) rmSync(join(this.backups, old), { force: true });
    }
    const temporary = `${this.file}.saving`;
    writeFileSync(temporary, bytes);
    try { renameSync(temporary, this.file); } catch { copyFileSync(temporary, this.file); rmSync(temporary, { force: true }); }
    this.version = this.stamp();
  }
}
