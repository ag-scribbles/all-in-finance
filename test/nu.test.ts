import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readKnownBank } from '../src/banks.ts';
import { checkBalance } from '../src/import.ts';
import type { Line } from '../src/parse-pdf.ts';

/** Every value here is invented. The layouts are the ones that Nu prints. */
const page = (text: string): Line[] => text.trim().split('\n').map((row) => { const words = row.trim().split(' '); return { text: words.join(' '), words: words.map((w, i) => ({ text: w, left: i * 20, right: i * 20 + 18 })) }; });
const read = (text: string) => { const [s, ...more] = readKnownBank(page(text))!; assert.equal(more.length, 0); return { name: s!.account.name, ...s!.parsed, check: checkBalance(s!.parsed, s!.account).balance }; };

test('nu account: its Cajitas are part of it, and what the money earned is income', () => {
  const s = read(`
    Ana Prueba Ejemplo
    Cuenta Nu: 00000005678
    Periodo: del 01 al 31 oct 2026
    Saldo inicial $2,000.00
    Depósitos +$900.00
    Gastos -$350.00
    Comisiones cobradas por Nu $0.00
    Dinero generado este mes $12.34
    Saldo al generar este estado de cuenta $2,562.34
    Detalle de movimientos en tu cuenta
    FECHA DEL 01 AL 31 OCT 2026 (31 DÍAS) MONTO EN PESOS
    MEXICANOS
    20 OCT 2026 Ana Prueba Transferencia -$300.00
    Transferencia SPEI, Hora: 10:00:00, Enviado a BANCO UNO. Al cliente
    Ana Prueba (Dato no verificado por esta institución), por
    concepto Renta de octubre. A la cuenta 000000000000000000 clabe,
    20 OCT 2026 Retiro de Cajita: viaje +$300.00
    12 OCT 2026 Depósito a Cajita: viaje -$700.00
    1 de 6
    10 OCT
    Empresa Inventada Depósito +$900.00
    2026
    05 OCT 2026 Tienda Inventada -$50.00
    Con estos movimientos, tu saldo promedio del periodo fue de $2,100.00
    Nubank, S.A., Institución de Banca Múltiple
    Detalle de movimientos de tus cajitas
    20 OCT 2026 Retiro de Cajita: viaje -$300.00
    12 OCT 2026 Depósito a Cajita: viaje +$700.00
    DINERO GENERADO EN TU CUENTA NU DEL 01 AL 31 OCT 2026 (31 DÍAS)`);
  assert.deepEqual([s.name, s.from, s.through, s.openingBalance, s.closingBalance, s.check], ['MX - Nu account 5678', '2026-10-01', '2026-10-31', 2000, 2562.34, 'ok']);
  assert.deepEqual(s.rows.map((r) => [r.date, r.amount, r.description]), [['2026-10-20', -300, 'Ana Prueba Transferencia Enviado a BANCO UNO Renta de octubre'], ['2026-10-10', 900, 'Empresa Inventada Depósito'], ['2026-10-05', -50, 'Tienda Inventada'], ['2026-10-31', 12.34, 'Rendimiento de tu dinero en Nu']]);
});

test('nu card, first layout: dates without a year, and a plan of payments', () => {
  const s = read(`
    Periodo: 20 DIC 2025 - 20 ENE 2026 (31 días)
    Fecha de corte: 20 ENE 2026
    Fecha límite de pago: 30 ENE 2026
    Pago para no generar intereses: $1,170
    Pago mínimo requerido: $120.50
    TARJETA: 5555 •••• •••• 4321
    Tasa de interés anual ordinaria 78.50%
    Saldo inicial del periodo (DIC 2025) $400.00
    Pagos a tu tarjeta en el periodo - $400.00
    TRANSACCIONES DE 20 DIC 2025 A 20 ENE 2026 (31 DÍAS) MONTOS EN PESOS MEXICANOS
    22 DIC ¡Muchas gracias! Pago a tu tarjeta de crédito - $400.00
    24 DIC Supermercado Mercado Inventado $900.00
    28 DIC Electrónicos Tienda Uno $1,200.00
    03 ENE Ajuste Abono por plan de pagos fijos - $1,200.00
    04 ENE Otros Plan de pagos fijos enero - 1/6 $250.00
    09 ENE Devolución Tienda Dos - $80
    15 ENE Compras en línea Tienda Tres $100
    Saldo final del periodo $1,170.00
    28 DIC Tienda Uno $1,200.00 40.00% 1/6 $250.00
    En Nu México Financiera, S. A. de C. V., Sociedad Financiera`);
  assert.deepEqual([s.name, s.from, s.through, s.openingBalance, s.closingBalance, s.check], ['MX - Nu credit card 4321', '2025-12-20', '2026-01-20', 400, 1170, 'ok']);
  assert.deepEqual(s.rows.map((r) => [r.date, r.amount, r.description, r.tag]), [['2025-12-22', 400, 'Pago a tu tarjeta de crédito', 'payment'], ['2025-12-24', -900, 'Mercado Inventado', undefined], ['2025-12-28', -1200, 'Tienda Uno', undefined], ['2026-01-03', 1200, 'Abono por plan de pagos fijos', 'installment'], ['2026-01-04', -250, 'Plan de pagos fijos enero - 1/6', 'installment'], ['2026-01-09', 80, 'Devolución Tienda Dos', undefined], ['2026-01-15', -100, 'Tienda Tres', undefined]]);
  assert.deepEqual(s.obligation, { due: '2026-01-30', full: 1170, minimum: 120.5, owed: 2420, annualRate: 78.5 });
  assert.deepEqual(s.plans, [{ name: 'Tienda Uno', amount: 1200, owed: 1250, billed: 1, of: 6, monthly: 250, fee: 0, next: '2026-01-28' }]);
});

const second = `
    ¡Hola, Ana! Página 1 de 7
    CALLE INVENTADA 1 11 SEP 2026 al 10 OCT
    Periodo:
    COL INVENTADA 2026
    00000 Fecha de corte: 10 OCT 2026
    Número de días en el periodo: 30 días
    Fecha límite de pago : Martes, 20 OCT 2026
    Producto: Tarjeta de Crédito Nu
    Pago para no generar intereses :
    $1,015.80
    Número de tarjeta: XXXX-XXXX-XXXX-8765
    Pago mínimo + compras y
    3 $300.00
    Pago mínimo : $95.00
    Adeudo del periodo anterior = $500.00 Monto de intereses pagados en los
    Cargos regulares (no a meses) + $750.00
    Cargos y compras a meses (capital) + $200.00
    Monto de intereses + $50.00
    Monto de comisiones + $0.00
    IVA de intereses y comisiones + $8.00
    Pagos y abonos - $492.20
    Límite de crédito $20,000.00
    TASA DE INTERÉS ANUAL ORDINARIA VARIABLE
    98.7% Sin IVA 65.25%
    COMPRAS Y CARGOS DIFERIDOS A MESES SIN INTERESES
    02 AGO 2026 Tienda A Meses | RFC: S.I. $1,200.00 $800.00 $200.00 2 de 6 0.00%
    CARGOS, ABONOS Y COMPRAS REGULARES (NO A MESES)
    Fecha de cargo Descripción del movimiento Monto
    14 SEP 2026 15 SEP 2026 Tienda Inventada | RFC: S.I. +$250.00
    18 SEP 2026 18 SEP 2026 ¡Gracias por tu pago! | RFC: S.I. -$492.20
    Abono (con cuenta Nu)
    Página 5 de 7
    CARGOS, ABONOS Y COMPRAS REGULARES (NO A MESES)
    01 OCT 2026 03 OCT 2026 Gasolinera Inventada | RFC: XXX010101XX1 +$500.00
    Total de cargos +$750.00
    Total de abonos -$492.20
    Nubank, S.A. Institución de Banca Múltiple`;
test('nu card, second layout: interest, installments and the minimum', () => {
  const s = read(second);
  assert.deepEqual([s.name, s.from, s.through, s.openingBalance, s.closingBalance, s.annualRate, s.check], ['MX - Nu credit card 8765', '2026-09-11', '2026-10-10', 500, 1015.8, 65.25, 'ok']);
  assert.deepEqual(s.rows.map((r) => [r.date, r.amount, r.description, r.tag]), [['2026-09-14', -250, 'Tienda Inventada', undefined], ['2026-09-18', 492.2, '¡Gracias por tu pago!', 'payment'], ['2026-10-01', -500, 'Gasolinera Inventada', undefined], ['2026-10-10', -200, 'Compras a meses de este periodo', 'installment'], ['2026-10-10', -50, 'Intereses', 'fee'], ['2026-10-10', -8, 'IVA de intereses y comisiones', 'fee']]);
  assert.deepEqual(s.obligation, { due: '2026-10-20', full: 1015.8, minimum: 95, owed: 1815.8, annualRate: 65.25 });
  assert.deepEqual(s.plans?.map((p) => [p.name, p.owed, p.billed, p.of, p.monthly, p.next]), [['Tienda A Meses', 800, 2, 6, 200, '2026-11-02']]);
  // A line that could not be read shows as a balance that does not match.
  assert.equal(read(second.replace('+$500.00', '')).check, 'off');
});

test('nu: another bank that only names it is not one of its statements', () => {
  assert.equal(readKnownBank(page('Banco Inventado\n01 OCT 2026 Transferencia a Nu México Financiera -$10.00')), null);
});
