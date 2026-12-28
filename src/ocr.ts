// Reads the text of a picture on this device, with Tesseract. The picture is never sent anywhere and never kept.
import { gunzipSync } from 'fflate';
import { ocrLetters, ocrProgram } from './ocr-files.ts';

export type Word = { text: string; left: number; right: number; top: number; bottom: number };
/** One row of the screen, from left to right. */
export type Row = { text: string; words: Word[]; top: number; bottom: number };

type Reader = { api: any; files: any }; // eslint-disable-line -- the package has no types
let reader: Promise<Reader> | null = null;
async function start(): Promise<Reader> {
  const make = ((await import('tesseract.js-core/tesseract-core-simd-lstm.js' as string)) as { default: (o: unknown) => Promise<any> }).default; // eslint-disable-line
  const [wasmBinary, letters] = await Promise.all([ocrProgram(), ocrLetters()]);
  const engine = await make({ wasmBinary }), files = engine.FS, api = new engine.TessBaseAPI();
  files.writeFile('eng.traineddata', gunzipSync(letters));
  if (api.Init(null, 'eng', 1) !== 0) throw new Error('the text reader did not start');
  api.SetVariable('tessedit_pageseg_mode', '11'); // Pieces of text anywhere, as on a phone screen.
  return { api, files };
}

/** Words that share a height are one row, also when the screen has columns. */
export function rowsOf(words: Word[]): Row[] {
  const rows: Row[] = [];
  for (const w of [...words].sort((a, b) => a.top + a.bottom - b.top - b.bottom)) {
    const middle = (w.top + w.bottom) / 2, last = rows.at(-1), size = (x: { top: number; bottom: number }) => x.bottom - x.top;
    if (last && middle > last.top && middle < last.bottom && Math.abs(middle - (last.top + last.bottom) / 2) < Math.min(size(w), size(last)) * 0.6) {
      last.words.push(w); last.top = Math.min(last.top, w.top); last.bottom = Math.max(last.bottom, w.bottom);
    } else rows.push({ text: '', words: [w], top: w.top, bottom: w.bottom });
  }
  for (const r of rows) { r.words.sort((a, b) => a.left - b.left); r.text = r.words.map((w) => w.text).join(' '); }
  return rows;
}

export async function readPicture(png: Uint8Array): Promise<Row[]> {
  reader ??= start();
  let ready: Reader;
  try { ready = await reader; } catch (e) { reader = null; throw e; }
  const { api, files } = ready;
  files.writeFile('/input', png);
  try {
    if (api.SetImageFile(1, 0) !== 0) throw new Error('it is not a picture the app can open');
    if (api.Recognize(null) !== 0) throw new Error('its text could not be read');
    const words = (api.GetTSVText(0) as string).split('\n').map((l) => l.split('\t')).filter((c) => c[0] === '5' && c[11]?.trim() && Number(c[10]) > 20)
      .map((c) => ({ text: c[11]!.trim(), left: Number(c[6]), right: Number(c[6]) + Number(c[8]), top: Number(c[7]), bottom: Number(c[7]) + Number(c[9]) }));
    return rowsOf(words);
  } finally { files.unlink('/input'); api.Clear?.(); }
}
