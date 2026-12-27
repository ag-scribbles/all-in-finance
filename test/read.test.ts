import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Account, Currency, Transaction } from '../src/types.ts';
import { dateAtStart, parseAmount } from '../src/text.ts';
import { parseCsv, parseOfx, parseTable } from '../src/parse-table.ts';
import { parseStatementLines, type Line } from '../src/parse-pdf.ts';
import { readKnownBank } from '../src/banks.ts';
import { mergeFiles, shouldFlip } from '../src/import.ts';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountFromFolder, findAccounts, misplacedFiles, monthFolder } from '../src/config.ts';
import { classify, flagCanceled, type Rules } from '../src/classify.ts';
import { rateOn, readReply } from '../src/fx.ts';
import { toTransactions, weekStart } from '../src/summary.ts';

const us = accountFromFolder('US - Test checking');
const card = accountFromFolder('US - Test credit card');
const mx = accountFromFolder('MX - Prueba débito');
const rules = JSON.parse(readFileSync(new URL('../rules.json', import.meta.url), 'utf8')) as Rules;
const csv = (text: string, account: Account = us) => parseTable(parseCsv(text), account);

/** Builds a PDF line from "text@left" pieces, 5 units per character. */
const line = (...pieces: [string, number][]): Line => {
  const words = pieces.flatMap(([text, left]) => [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], left: left + m.index * 5, right: left + (m.index + m[0].length) * 5 })));
  return { words, text: words.map((w) => w.text).join(' ') };
};

test('amounts', () => {
  const cases: [string, number | null][] = [['$1,234.56', 1234.56], ['(12.00)', -12], ['12.00-', -12], ['- 5.00', -5], ['-$5.00', -5], ['500.00 CR', 500], ['$ 80.10 MXN', 80.1], ['abc', null], ['', null], ['1,23', null]];
  for (const [text, value] of cases) assert.equal(parseAmount(text), value, text);
});

test('dates in both countries', () => {
  const read = (t: string, o: 'mdy' | 'dmy') => { const d = dateAtStart(t, o); return d && [d.year, d.month, d.day]; };
  assert.deepEqual(read('12/03/2026', 'mdy'), [2026, 12, 3]);
  assert.deepEqual(read('12/03/2026', 'dmy'), [2026, 3, 12]);
  assert.deepEqual(read('12/DIC OXXO', 'dmy'), [undefined, 12, 12]);
  assert.deepEqual(read('5 de enero de 2026', 'dmy'), [2026, 1, 5]);
  assert.deepEqual(read('05-ENE-26', 'dmy'), [2026, 1, 5]);
  assert.deepEqual(read('Dec 7, 2026', 'mdy'), [2026, 12, 7]);
  assert.equal(read('45/60 thing', 'mdy'), null);
  assert.equal(read('12.50 total', 'dmy'), null);
});

test('Mexican CSV with cargo and abono columns, after a preamble', () => {
  const { rows } = csv('Cuenta,****1234\nFecha,Descripción,Cargo,Abono,Saldo\n03/12/2026,"OXXO, CENTRO","1,086.50",,100\n04/12/2026,NOMINA,,8200.00,8300\n', mx);
  assert.deepEqual(rows, [
    { date: '2026-12-03', description: 'OXXO, CENTRO', amount: -1086.5 },
    { date: '2026-12-04', description: 'NOMINA', amount: 8200 },
  ]);
});

test('US CSV layouts', () => {
  assert.equal(csv('Status,Date,Description,Debit,Credit\nCleared,12/01/2026,SHOP,5.00,\nPending,12/02/2026,SHOP,9.00,\nCleared,12/02/2026,PAY,,-20.00\n').rows.map((r) => r.amount).join(), '-5,20');
  assert.deepEqual(csv('"12/01/2026","-45.10","*","","SOME STORE"\n').rows, [{ date: '2026-12-01', description: 'SOME STORE', amount: -45.1 }]);
  assert.throws(() => csv('hello,there\nno,data\n'), /date and amount/);
});

test('OFX', () => {
  const { rows } = parseOfx('<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201120000<TRNAMT>-10.50<NAME>A &amp; B</STMTTRN></BANKTRANLIST>');
  assert.deepEqual(rows, [{ date: '2026-12-01', description: 'A & B', amount: -10.5 }]);
});

test('Mexican PDF: columns, wrapped text, balance column and missing year across January', () => {
  const parsed = parseStatementLines([
    line(['Periodo DEL 15/12/2026 AL 14/01/2027', 40]),
    line(['Saldo anterior', 40], ['1,000.00', 540]),
    line(['OPER', 40], ['LIQ', 80], ['DESCRIPCION', 120], ['CARGOS', 370], ['ABONOS', 450], ['SALDO', 555]),
    line(['20/DIC', 40], ['20/DIC', 80], ['SPEI ENVIADO', 120], ['200.00', 370], ['800.00', 550]),
    line(['JUAN EJEMPLO', 120]),
    line(['02/ENE', 40], ['02/ENE', 80], ['DEPOSITO', 120], ['500.00', 450], ['1,300.00', 540]),
    line(['Saldo final', 40], ['1,300.00', 540]),
  ], mx);
  assert.deepEqual(parsed.rows, [
    { date: '2026-12-20', description: 'SPEI ENVIADO JUAN EJEMPLO', amount: -200 },
    { date: '2027-01-02', description: 'DEPOSITO', amount: 500 },
  ]);
  assert.equal(parsed.openingBalance, 1000);
  assert.equal(parsed.closingBalance, 1300);
  assert.deepEqual(parsed.warnings, []);
});

test('US PDF: money in and out under separate headings', () => {
  const parsed = parseStatementLines([
    line(['November 17, 2026 through December 16, 2026', 40]),
    line(['Beginning Balance', 40], ['$100.00', 300]),
    line(['Deposits and Additions', 40], ['50.00', 300]),
    line(['Electronic Withdrawals', 40], ['-20.00', 300]),
    line(['Ending Balance', 40], ['$130.00', 300]),
    line(['DEPOSITS AND ADDITIONS', 40]),
    line(['DATE', 40], ['DESCRIPTION', 90], ['AMOUNT', 300]),
    line(['12/01', 40], ['Payroll', 90], ['$50.00', 300]),
    line(['Total Deposits and Additions', 40], ['$50.00', 300]),
    line(['ELECTRONIC WITHDRAWALS', 40]),
    line(['DATE', 40], ['DESCRIPTION', 90], ['AMOUNT', 300]),
    line(['12/02', 40], ['Power company', 90], ['$20.00', 300]),
  ], us);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.amount]), [['2026-12-01', 50], ['2026-12-02', -20]]);
  assert.deepEqual([parsed.openingBalance, parsed.closingBalance], [100, 130]);
});

test('PDF amounts with no sign are reported, not trusted silently', () => {
  const parsed = parseStatementLines([line(['12/02/2026', 40], ['Something', 120], ['20.00', 300])], us);
  assert.match(parsed.warnings[0]!, /no sign/);
});

test('credit card signs', () => {
  const rows = (...a: [string, number][]) => a.map(([description, amount]) => ({ date: '2026-12-01', description, amount }));
  assert.equal(shouldFlip(rows(['SHOP', 5], ['PAYMENT THANK YOU', -5]), card, false), true);
  assert.equal(shouldFlip(rows(['SHOP', -5], ['PAYMENT THANK YOU', 5]), card, false), false);
  assert.equal(shouldFlip(rows(['SHOP', 5], ['STORE', 6]), card, false), true);
  assert.equal(shouldFlip(rows(['SALARY', 5]), us, false), false);
});

test('overlapping downloads count once, repeated purchases count twice', () => {
  const coffee = (file: string) => ({ date: '2026-12-01', description: file, amount: -5, file });
  assert.equal(mergeFiles([[coffee('a'), coffee('a')], [coffee('b')]]).length, 2);
});

test('transfers between own accounts, across currencies, are not income or spending', () => {
  const rates = { '2026-12-01': 18 };
  const tx = (account: Account, date: string, description: string, amount: number): Transaction => toTransactions(account, [{ date, description, amount, file: 'f' }], rates, null)[0]!;
  const list = [
    tx(us, '2026-12-01', 'WISE', -100), tx(mx, '2026-12-02', 'SPEI RECIBIDO', 1775),
    tx(us, '2026-12-01', 'CARD ONLINE PAYMENT', -400), tx(card, '2026-12-02', 'PAYMENT THANK YOU', 400),
    tx(us, '2026-12-01', 'ZELLE TO FRIEND', -30), tx(card, '2026-12-02', 'AMAZON REFUND', 25), tx(us, '2026-12-01', 'PAYROLL', 400),
    tx(us, '2026-12-03', 'COFFEE HOUSE', -4),
  ];
  classify(list, [us, card, mx], rules);
  assert.deepEqual(list.map((t) => t.kind), ['transfer', 'transfer', 'transfer', 'transfer', 'expense', 'expense', 'earning', 'expense']);
  assert.ok(list[4]!.review);
  assert.equal(list[7]!.category, 'Eating out', '"fee" must not match inside "coffee"');
});

test('exchange rates', () => {
  assert.equal(rateOn({ '2026-12-04': 18.2 }, '2026-12-06'), 18.2);
  assert.equal(rateOn({ '2026-12-04': 18.2 }, '2026-12-20'), null);
  assert.deepEqual(readReply({ base: 'USD', rates: { '2026-12-04': { MXN: 18.2 }, '2026-12-05': { MXN: 0 } } }), { '2026-12-04': 18.2 });
  assert.throws(() => readReply({ message: 'nope' }));
});

test('weeks and folder names', () => {
  assert.equal(weekStart('2026-12-20', 'monday'), '2026-12-14');
  assert.equal(weekStart('2026-12-20', 'sunday'), '2026-12-20');
  assert.equal(card.type, 'credit');
  assert.deepEqual([mx.currency, mx.type, mx.dateOrder], ['MXN', 'bank', 'dmy']);
  assert.throws(() => accountFromFolder('Chase'), /must start with/);
});

test('BBVA card statement: interest is spending, the payment is not', () => {
  const statement = readKnownBank([
    line(['TU PAGO REQUERIDO ESTE PERIODO', 300]),
    line(['Periodo: 06-nov-2026 al 05-dic-2026', 300]),
    line(['Fecha límite de pago:1 lunes, 28-dic-2026', 300]),
    line(['Número de tarjeta: 4000000000001234', 40]),
    line(['Adeudo del periodo anterior', 10], ['$1,000.00', 200]),
    line(['Monto de intereses8', 10], ['+ $40.00', 200]),
    line(['IVA de intereses y comisiones', 10], ['+ $6.40', 205]),
    line(['Saldo cargos regulares:', 300], ['$546.40', 520]),
    line(['21-nov-2026', 30], ['23-nov-2026', 110], ['BMOVIL.PAGO TDC', 200], ['-$500.00', 540]),
    line(['BBVA', 30]),
  ])![0]!;
  assert.equal(statement.account.name, 'MX - BBVA credit card 1234');
  assert.deepEqual(statement.parsed.rows.map((r) => [r.date, r.amount, r.tag]), [['2026-11-21', 500, 'payment'], ['2026-12-05', -40, 'fee'], ['2026-12-05', -6.4, 'fee']]);
  assert.deepEqual([statement.parsed.openingBalance, statement.parsed.closingBalance, statement.parsed.obligation?.due], [1000, 546.4, '2026-12-28']);
});

test('installments and transfers in the owner\'s name are not income or spending', () => {
  const make = (description: string, amount: number, tag?: Transaction['tag']): Transaction => ({ date: '2026-12-01', description, amount, tag, account: mx.name, currency: 'MXN', file: 'f', kind: 'expense', category: '', usd: 0, mxn: amount });
  const list = [make('TIENDA CARGO 02 DE 06', -100, 'installment'), make('COMISION', -5, 'fee'), make('SPEI RECIBIDO ANA MARIA,LOPEZ/RUIZ', 500), make('SPEI RECIBIDO LUIS,PEREZ/DIAZ', 500)];
  classify(list, [mx], rules, 'Ana Maria Lopez Ruiz');
  assert.deepEqual(list.map((t) => t.kind), ['transfer', 'expense', 'transfer', 'earning']);
});

test('money sent to a person does not pair with a card payment of similar size in the other currency', () => {
  const out: Transaction = { date: '2026-12-01', description: 'Zelle payment to friend', amount: -100, account: us.name, currency: 'USD', file: 'f', kind: 'expense', category: '', usd: -100, mxn: -1800 };
  const pay: Transaction = { date: '2026-12-02', description: 'Su abono', amount: 1800, tag: 'payment', account: card.name, currency: 'MXN', file: 'f', kind: 'expense', category: '', usd: 100, mxn: 1800 };
  classify([out, pay], [us, card], rules);
  assert.equal(out.kind, 'expense');
});

test('explained transactions: mortgage by amount, paybacks lower spending', () => {
  const make = (description: string, amount: number): Transaction => ({ date: '2026-12-01', description, amount, account: mx.name, currency: 'MXN', file: 'f', kind: 'expense', category: '', usd: 0, mxn: amount });
  const list = [make('PAGO A TERCEROS', -900), make('PAGO A TERCEROS', -50), make('PAGO RECIBIDO DE LUIS,PEREZ', 30)];
  classify(list, [mx], rules, undefined, [{ match: 'pago a terceros', amount: -900, kind: 'expense', category: 'Mortgage' }, { match: 'luis,perez', kind: 'expense', category: 'Paid back to me' }]);
  assert.deepEqual(list.map((t) => [t.kind, t.category]), [['expense', 'Mortgage'], ['expense', 'Sent to someone'], ['expense', 'Paid back to me']]);
});

test('a canceled subscription that charges again is flagged', () => {
  const charge = (date: string, description: string, amount: number, currency: Currency) => ({ account: 'a', file: 'f', kind: 'expense', category: 'x', usd: null, mxn: null, date, description, amount, currency }) as Transaction;
  const list = [charge('2026-12-07', 'ADOBE Systems', -380, 'MXN'), charge('2027-01-07', 'ADOBE Systems', -385, 'MXN'), charge('2027-01-08', 'AMAZON MX*RETAIL', -129, 'MXN'), charge('2027-01-09', 'AMAZON MX*RETAIL', -900, 'MXN'), charge('2027-01-10', 'ADOBE Systems', 385, 'MXN')];
  const again = flagCanceled(list, [{ name: 'Adobe', since: '2026-12-22', match: ['adobe'] }, { name: 'Amazon', since: '2026-12-22', match: ['amazon'], amount: 129, currency: 'MXN' }]);
  assert.deepEqual(again.map((a) => [a.name, a.charge.date]), [['Adobe', '2027-01-07'], ['Amazon', '2027-01-08']]);
  assert.match(list[1]!.review!, /canceled Adobe/);
});

test('Infonavit statement: loan details, not transactions', () => {
  const row = (text: string, amounts: [string, number][] = []): Line => ({ text: [text, ...amounts.map((a) => a[0])].join(' '), words: amounts.map(([t, right]) => ({ text: t, left: right - 30, right })) });
  const [s] = readKnownBank([
    row('HIPOTECARIO INFONAVIT'), row('Número de crédito 0100000042 Tipo de crédito TOTAL'), row('Monto de otorgamiento pesos $1,000.00'),
    row('Tasa de interés 9.50 %'), row('Saldo de capital $900.00'), row('Mensualidad sin relación laboral $80.00'),
    row('Saldo total del crédito $910.00 Fecha de corte estado de cuenta 1 de diciembre de 2026'),
    row('02/10/2026 PAGO REGULAR', [['150.00', 306], ['-5.00', 368], ['-45.00', 429], ['-100.00', 491], ['900.00', 553]]),
    row('31/10/2026 SEGURO/COMISION', [['-5.00', 306], ['5.00', 368], ['0.00', 429], ['0.00', 491], ['900.00', 553]]),
  ])!;
  assert.equal(s!.account.name, 'MX - Infonavit mortgage 0042');
  assert.equal(s!.parsed.rows.length, 0);
  assert.deepEqual(s!.parsed.loan!.payments, [{ date: '2026-10-02', amount: 150, fees: 5, interest: 45, principal: 100 }]);
  assert.deepEqual([s!.parsed.openingBalance, s!.parsed.closingBalance, s!.parsed.loan!.through], [900, 900, '2026-12-01']);
});

test('year and month folders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'all-in-')), settings = { baseCurrency: 'USD', countries: 'US', weekStartsOn: 'monday', fallbackRate: null, accounts: {} } as const;
  mkdirSync(join(dir, '2026/11 - November/US - Bank'), { recursive: true });
  assert.equal(monthFolder(dir, '2026-11'), '2026/11 - November');
  assert.equal(monthFolder(dir, '2027-01'), '2027/01 - January');
  assert.deepEqual(findAccounts(dir, settings).map((f) => f.dirs), [['2026/11 - November/US - Bank']]);
  writeFileSync(join(dir, '2027/01 - January/loose.csv'), '');
  assert.deepEqual(misplacedFiles(dir), ['2027/01 - January/loose.csv']);
});
