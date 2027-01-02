// Statements of loans and investments. Every name, number and amount is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { propose } from '../app/papers.ts';
import { readKnownBank } from '../src/banks.ts';
import type { Line } from '../src/parse-pdf.ts';
import { parseCsv } from '../src/parse-table.ts';
import { holdingsOfx, holdingsTable, readHoldings, readLoan, Unclear } from '../src/papers.ts';

/** A line of a PDF: text at its place, 5 points for each letter. */
const at = (...parts: [number, string][]): Line => ({ text: parts.map((p) => p[1]).join(' '), words: parts.flatMap(([x, t]) => { let left = x; return t.split(' ').map((w) => { const word = { text: w, left, right: left + w.length * 5 }; left += w.length * 5 + 3; return word; }); }) });
const rows = (...list: string[]): Line[] => list.map((t) => at([40, t]));

const toyota = [at([40, 'Toyota Financial Services'], [400, 'toyotafinancial.com']), at([40, 'Statement Date'], [200, 'Account Number'], [400, 'VIN']), at([40, '03/05/2027'], [200, '70 0000 1234'], [400, 'XX000000']),
  at([40, 'Summary of Charges']), at([40, 'Current Payment Due'], [400, '$410.25']), at([40, 'Payment Due Date'], [400, '03/25/2027']), at([40, 'Account Information']),
  at([40, 'Regular Payment Amount'], [200, 'Months Remaining'], [330, 'Maturity Date'], [450, 'Outstanding Balance']), at([40, '$410.25'], [200, '40'], [330, '07/25/2030'], [450, '$15,320.40'])];
test('papers: a car loan gives what is owed, also when amounts are under their labels', () => {
  const [s] = readKnownBank(toyota)!, loan = s!.parsed.loan!;
  assert.deepEqual([s!.account.name, loan.owed, loan.monthlyPayment, loan.through, loan.annualRate, s!.parsed.rows.length], ['US - Toyota Financial loan 1234', 15320.4, 410.25, '2027-03-05', undefined, 0]);
  assert.throws(() => readLoan(toyota.slice(0, 7)), Unclear); // A lease, or a layout without the balance.
  const home = readLoan(rows('Mortgage Statement', 'Statement Date: March 1, 2027', 'Loan number: 0000005678', 'Outstanding principal balance $201,000.10', 'Interest rate 6.125%', 'Regular monthly payment $1,500.00'))![0]!.parsed.loan!;
  assert.deepEqual([home.name, home.owed, home.annualRate, home.through], ['US - Loan mortgage 5678', 201000.1, 6.125, '2027-03-01']);
});
test('papers: a bank or card statement that talks about a loan is not one', () => {
  assert.equal(readKnownBank(rows('Example Bank checking', 'Beginning balance $10.00', '03/01/2027 TOYOTA FINANCIAL SERVICES PAYMENT 410.25', 'IRA fees: none')), null);
  assert.equal(readKnownBank(rows('Example card', 'Credit limit $5,000.00', 'New balance $90.00', 'Loan balance $90.00', 'as of 03/01/2027')), null);
});

const plan = rows('Retirement Savings Statement', 'EXAMPLE COMPANY 401(K) PLAN', 'Fidelity NetBenefits', 'Statement Period: 10/01/2026 to 12/31/2026', 'Ending Balance $3,720.00', 'Investment Shares on Shares on Price on Price on Market Value Market Value', '09/30/2026 12/31/2026 09/30/2026 12/31/2026 09/30/2026 12/31/2026',
  'EXAMPLE 500 INDEX 10.000 12.000 $190.00 $210.00 $1,900.00 $2,520.00', 'EXAMPLE STABLE VALUE 1,000.000 1,200.000 $1.00 $1.00 $1,000.00 $1,200.00', 'Total 2,900.00 3,720.00', '12/15/2026 Contribution EXAMPLE 500 INDEX 1.000 $205.00 $205.00');
test('papers: a retirement plan gives each fund at the end of the period', () => {
  const h = readKnownBank(plan)![0]!.parsed.holdings!;
  assert.deepEqual([h.name, h.retirement, h.total, h.through, h.checked, h.rest], ['US - Fidelity 401(k)', true, 3720, '2026-12-31', true, 0]);
  assert.deepEqual(h.funds.map((f) => [f.name, f.symbol, f.shares, f.price, f.amount]), [['EXAMPLE 500 INDEX', undefined, 12, 210, 2520], ['EXAMPLE STABLE VALUE', undefined, 1200, 1, 1200]]);
});
test('papers: two accounts in one file, names on two lines, and bonds that cannot be read', () => {
  const list = readHoldings(rows('INVESTMENT REPORT', 'January 1, 2027 - January 31, 2027', 'JANE DOE - INDIVIDUAL TOD', 'Account # X11-111111', 'Ending Account Value $6,100.00',
    'Description Quantity Price Per Unit Ending Market Value Total Cost Basis', 'EXAMPLE GOVERNMENT MONEY', 'MARKET (SPAXX) 100.000 $1.0000 $100.00 not applicable', 'M EXAMPLE FRUIT COMPANY 20.000 250.0000 5,000.00 4,000.00 1,000.00', 'COMMON STOCK (XMPL)', 'EXAMPLE CITY BOND 1,000.000 100.0000 1,000.00A 990.00',
    'JANE DOE - ROTH IRA', 'Account # 222-222222', 'Ending Account Value $900.00', 'EXAMPLE TOTAL MARKET ETF (VTI) 2.000 300.0000 600.00 500.00', 'Activity', '01/05 You Bought EXAMPLE TOTAL MARKET ETF (VTI) 1.000 290.0000 290.00'))!.map((s) => s.parsed.holdings!);
  assert.deepEqual(list.map((h) => [h.name, h.total, h.retirement, h.rest]), [['US - Brokerage 1111', 6100, false, 1000 - list[0]!.funds.filter((f) => f.amount === 1000).length * 1000], ['US - Roth IRA 2222', 900, true, 300]]);
  assert.deepEqual(list[0]!.funds.slice(0, 2).map((f) => [f.symbol, f.shares, f.amount]), [[undefined, 100, 100], ['XMPL', 20, 5000]]); assert.deepEqual(list[1]!.funds.map((f) => [f.symbol, f.amount]), [['VTI', 600]]);
});
const csv = 'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today\'s Gain/Loss Dollar\nZ00001234,ROTH IRA,SPAXX**,HELD IN MONEY MARKET,,,,$50.25,\nZ00001234,ROTH IRA,VTI,EXAMPLE TOTAL MARKET,2,$300.00,+$1.00,$600.00,+$2.00\nZ00005678,Individual,XMPL,EXAMPLE FRUIT,1.5,$200.00,-$1.00,$300.00,-$1.50\nZ00005678,Individual,Pending Activity,,,,,$-20.00,\n\n"Date downloaded Jan-15-2027 9:00 a.m ET"\n';
test('papers: a list of positions, and not a list of trades', () => {
  const list = holdingsTable(parseCsv(csv), 'positions.csv', '2027-02-01')!.map((s) => s.parsed.holdings!);
  assert.deepEqual(list.map((h) => [h.name, h.total, h.through, h.retirement]), [['US - Roth IRA 1234', 650.25, '2027-01-15', true], ['US - Brokerage 5678', 300, '2027-01-15', false]]);
  assert.deepEqual(list[0]!.funds.map((f) => f.symbol), [undefined, 'VTI']);
  assert.deepEqual(holdingsTable(parseCsv(csv.split('\n\n')[0]!), 'Portfolio_Positions_Jan-15-2027.csv', '2027-02-01')!.map((s) => [s.account.name, s.parsed.through])[0], ['US - Fidelity Roth IRA 1234', '2027-01-15']);
  assert.throws(() => holdingsTable(parseCsv('Run Date,Action,Symbol,Quantity,Price,Amount\n01/05/2027,BOUGHT,VTI,1,290,-290\n'), 'history.csv', '2027-02-01'), Unclear);
  assert.equal(holdingsTable(parseCsv('Date,Description,Amount\n01/05/2027,COFFEE,-4.50\n'), 'bank.csv', '2027-02-01'), null);
  const ofx = holdingsOfx('<OFX><FI><ORG>Example</FI><INVSTMTRS><DTASOF>20270115<ACCTID>00001234<INVPOSLIST><POSSTOCK><INVPOS><SECID><UNIQUEID>111</SECID><UNITS>2<UNITPRICE>300<MKTVAL>600</INVPOS></POSSTOCK></INVPOSLIST><AVAILCASH>10</INVSTMTRS><SECLIST><SECINFO><SECID><UNIQUEID>111</SECID><SECNAME>Example<TICKER>VTI</SECINFO></OFX>', '2027-02-01')![0]!.parsed.holdings!;
  assert.deepEqual([ofx.total, ofx.through, ofx.funds.length, ofx.funds[0]!.symbol], [610, '2027-01-15', 2, 'VTI']); assert.equal(holdingsOfx('<OFX><STMTRS>', '2027-02-01'), null);
});
test('papers: each one finds its place in the plan, and a price tells which fund it is', () => {
  const held = (symbol: string | null, funds: string[] = []) => ({ symbol, shares: null, funds: funds.map((f) => ({ name: f, symbol: f })) });
  const state = { debts: [{ name: 'Home abroad', kind: 'Loan', currency: 'MXN' }, { name: 'Pickup', kind: 'Loan', currency: 'USD' }, { name: 'Gold card', kind: 'Card', currency: 'USD' }], assets: [{ row: 7, name: '401(k)', currency: 'USD', retirement: true, investment: false, held: held(null, ['IDX']) }, { row: 8, name: 'My shares', currency: 'USD', retirement: false, investment: true, held: held('XMPL') }, { row: 9, name: 'House', currency: 'MXN', retirement: false, investment: false, held: null }] };
  const papers = [readKnownBank(toyota)!, readKnownBank(plan)!, holdingsTable(parseCsv(csv), 'x.csv', '2027-02-01')!].flat().map(({ parsed: p }) => (p.loan ? { loan: p.loan } : { holdings: p.holdings! }));
  const list = propose(papers, state, { IDX: { '2026-12-31': 210 } }, {});
  assert.deepEqual(list.map((x) => x.to), ['debt:Pickup', 'asset:401(k)', 'asset:401(k)', 'asset:My shares']);
  assert.deepEqual(list[1]!.holdings!.funds.map((f) => f.symbol), ['IDX', null]);
  assert.equal(propose(papers, state, {}, { [list[0]!.key]: 'debt:Gone', [list[3]!.key]: 'asset:House' })[3]!.to, 'asset:House');
  assert.equal(propose(papers, { ...state, debts: [] }, {}, {})[0]!.to, null);
});
