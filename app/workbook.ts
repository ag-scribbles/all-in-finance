// Reads the Excel workbook, keeps its formulas calculated, and changes single cells without touching anything else in the file.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { type CellValue, DetailedCellError, HyperFormula, type SimpleCellAddress } from 'hyperformula';

export type Value = string | number | boolean | null;
type Edit = { sheet: string; cell: string; value: Value };

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string): string => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) =>
  e[0] === '#' ? String.fromCodePoint(/x/i.test(e[1]!) ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (entities[e] ?? all));
// Control characters are not allowed in XML, so Excel would refuse the file.
const escape = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attribute = (tag: string, name: string): string | undefined => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? undefined : unescape(found);
};
const texts = (xml: string): string => unescape([...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));

export const columnNumber = (letters: string): number => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
export function columnLetters(n: number): string {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const split = (cell: string): [string, number] => {
  const m = /^([A-Z]+)(\d+)$/.exec(cell);
  if (!m) throw new Error(`Not a cell: ${cell}`);
  return [m[1]!, Number(m[2])];
};

/** Excel stores a repeated formula once. This moves its relative references to another cell. */
export function moveFormula(formula: string, rows: number, columns: number): string {
  return formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*'!)/).map((part, i) => (i % 2 ? part
    : part.replace(/(?<![\w.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(.])/g, (_, fixedColumn: string, column: string, fixedRow: string, row: string) =>
      `${fixedColumn}${fixedColumn ? column : columnLetters(columnNumber(column) + columns)}${fixedRow}${fixedRow ? row : Number(row) + rows}`))).join('');
}

/** Empty rows kept in the calculation after the last entry. The rest of the empty rows would only make it slow. */
const SPARE = 40;

const dayZero = Date.UTC(1899, 11, 30);
export const toSerial = (date: string): number => Math.round((Date.parse(`${date}T00:00:00Z`) - dayZero) / 86400000);
export const toDate = (serial: number): string => new Date(dayZero + Math.floor(serial) * 86400000).toISOString().slice(0, 10);

export class Workbook {
  private files: Record<string, Uint8Array>;
  private paths = new Map<string, string>();
  private engine: HyperFormula;
  /** The last row of `long` that is calculated. */
  readonly calculated: number;

  /** `long` is a sheet made of one long list, whose empty rows at the end are left out of the calculation. */
  constructor(bytes: Uint8Array, long = 'Entries') {
    this.files = unzipSync(bytes);
    const book = this.text('xl/workbook.xml');
    const links = new Map([...this.text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].map((m) => [attribute(m[0], 'Id'), attribute(m[0], 'Target')!]));
    for (const [tag] of book.matchAll(/<sheet\s[^>]*>/g)) {
      const target = links.get(attribute(tag, 'r:id'))!;
      this.paths.set(attribute(tag, 'name')!, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    }
    const shared = this.files['xl/sharedStrings.xml'] ? [...this.text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => texts(m[1] ?? '')) : [];
    const sheets = Object.fromEntries([...this.paths].map(([name, path]) => [name, readSheet(this.text(path), shared)]));
    this.calculated = trim(sheets, long);
    const names = [...book.matchAll(/<definedName\s([^>]*)>([^<]*)<\/definedName>/g)]
      .filter((m) => !m[1]!.includes('localSheetId') && !attribute(` ${m[1]}`, 'name')!.startsWith('_xlnm'))
      .map((m) => ({ name: attribute(` ${m[1]}`, 'name')!, expression: `=${unescape(m[2]!)}` }));
    this.engine = HyperFormula.buildFromSheets(sheets, { licenseKey: 'gpl-v3', smartRounding: false, useArrayArithmetic: true }, names);
  }

  private text(path: string): string {
    const file = this.files[path];
    if (!file) throw new Error(`This is not the All-in finance workbook: ${path} is missing`);
    return strFromU8(file);
  }

  get sheets(): string[] { return [...this.paths.keys()]; }

  private at(sheet: string, cell: string): SimpleCellAddress {
    const [column, row] = split(cell);
    const id = this.engine.getSheetId(sheet);
    if (id === undefined) throw new Error(`The workbook has no "${sheet}" sheet`);
    return { sheet: id, col: columnNumber(column) - 1, row: row - 1 };
  }

  get(sheet: string, cell: string): Value { return plain(this.engine.getCellValue(this.at(sheet, cell))); }
  formula(sheet: string, cell: string): string | undefined { return this.engine.getCellFormula(this.at(sheet, cell)); }

  /** Where a named cell is, such as `cash_now`. */
  named(name: string): { sheet: string; cell: string } {
    const formula = this.engine.getNamedExpressionFormula(name);
    const m = /^=(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)$/.exec(formula ?? '');
    if (!m) throw new Error(`The workbook has no cell named "${name}"`);
    return { sheet: (m[1] ?? m[2]!).replace(/''/g, "'"), cell: `${m[3]}${m[4]}` };
  }

  rows(sheet: string): number { return this.engine.getSheetDimensions(this.at(sheet, 'A1').sheet).height; }

  value(name: string): Value { const { sheet, cell } = this.named(name); return this.get(sheet, cell); }

  /** Runs `read` as if the cells had these values, and puts everything back. */
  asIf<T>(edits: Edit[], read: () => T): T {
    const before = edits.map((e) => ({ at: this.at(e.sheet, e.cell), content: this.engine.getCellSerialized(this.at(e.sheet, e.cell)) }));
    try {
      this.calculate(edits);
      return read();
    } finally {
      this.engine.batch(() => { for (const b of before.reverse()) this.engine.setCellContents(b.at, [[b.content]]); });
    }
  }

  private calculate(edits: Edit[]): void {
    this.engine.batch(() => { for (const e of edits) this.engine.setCellContents(this.at(e.sheet, e.cell), [[content(e.value)]]); });
  }

  set(edits: Edit[]): void {
    this.calculate(edits);
    for (const [sheet, list] of Map.groupBy(edits, (e) => e.sheet)) {
      const path = this.paths.get(sheet)!;
      this.files[path] = strToU8(writeCells(this.text(path), new Map(list.map((e) => [e.cell, e.value]))));
    }
  }

  /** The .xlsx file. Excel calculates everything again when it opens it. */
  bytes(): Uint8Array {
    const path = 'xl/workbook.xml';
    let book = this.text(path);
    if (!/<calcPr\s/.test(book)) book = book.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
    else book = book.replace(/<calcPr\s[^>]*?(\/?)>/, (tag, end: string) => `${tag.replace(/\sfullCalcOnLoad="[^"]*"/, '').replace(/\/?>$/, '')} fullCalcOnLoad="1"${end}>`);
    this.files[path] = strToU8(book);
    return zipSync(this.files, { level: 6 });
  }

  close(): void { this.engine.destroy(); }
}

type Grid = (string | number | boolean | null)[][];

/** Leaves out the empty rows at the end of a list, also in the formulas that go over all of it. */
function trim(sheets: Record<string, Grid>, long: string): number {
  const list = sheets[long] ?? [];
  const used = list.findLastIndex((row) => row.some((v) => v !== null && !(typeof v === 'string' && v.startsWith('='))));
  const last = list.length, keep = Math.min(last, used + 1 + SPARE);
  if (keep < last) sheets[long] = list.slice(0, keep);
  const end = new RegExp(`(:\\$?[A-Z]+\\$?)${last}(?!\\d)`, 'g');
  for (const grid of Object.values(sheets)) for (const row of grid) row.forEach((v, i) => {
    if (typeof v === 'string' && v.startsWith('=')) row[i] = v.replace(end, `$1${keep}`).replaceAll('9E+99', '9999999999999')
      .replace(/MATCH\(1,INDEX\((.+?),0\),0\)/g, 'MATCH(1,$1,0)')
      // The engine reads INDEX(one row, n) as row n. Excel reads it as column n.
      .replace(/INDEX\((\$?[A-Z]+\$?(\d+):\$?[A-Z]+\$?\2),/g, 'INDEX($1,1,');
  });
  return keep;
}

/** Text that starts like a formula stays text. */
const content = (v: Value): Value => (typeof v === 'string' ? `'${v}` : v);

function plain(v: CellValue): Value {
  if (v instanceof DetailedCellError) return `#${v.type}`;
  return v ?? null;
}

function readSheet(xml: string, shared: string[]): Grid {
  const grid: Grid = [];
  const repeated = new Map<string, { formula: string; cell: string }>();
  for (const m of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const inside = m[2];
    if (!inside) continue;
    const tag = ` ${m[1]}`, cell = attribute(tag, 'r')!, type = attribute(tag, 't');
    const f = /<f(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inside);
    const raw = /<v>([\s\S]*?)<\/v>/.exec(inside)?.[1];
    let value: string | number | boolean | null = null;
    if (f) {
      let formula = unescape(f[2] ?? '');
      const group = f[1] && attribute(f[1], 't') === 'shared' ? attribute(f[1], 'si') : undefined;
      if (group !== undefined && formula) repeated.set(group, { formula, cell });
      else if (group !== undefined) {
        const first = repeated.get(group)!, [c0, r0] = split(first.cell), [c1, r1] = split(cell);
        formula = moveFormula(first.formula, r1 - r0, columnNumber(c1) - columnNumber(c0));
      }
      value = `=${formula.replace(/_xlfn\./g, '')}`;
    } else if (type === 'inlineStr') value = `'${texts(inside)}`;
    else if (raw === undefined) continue;
    else if (type === 's') value = `'${shared[Number(raw)] ?? ''}`;
    else if (type === 'str') value = `'${unescape(raw)}`;
    else if (type === 'b') value = raw === '1';
    else if (type === 'e') value = unescape(raw);
    else value = Number(raw);
    const [column, row] = split(cell);
    const line = (grid[row - 1] ??= []);
    line[columnNumber(column) - 1] = value === "'" ? null : value;
  }
  return Array.from(grid, (line) => Array.from(line ?? [], (v) => v ?? null));
}

function cellXml(cell: string, style: string | undefined, value: Value): string {
  const start = `<c r="${cell}"${style ? ` s="${style}"` : ''}`;
  if (value === null || value === '') return `${start}/>`;
  if (typeof value === 'number') return `${start}><v>${value}</v></c>`;
  if (typeof value === 'boolean') return `${start} t="b"><v>${Number(value)}</v></c>`;
  return `${start} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
}

export function writeCells(xml: string, edits: Map<string, Value>): string {
  xml = ungroup(xml, edits);
  const byRow = Map.groupBy([...edits], ([cell]) => split(cell)[1]);
  const change = (body: string, list: [string, Value][]): string => {
    for (const [cell, value] of list) {
      const found = new RegExp(`<c\\s(?:[^>]*\\s)?r="${cell}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(body);
      if (found) {
        body = body.slice(0, found.index) + cellXml(cell, attribute(/^<c[^>]*>/.exec(found[0])![0], 's'), value) + body.slice(found.index + found[0].length);
        continue;
      }
      const column = columnNumber(split(cell)[0]);
      const next = [...body.matchAll(/<c\s[^>]*?r="([A-Z]+)\d+"/g)].find((m) => columnNumber(m[1]!) > column);
      const at = next?.index ?? body.length;
      body = body.slice(0, at) + cellXml(cell, undefined, value) + body.slice(at);
    }
    return body;
  };
  xml = xml.replace(/<row\s([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, (all, attributes: string, body: string | undefined) => {
    const row = Number(attribute(` ${attributes}`, 'r')), list = byRow.get(row);
    if (!list) return all;
    byRow.delete(row);
    return `<row ${attributes.trimEnd()}>${change(body ?? '', list)}</row>`;
  });
  for (const [row, list] of [...byRow].sort((a, b) => a[0] - b[0])) {
    const next = [...xml.matchAll(/<row\s[^>]*?r="(\d+)"/g)].find((m) => Number(m[1]) > row);
    const at = next?.index ?? xml.indexOf('</sheetData>');
    if (at < 0) throw new Error('The sheet is empty');
    xml = `${xml.slice(0, at)}<row r="${row}">${change('', list)}</row>${xml.slice(at)}`;
  }
  return xml;
}

/** When the cell that holds a repeated formula is written over, the cells that share it get their own copy first. */
function ungroup(xml: string, edits: Map<string, Value>): string {
  const groups = new Map<string, { formula: string; cell: string }>();
  for (const m of xml.matchAll(/<c\s([^>]*)>\s*<f\s([^>]*[^/])>([^<]*)<\/f>/g)) {
    const cell = attribute(` ${m[1]}`, 'r')!, group = attribute(` ${m[2]}`, 't') === 'shared' ? attribute(` ${m[2]}`, 'si') : undefined;
    if (group !== undefined && edits.has(cell)) groups.set(group, { formula: unescape(m[3]!), cell });
  }
  if (!groups.size) return xml;
  return xml.replace(/(<c\s([^>]*)>\s*)<f\s([^>]*?)(?:\/>|>[^<]*<\/f>)/g, (all, before: string, tag: string, f: string) => {
    const first = attribute(` ${f}`, 't') === 'shared' ? groups.get(attribute(` ${f}`, 'si') ?? '') : undefined;
    if (!first) return all;
    const [c0, r0] = split(first.cell), [c1, r1] = split(attribute(` ${tag}`, 'r')!);
    return `${before}<f>${escape(moveFormula(first.formula, r1 - r0, columnNumber(c1) - columnNumber(c0)))}</f>`;
  });
}
