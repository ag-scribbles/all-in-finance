import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { importAll } from '../src/import.ts';
import { drawnText } from '../src/pictures.ts';
import { yearlyRate } from '../src/rate.ts';

test('rate: found beside its label or under it, however the bank writes it', () => {
  assert.equal(yearlyRate(['Tasa Personal Anualizada: 0.00000%', 'CAT Informativo*: 0.0% Sin IVA', 'Tasa Actual Saldo Promedio Diario', 'Tasa de Interés Anual Por Crédito 47.25% 1,000.00 MN']), 47.25);
  assert.equal(yearlyRate(['CAT:10 TASA DE INTERES ANUAL VARIABLE', '71.4% Sin IVA 52.75%']), 52.75);
  assert.equal(yearlyRate(['TASA DE INTERÉS ANUAL', 'Ordinaria', '38.5 %']), 38.5);
  assert.equal(yearlyRate(['unlimited 1.50% cash back on all purchases', 'Penalty APR of 29.99%.', 'Your Annual Percentage Rate (APR) is the annual interest rate on your account.', 'Purchases 23.49%(v)(d) -0 - -0 -', 'Cash Advances 27.35%(v)(d)']), 23.49);
  assert.equal(yearlyRate(['Interest Charge Calculation', 'Annual Percentage Rate (APR)', 'Cash advance 29.24%', 'Standard 21.24%']), 21.24);
  assert.equal(yearlyRate(['Base 250.00 Impuesto 002-IVA Tasa 16.00% Importe 40.00', '3.5% (3.5 Pts)/$1 on travel', 'Total $20.00']), undefined);
});

/** A page whose letters are small one-color pictures, as Banamex makes them. */
async function drawnPdf(rows: string[], text = ''): Promise<Buffer> {
  const { createCanvas } = await import('@napi-rs/canvas' as string) as any; // eslint-disable-line -- it comes with pdf.js, and only this test draws with it
  const parts: Buffer[] = [], letters: { x: number; y: number; w: number; h: number; bits: Buffer }[] = [];
  rows.forEach((row, r) => { let x = 40; for (const c of row) {
    const ctx = createCanvas(60, 60).getContext('2d'); ctx.font = '34px Arial, Helvetica, DejaVu Sans, sans-serif'; const w = Math.ceil(ctx.measureText(c).width);
    if (c !== ' ') { ctx.fillText(c, 2, 40); const img = ctx.getImageData(0, 0, w + 4, 52).data, stride = (w + 11) >> 3, bits = Buffer.alloc(stride * 52, 255); for (let y = 0; y < 52; y++) for (let k = 0; k < w + 4; k++) if (img[(y * (w + 4) + k) * 4 + 3] > 128) bits[y * stride + (k >> 3)]! &= ~(128 >> (k & 7)); letters.push({ x, y: 700 - r * 30, w: w + 4, h: 52, bits }); }
    x += w * .3;
  } });
  const draw = letters.map((l, i) => `q ${l.w * .3} 0 0 ${l.h * .3} ${l.x} ${l.y} cm /I${i} Do Q`).join('\n') + `\n${text}`;
  const objects: [string, Buffer?][] = [['<< /Type /Catalog /Pages 2 0 R >>'], ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << ${letters.map((_, i) => `/I${i} ${6 + i} 0 R`).join(' ')} >> >> >>`], [`<< /Length ${draw.length} >>`, Buffer.from(draw, 'latin1')], ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'],
    ...letters.map((l): [string, Buffer] => { const z = deflateSync(l.bits); return [`<< /Type /XObject /Subtype /Image /ImageMask true /Width ${l.w} /Height ${l.h} /BitsPerComponent 1 /Filter /FlateDecode /Length ${z.length} >>`, z]; })];
  let at = 9; parts.push(Buffer.from('%PDF-1.4\n')); const places: number[] = [];
  objects.forEach(([o, data], i) => { const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o}\n`), ...(data ? [Buffer.from('stream\n'), data, Buffer.from('\nendstream\n')] : []), Buffer.from('endobj\n')]); places.push(at); at += b.length; parts.push(b); });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}
const typed = (rows: string[]) => rows.map((r, i) => `BT /F1 9 Tf 40 ${500 - i * 15} Td (${r.replace(/[()]/g, '')}) Tj ET`).join('\n');

test('rate: read from the statement when the bank draws the numbers as pictures', async () => {
  const file = await drawnPdf(['CAT TASA DE INTERES ANUAL', '71.4% Sin IVA 52.75%'], typed(['Statement period 11/20/2026 - 12/19/2026', '11/25/2026 Sample store 20.00', 'New balance 20.00']));
  assert.equal(yearlyRate(await drawnText(new Uint8Array(file))), 52.75);
  const root = mkdtempSync(join(tmpdir(), 'rate-')), dir = 'US - Sample card'; mkdirSync(join(root, dir)); writeFileSync(join(root, dir, 'a.pdf'), file);
  const { accounts, files } = await importAll(root, [{ account: { name: dir, type: 'credit', currency: 'USD', dateOrder: 'mdy' } as never, dirs: [dir] }], []);
  assert.equal(accounts[0]!.annualRate, 52.75, JSON.stringify(files));
});
