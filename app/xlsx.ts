// Writes a new Excel file: cells, styles, lists, colors by rule, and simple bar charts. It knows only what build.ts needs.
import { strToU8, zipSync } from 'fflate';
import { columnLetters, columnNumber } from './workbook.ts';

export type Style = {
  bold?: boolean; color?: string; size?: number; underline?: boolean; strike?: boolean; fill?: string; format?: string;
  align?: 'left' | 'center' | 'right'; top?: boolean; wrap?: boolean; indent?: boolean; border?: 'line' | 'top';
};
type Content = string | number | null;
type Rule = { cells: string; formula: string; style: Style } | { cells: string; bar: string };
type Chart = { title: string; at: [column: number, row: number]; labels: string; series: { name: string; values: string; color: string }[] };

const FONT = 'Arial', INK = '1F2937';
const xml = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';
const split = (ref: string): [string, number] => { const m = /^([A-Z]+)(\d+)$/.exec(ref)!; return [m[1]!, Number(m[2])]; };

export class Sheet {
  readonly name: string;
  tab: string;
  cells = new Map<number, Map<number, { value: Content; style: Style }>>();
  widths: number[] = [];
  hiddenColumns = new Set<string>();
  hiddenRows = new Set<number>();
  heights = new Map<number, number>();
  merged: string[] = [];
  lists: { cells: string; formula: string; strict: boolean }[] = [];
  rules: Rule[] = [];
  links: { cell: string; to: string }[] = [];
  charts: Chart[] = [];
  freeze?: string;
  filter?: string;

  constructor(name: string, tab: string) { this.name = name; this.tab = tab; }

  /** Text that starts with "=" is a formula. Use `text` for something a person typed. */
  put(ref: string, value: Content, style: Style = {}): void {
    const [letters, row] = split(ref), column = columnNumber(letters);
    let line = this.cells.get(row);
    if (!line) this.cells.set(row, (line = new Map()));
    line.set(column, { value, style });
  }
  text(ref: string, value: string | null, style: Style = {}): void { this.put(ref, value === null ? null : `'${value}`, style); }
  value(ref: string, value: Content): void { const [letters, row] = split(ref); this.cells.get(row)!.get(columnNumber(letters))!.value = value; }
  restyle(ref: string, style: Style): void {
    const [letters, row] = split(ref), cell = this.cells.get(row)?.get(columnNumber(letters));
    if (cell) cell.style = { ...cell.style, ...style }; else this.put(ref, null, style);
  }
}

class Styles {
  private fonts = new Map<string, number>();
  private fills = new Map<string, number>([['<patternFill patternType="none"/>', 0], ['<patternFill patternType="gray125"/>', 1]]);
  private borders = new Map<string, number>([['<left/><right/><top/><bottom/><diagonal/>', 0]]);
  private formats = new Map<string, number>();
  private xfs = new Map<string, number>();
  private dxfs: string[] = [];
  constructor() { this.of({}); }

  private index(map: Map<string, number>, key: string, from = 0): number {
    if (!map.has(key)) map.set(key, map.size + from);
    return map.get(key)!;
  }
  private font(s: Style): string { return `${s.bold ? '<b/>' : ''}${s.strike ? '<strike/>' : ''}${s.underline ? '<u/>' : ''}<sz val="${s.size ?? 10}"/><color rgb="FF${s.color ?? INK}"/><name val="${FONT}"/>`; }
  of(s: Style): number {
    const font = this.index(this.fonts, this.font(s)), fill = s.fill ? this.index(this.fills, `<patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/></patternFill>`) : 0;
    const border = s.border === 'line' ? this.index(this.borders, '<left/><right/><top/><bottom style="thin"><color rgb="FFE5E7EB"/></bottom><diagonal/>') : s.border === 'top' ? this.index(this.borders, '<left/><right/><top style="thin"><color rgb="FF6B7280"/></top><bottom/><diagonal/>') : 0;
    const format = s.format ? this.index(this.formats, s.format, 164) : 0;
    const align = `<alignment${s.align ? ` horizontal="${s.align}"` : ''} vertical="${s.top ? 'top' : 'center'}"${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ' indent="1"' : ''}/>`;
    return this.index(this.xfs, `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`);
  }
  rule(s: Style): number {
    const font = s.bold || s.color || s.strike ? `<font>${s.bold ? '<b/>' : ''}${s.strike ? '<strike/>' : ''}${s.color ? `<color rgb="FF${s.color}"/>` : ''}</font>` : '';
    return this.dxfs.push(`<dxf>${font}${s.fill ? `<fill><patternFill patternType="solid"><bgColor rgb="FF${s.fill}"/></patternFill></fill>` : ''}</dxf>`) - 1;
  }
  xml(): string {
    const all = (tag: string, one: string, map: Map<string, number>) => `<${tag} count="${map.size}">${[...map.keys()].map((k) => (one ? `<${one}>${k}</${one}>` : k)).join('')}</${tag}>`;
    return `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main">${this.formats.size ? `<numFmts count="${this.formats.size}">${[...this.formats].map(([f, id]) => `<numFmt numFmtId="${id}" formatCode="${xml(f)}"/>`).join('')}</numFmts>` : ''}${all('fonts', 'font', this.fonts)}${all('fills', 'fill', this.fills)}${all('borders', 'border', this.borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${all('cellXfs', '', this.xfs)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${this.dxfs.length}">${this.dxfs.join('')}</dxfs></styleSheet>`;
  }
}

function cell(ref: string, value: Content, style: number): string {
  if (value === null || value === '' || value === "'") return `<c r="${ref}" s="${style}"/>`;
  if (typeof value === 'number') return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  if (value.startsWith('=')) return `<c r="${ref}" s="${style}"><f>${xml(value.slice(1))}</f></c>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value.startsWith("'") ? value.slice(1) : value)}</t></is></c>`;
}

function sheetXml(s: Sheet, styles: Styles, first: boolean): string {
  const rows = [...s.cells].sort((a, b) => a[0] - b[0]).map(([row, line]) => {
    const height = s.heights.get(row);
    return `<row r="${row}"${height ? ` ht="${height}" customHeight="1"` : ''}${s.hiddenRows.has(row) ? ' hidden="1"' : ''}>${[...line].sort((a, b) => a[0] - b[0]).map(([c, x]) => cell(`${columnLetters(c)}${row}`, x.value, styles.of(x.style))).join('')}</row>`;
  }).join('');
  const columns = Array.from({ length: Math.max(s.widths.length, ...[...s.hiddenColumns].map(columnNumber)) }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${s.widths[i] ?? 12}" customWidth="1"${s.hiddenColumns.has(columnLetters(i + 1)) ? ' hidden="1"' : ''}/>`).join('');
  let pane = '';
  if (s.freeze) {
    const [letters, row] = split(s.freeze), x = columnNumber(letters) - 1, y = row - 1, name = x && y ? 'bottomRight' : x ? 'topRight' : 'bottomLeft';
    pane = `<pane${x ? ` xSplit="${x}"` : ''}${y ? ` ySplit="${y}"` : ''} topLeftCell="${s.freeze}" activePane="${name}" state="frozen"/><selection pane="${name}"/>`;
  }
  const rules = s.rules.map((r, i) => `<conditionalFormatting sqref="${r.cells}">${'bar' in r
    ? `<cfRule type="dataBar" priority="${i + 1}"><dataBar><cfvo type="num" val="0"/><cfvo type="num" val="1"/><color rgb="FF${r.bar}"/></dataBar></cfRule>`
    : `<cfRule type="expression" dxfId="${styles.rule(r.style)}" priority="${i + 1}"><formula>${xml(r.formula)}</formula></cfRule>`}</conditionalFormatting>`).join('');
  const lists = s.lists.length ? `<dataValidations count="${s.lists.length}">${s.lists.map((l) => `<dataValidation type="list" allowBlank="1" showErrorMessage="${Number(l.strict)}" errorTitle="Not on the list" error="Pick one from the list." sqref="${l.cells}"><formula1>${xml(l.formula)}</formula1></dataValidation>`).join('')}</dataValidations>` : '';
  return `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheetPr><tabColor rgb="FF${s.tab}"/><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0"${first ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${columns ? `<cols>${columns}</cols>` : ''}<sheetData>${rows}</sheetData>${s.filter ? `<autoFilter ref="${s.filter}"/>` : ''}${s.merged.length ? `<mergeCells count="${s.merged.length}">${s.merged.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}${rules}${lists}${s.links.length ? `<hyperlinks>${s.links.map((l) => `<hyperlink ref="${l.cell}" location="${xml(l.to)}"/>`).join('')}</hyperlinks>` : ''}<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>${s.charts.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
}

function chartXml(c: Chart): string {
  const words = (size: number, bold: boolean) => `<a:defRPr sz="${size}" b="${Number(bold)}"/>`;
  return `${HEAD}<c:chartSpace xmlns:c="${NS}/drawingml/2006/chart" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr>${words(1200, true)}</a:pPr><a:r><a:rPr lang="en-US" sz="1200" b="1"/><a:t>${xml(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${c.series.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>${xml(s.name)}</c:f></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/><c:cat><c:strRef><c:f>${xml(c.labels)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${xml(s.values)}</c:f></c:numRef></c:val></c:ser>`).join('')}<c:gapWidth val="60"/><c:axId val="10"/><c:axId val="20"/></c:barChart><c:catAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:crossAx val="20"/><c:crosses val="autoZero"/></c:catAx><c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="E5E7EB"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="$#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="10"/><c:crosses val="autoZero"/></c:valAx></c:plotArea>${c.series.length > 1 ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ''}<c:plotVisOnly val="0"/></c:chart></c:chartSpace>`;
}

/** The bytes of the .xlsx file. `names` are the named cells, such as cash_now. */
export function writeXlsx(sheets: Sheet[], names: Map<string, string>): Uint8Array {
  const files: Record<string, Uint8Array> = {}, styles = new Styles(), parts: string[] = [];
  const add = (path: string, content: string, type?: string) => { files[path] = strToU8(content); if (type) parts.push(`<Override PartName="/${path}" ContentType="application/${type}+xml"/>`); };
  const relations = (list: [id: string, type: string, target: string][]) => `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  let charts = 0;
  sheets.forEach((s, i) => {
    add(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, styles, i === 0), 'vnd.openxmlformats-officedocument.spreadsheetml.worksheet');
    if (!s.charts.length) return;
    const ids = s.charts.map((c) => { add(`xl/charts/chart${++charts}.xml`, chartXml(c), 'vnd.openxmlformats-officedocument.drawingml.chart'); return charts; });
    add(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, relations([['rId1', 'drawing', `../drawings/drawing${i + 1}.xml`]]));
    add(`xl/drawings/_rels/drawing${i + 1}.xml.rels`, relations(ids.map((id, k) => [`rId${k + 1}`, 'chart', `../charts/chart${id}.xml`])));
    add(`xl/drawings/drawing${i + 1}.xml`, `${HEAD}<xdr:wsDr xmlns:xdr="${NS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}/drawingml/2006/main">${s.charts.map((c, k) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${c.at[0]}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.at[1]}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="6120000" cy="2736000"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${k + 2}" name="Chart ${k + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS}/drawingml/2006/chart"><c:chart xmlns:c="${NS}/drawingml/2006/chart" xmlns:r="${NS}/officeDocument/2006/relationships" r:id="rId${k + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`).join('')}</xdr:wsDr>`, 'vnd.openxmlformats-officedocument.drawing');
  });
  const filters = sheets.flatMap((s, i) => (s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>`] : []));
  add('xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${filters.join('')}${[...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, ref]) => `<definedName name="${n}">${xml(ref)}</definedName>`).join('')}</definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`, 'vnd.openxmlformats-officedocument.spreadsheetml.sheet.main');
  add('xl/_rels/workbook.xml.rels', relations([...sheets.map((_, i): [string, string, string] => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]), ['rIdStyles', 'styles', 'styles.xml']]));
  add('xl/styles.xml', styles.xml(), 'vnd.openxmlformats-officedocument.spreadsheetml.styles');
  add('_rels/.rels', relations([['rId1', 'officeDocument', 'xl/workbook.xml']]));
  add('[Content_Types].xml', `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.join('')}</Types>`);
  return zipSync(files, { level: 6 });
}
