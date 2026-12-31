// Some banks draw the numbers of a statement as small pictures, one for each letter, so a PDF reader finds no text there.
// This puts those pictures on a blank page and reads them with the same text reader as the screenshots, on this device.
import { zlibSync } from 'fflate';

type Stamp = { left: number; top: number; width: number; height: number; data: Uint8Array; columns: number; lines: number };
const SCALE = 240 / 72;

/** A gray picture as PNG. */
export function png(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const part = (name: string, body: Uint8Array) => {
    const out = new Uint8Array(body.length + 12), view = new DataView(out.buffer);
    view.setUint32(0, body.length); out.set([...name].map((x) => x.charCodeAt(0)), 4); out.set(body, 8); view.setUint32(body.length + 8, crc(out.subarray(4, body.length + 8)));
    return out;
  };
  const head = new Uint8Array(13), view = new DataView(head.buffer), rows = new Uint8Array((width + 1) * height);
  view.setUint32(0, width); view.setUint32(4, height); head.set([8, 0, 0, 0, 0], 8);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', zlibSync(rows)), part('IEND', new Uint8Array(0))], out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

/** The one-color pictures of a page of pdf.js, with their place. */
async function stampsOf(page: any, OPS: Record<string, number>): Promise<Stamp[]> { // eslint-disable-line -- pdf.js does not type its drawing steps
  const { fnArray, argsArray } = await page.getOperatorList(), [, bottom, , top] = page.view as number[], out: Stamp[] = [], kept: Matrix[] = [];
  let now: Matrix = [1, 0, 0, 1, 0, 0];
  const put = (img: any, m: Matrix) => { // eslint-disable-line
    const from = typeof img?.data === 'string' ? (page.objs.has(img.data) ? page.objs.get(img.data) : page.commonObjs.has(img.data) ? page.commonObjs.get(img.data) : null) : img;
    if (!from?.data?.length || !from.width || !from.height || Math.abs(m[1]) + Math.abs(m[2]) > 0.01) return;
    out.push({ left: Math.min(m[4], m[4] + m[0]), top: top! - Math.max(m[5], m[5] + m[3]), width: Math.abs(m[0]), height: Math.abs(m[3]), data: from.data, columns: from.width, lines: from.height });
  };
  void bottom;
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: kept.push(now); break;
      case OPS.restore: now = kept.pop() ?? now; break;
      case OPS.transform: now = times(now, [...a] as Matrix); break;
      case OPS.paintImageMaskXObject: put(a[0], now); break;
      case OPS.paintImageMaskXObjectGroup: for (const x of a[0]) put(x, times(now, [...x.transform] as Matrix)); break;
      case OPS.paintImageMaskXObjectRepeat: for (let k = 0; k < a[5].length; k += 2) put(a[0], times(now, [a[1], a[2] ?? 0, a[3] ?? 0, a[4], a[5][k], a[5][k + 1]])); break;
    }
  }
  return out;
}

/** The text that a page has as pictures, row by row. */
export async function drawnText(data: Uint8Array, pages = 1): Promise<string[]> {
  const { warn, log } = console;
  console.warn = console.log = () => {};
  let pdf: typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  try { pdf = await import('pdfjs-dist/legacy/build/pdf.mjs'); } finally { Object.assign(console, { warn, log }); }
  const task = pdf.getDocument({ data, verbosity: 0, useSystemFonts: false, disableFontFace: true, isOffscreenCanvasSupported: false }), out: string[] = [];
  try {
    const doc = await task.promise, { readPicture } = await import('./ocr.ts');
    for (let n = 1; n <= Math.min(pages, doc.numPages); n++) {
      const page = await doc.getPage(n), stamps = (await stampsOf(page, pdf.OPS as never)).filter((s) => s.width < 40 && s.height < 40 && s.width * s.height > 1);
      if (stamps.length < 5) continue;
      const left = Math.min(...stamps.map((s) => s.left)) - 8, top = Math.min(...stamps.map((s) => s.top)) - 8;
      const width = Math.ceil((Math.max(...stamps.map((s) => s.left + s.width)) + 8 - left) * SCALE), height = Math.ceil((Math.max(...stamps.map((s) => s.top + s.height)) + 8 - top) * SCALE), pixels = new Uint8Array(width * height).fill(255);
      for (const s of stamps) {
        const x0 = Math.round((s.left - left) * SCALE), y0 = Math.round((s.top - top) * SCALE), w = Math.max(1, Math.round(s.width * SCALE)), h = Math.max(1, Math.round(s.height * SCALE)), stride = (s.columns + 7) >> 3;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const c = Math.floor(((x + 0.5) * s.columns) / w), l = Math.floor(((y + 0.5) * s.lines) / h);
          if (!((s.data[l * stride + (c >> 3)]! >> (7 - (c & 7))) & 1)) pixels[(y0 + y) * width + x0 + x] = 0;
        }
      }
      out.push(...(await readPicture(png(pixels, width, height))).map((r) => r.text));
    }
  } finally { await task.destroy(); }
  return out;
}
