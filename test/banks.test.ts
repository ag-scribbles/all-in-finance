import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readKnownBank } from '../src/banks.ts';
import type { Line } from '../src/parse-pdf.ts';

/** Words at the end of a line sit in the amount column. */
const page = (text: string): Line[] => text.trim().split('\n').map((row) => {
  const words = row.trim().split(' ');
  return { text: words.join(' '), words: words.map((w, i) => ({ text: w, left: i * 20, right: i === words.length - 1 && /\.\d\d$/.test(w) ? 240 : i * 20 + 18 })) };
});

test('banamex card with all its numbers as text', () => {
  const [s] = readKnownBank(page(`
    Estado de Cuenta Mensual
    Periodo: 20-nov-2026 al 18-dic-2026
    Número de tarjeta 1111 2222 3333 4444
    Fecha límite de pago: viernes, 8-ene-2027
    Pago para no generar intereses:2 $150.50
    Pago mínimo:4 $30.00
    Adeudo del periodo anterior = $80.00
    Cargos regulares (no a meses) +$150.50
    Saldo cargos regulares: $150.50
    Saldo cargos a meses: $0.00
    -$80.00 = +$80.00 +$0.00 +$0.00 +$0.00 +$0.00 +$0.00
    23-nov-2026 23-nov-2026 SU ABONO...GRACIAS -$80.00
    28-nov-2026 30-nov-2026 TIENDA INVENTADA +$150.50
    Banco Nacional de México, S.A.`))!;
  assert.equal(s!.account.name, 'MX - Banamex credit card 4444');
  assert.deepEqual(s!.parsed.rows.map((r) => [r.date, r.amount, r.tag]), [['2026-11-23', 80, 'payment'], ['2026-11-28', -150.5, undefined]]);
  assert.deepEqual([s!.parsed.openingBalance, s!.parsed.closingBalance], [80, 150.5]);
  assert.deepEqual([s!.parsed.obligation?.due, s!.parsed.obligation?.full, s!.parsed.obligation?.minimum], ['2027-01-08', 150.5, 30]);
});
