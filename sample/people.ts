// Three made-up people, with statements from banks that do not exist. The amounts are invented. The dates follow the day they are made.
import { addDays, monthsLater } from '../src/text.ts';
import type { Answer } from '../src/place.ts';
import { pdf, type Row } from './pdf.ts';

type Move = { date: string; what: string; amount: number };
/** `answer` is what the person says when the app asks whose file it is. */
export type SampleFile = { name: string; data: Buffer; answer: Answer };
export type Person = { name: string; owner: string; countries: 'US' | 'MX' | 'both'; main: 'USD' | 'MXN'; files: SampleFile[] };

const cents = (x: number): number => Math.round(x * 100) / 100;
/** The same "random" numbers every time. */
function dice(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
const us = (d: string): string => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`;
const mx = (d: string): string => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const money = (x: number): string => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The last three periods that closed on a day of the month, oldest first. */
function periods(today: string, day: number): { from: string; to: string }[] {
  let to = `${today.slice(0, 8)}${String(day).padStart(2, '0')}`;
  if (addDays(to, 2) > today) to = monthsLater(to, -1);
  return [2, 1, 0].map((n) => ({ from: addDays(monthsLater(to, -n - 1), 1), to: monthsLater(to, -n) }));
}
const each = (p: { from: string; to: string }): string[] => { const out: string[] = []; for (let d = p.from; d <= p.to; d = addDays(d, 1)) out.push(d); return out; };
const weekday = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();
const lastOfMonth = (d: string): boolean => addDays(d, 1).endsWith('-01');

/** Purchases on some days, from a list of [shop, least, most, how likely on a day]. */
function shop(days: string[], shops: [string, number, number, number][], roll: () => number): Move[] {
  return days.flatMap((date) => shops.flatMap(([what, low, high, often]) => (roll() < often ? [{ date, what, amount: -cents(low + roll() * (high - low)) }] : [])));
}

const statementName = (bank: string, to: string, ext: string): string => `${bank} ${to.slice(0, 7)}.${ext}`;

function ofx(moves: Move[], p: { from: string; to: string }, last4: string, closing: number): Buffer {
  const day = (d: string) => d.replaceAll('-', '');
  return Buffer.from(`OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Example Bank</FI></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n<BANKACCTFROM><BANKID>000000000<ACCTID>00000${last4}\n<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><DTSTART>${day(p.from)}\n<DTEND>${day(p.to)}\n${moves.map((m, i) => `<STMTTRN><TRNTYPE>${m.amount < 0 ? 'DEBIT' : 'CREDIT'}\n<DTPOSTED>${day(m.date)}\n<TRNAMT>${m.amount.toFixed(2)}\n<FITID>${day(m.date)}${i}\n<NAME>${m.what}\n</STMTTRN>`).join('\n')}</BANKTRANLIST><LEDGERBAL><BALAMT>${closing.toFixed(2)}\n<DTASOF>${day(p.to)}\n</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n`);
}
const csvUs = (moves: Move[]): Buffer => Buffer.from(`Date,Description,Amount\n${moves.map((m) => `${us(m.date)},"${m.what}",${m.amount.toFixed(2)}`).join('\n')}\n`);
const csvMx = (moves: Move[], opening: number): Buffer => { let saldo = opening; return Buffer.from(`Fecha,Concepto,Cargos,Abonos,Saldo\n${moves.map((m) => { saldo = cents(saldo + m.amount); return `${mx(m.date)},"${m.what}",${m.amount < 0 ? (-m.amount).toFixed(2) : ''},${m.amount > 0 ? m.amount.toFixed(2) : ''},${saldo.toFixed(2)}`; }).join('\n')}\n`); };

type CardFile = { moves: Move[]; p: { from: string; to: string }; opening: number; closing: number; minimum: number; due: string; rate: number; last4: string };
function cardUs({ moves, p, opening, closing, minimum, due, rate, last4 }: CardFile, bank: string): Buffer {
  const rows: Row[] = [[[50, `${bank} credit card statement`], [360, 'MADE UP, NOT A REAL STATEMENT']], [[50, `Account ending in ${last4}`]], [[50, `Statement period ${us(p.from)} - ${us(p.to)}`]], [[50, 'Previous balance'], [300, `$${money(opening)}`]], [[50, 'New balance'], [300, `$${money(closing)}`]], [[50, 'Minimum payment due'], [300, `$${money(minimum)}`]], [[50, 'Payment due date'], [300, us(due)]], [[50, 'Credit limit'], [300, '$9,000.00']], [], [[50, 'Date'], [120, 'Description'], [470, 'Amount']]];
  for (const m of moves) rows.push([[50, us(m.date)], [120, m.what], [470, m.amount < 0 ? `$${money(-m.amount)}` : `-$${money(m.amount)}`]]);
  rows.push([], [[50, 'Interest charge calculation']], [[50, 'Purchases annual percentage rate'], [300, `${rate.toFixed(2)}%`]]);
  return pdf(rows);
}
function cardMx({ moves, p, opening, closing, minimum, due, rate, last4 }: CardFile, bank: string): Buffer {
  const rows: Row[] = [[[50, `${bank} estado de cuenta tarjeta de credito`], [360, 'INVENTADO, NO ES REAL']], [[50, `Tarjeta terminada en ${last4}`]], [[50, `Periodo del ${mx(p.from)} al ${mx(p.to)}`]], [[50, 'Saldo anterior'], [300, `$${money(opening)}`]], [[50, 'Saldo al corte'], [300, `$${money(closing)}`]], [[50, 'Pago minimo'], [300, `$${money(minimum)}`]], [[50, 'Fecha limite de pago'], [300, mx(due)]], [[50, 'Limite de credito'], [300, '$60,000.00']], [], [[50, 'Fecha'], [120, 'Concepto'], [400, 'Cargos'], [500, 'Abonos']]];
  for (const m of moves) rows.push([[50, mx(m.date)], [120, m.what], m.amount < 0 ? [400, money(-m.amount)] : [500, money(m.amount)]]);
  rows.push([], [[50, 'Tasa de interes anual ordinaria'], [300, `${rate.toFixed(2)}%`]]);
  return pdf(rows);
}

const order = (moves: Move[]): Move[] => moves.toSorted((a, b) => a.date.localeCompare(b.date));
const sum = (moves: Move[]): number => cents(moves.reduce((n, m) => n + m.amount, 0));

/** The statements of one card. `pays` says what part of the last balance is paid each month. */
function card(list: { from: string; to: string }[], buy: (days: string[]) => Move[], o: { opening: number; pays: (balance: number) => number; rate: number; interest: boolean; words: { paid: string; interest: string } }) {
  let opening = o.opening;
  return list.map((p) => {
    const paid = cents(o.pays(opening)), interest = o.interest ? cents(((opening - paid) * o.rate) / 1200) : 0;
    const moves = order([...buy(each(p)), { date: addDays(p.from, 14), what: o.words.paid, amount: paid }, ...(interest ? [{ date: p.to, what: o.words.interest, amount: -interest }] : [])]);
    const closing = cents(opening - sum(moves)), file = { moves, p, opening, closing, minimum: Math.max(25, cents(closing * 0.03)), due: addDays(p.to, 25), rate: o.rate, last4: '', paid, paidOn: addDays(p.from, 14) };
    opening = closing;
    return file;
  });
}

const SHOPS_US: [string, number, number, number][] = [['GREEN CART GROCERY MARKET', 38, 105, 0.22], ['CORNER COFFEE HOUSE', 4, 9, 0.3], ['PASTA PLACE RESTAURANT', 18, 55, 0.13], ['ROADSIDE GAS STATION', 32, 52, 0.13], ['EVERYTHING STORE ONLINE', 12, 80, 0.12], ['NEIGHBORHOOD PHARMACY', 8, 30, 0.05]];
const SHOPS_MX: [string, number, number, number][] = [['SUPERMERCADO EL EJEMPLO', 350, 1250, 0.2], ['TAQUERIA LA MUESTRA', 90, 320, 0.22], ['GASOLINERA MODELO', 400, 800, 0.12], ['FARMACIA PRUEBA', 80, 400, 0.06], ['TIENDA DEPARTAMENTAL FICTICIA', 250, 1400, 0.06]];
const onDay = (days: string[], day: number, what: string, amount: number): Move[] => days.filter((d) => Number(d.slice(8)) === day).map((date) => ({ date, what, amount }));

export function people(today: string): Record<'us' | 'mx' | 'both', Person> {
  const checking = (last4: string): Answer => ({ bank: 'Example Bank', type: 'checking', country: 'US', currency: 'USD', last4 });
  const sampleCard = (bank: string, last4: string): Answer => ({ bank, type: 'credit', country: 'US', currency: 'USD', last4 });
  const banco = (last4: string): Answer => ({ bank: 'Banco Ejemplo', type: 'checking', country: 'MX', currency: 'MXN', last4 });
  const payFriday = addDays(today, 5 - weekday(today) - 7), everyOther = (d: string) => Math.abs(Math.round((Date.parse(d) - Date.parse(payFriday)) / 864e5)) % 14 === 0;

  // ---------- someone in the United States, with a card that is not paid in full
  const us1 = (() => {
    const roll = dice(11), list = periods(today, 20), words = { paid: 'PAYMENT THANK YOU', interest: 'INTEREST CHARGE ON PURCHASES' };
    const blue = card(list, (days) => shop(days, SHOPS_US.slice(0, 4), roll), { opening: 2650, pays: () => 420, rate: 24.99, interest: true, words });
    const green = card(list, (days) => [...shop(days, SHOPS_US.slice(4), roll), ...onDay(days, 7, 'NETFLIX.COM', -15.49), ...onDay(days, 12, 'SPOTIFY USA', -11.99)], { opening: 210, pays: (b) => b, rate: 21.5, interest: false, words });
    const bank = list.map((p, i) => { const days = each(p); return order([...days.filter(everyOther).map((date) => ({ date, what: 'SAMPLE COMPANY PAYROLL DIRECT DEP', amount: 2140 })), ...onDay(days, 1, 'MAPLE STREET APARTMENTS RENT', -1450), ...onDay(days, 9, 'CITY ELECTRIC POWER COMPANY', -cents(70 + roll() * 6)), ...onDay(days, 16, 'HOME INTERNET BILL', -60), ...onDay(days, 22, 'SAFE ROAD AUTO INSURANCE', -118), ...onDay(days, 5, 'FRIENDLY AUTO LOAN PAYMENT', -315), { date: blue[i]!.paidOn, what: 'SAMPLE CARD ONLINE PAYMENT', amount: -blue[i]!.paid }, { date: green[i]!.paidOn, what: 'GREEN CARD ONLINE PAYMENT', amount: -green[i]!.paid }]); });
    return [...bank.map((m, i) => ({ name: statementName('Example Bank checking 1111', list[i]!.to, 'csv'), data: csvUs(m), answer: checking('1111') })), ...blue.map((f, i) => ({ name: statementName('Sample Card', list[i]!.to, 'pdf'), data: cardUs({ ...f, last4: '2222' }, 'Sample Card'), answer: sampleCard('Sample Card', '2222') })), ...green.map((f, i) => ({ name: statementName('Green Card', list[i]!.to, 'pdf'), data: cardUs({ ...f, last4: '4444' }, 'Green Example'), answer: sampleCard('Green Example', '4444') }))];
  })();

  // ---------- someone in Mexico, paid on the 15th and the last day
  const mx1 = (() => {
    const roll = dice(7), list = periods(today, 18);
    const cards = card(list, (days) => [...shop(days, SHOPS_MX.slice(0, 2), roll), ...onDay(days, 11, 'NETFLIX MX', -219)], { opening: 14800, pays: () => 5200, rate: 58.4, interest: true, words: { paid: 'SU PAGO GRACIAS', interest: 'INTERESES ORDINARIOS' } });
    let opening = 9200;
    return [...list.map((p, i) => { const days = each(p), m = order([...days.filter((d) => d.endsWith('-15') || lastOfMonth(d)).map((date) => ({ date, what: 'NOMINA EMPRESA DE MUESTRA', amount: 14500 })), ...onDay(days, 3, 'RENTA DEPARTAMENTO MUESTRA', -8500), ...onDay(days, 8, 'CFE RECIBO DE LUZ', -cents(520 + roll() * 40)), ...onDay(days, 14, 'INTERNET TELMEX', -499), ...shop(days, SHOPS_MX.slice(2), roll), { date: cards[i]!.paidOn, what: 'PAGO TARJETA DE CREDITO', amount: -cards[i]!.paid }]), data = csvMx(m, opening); opening = cents(opening + sum(m)); return { name: statementName('Banco Ejemplo 5555', p.to, 'csv'), data, answer: banco('5555') }; }), ...cards.map((f, i) => ({ name: statementName('Tarjeta Ejemplo', list[i]!.to, 'pdf'), data: cardMx({ ...f, last4: '6666' }, 'Tarjeta Ejemplo'), answer: { bank: 'Tarjeta Ejemplo', type: 'credit' as const, country: 'MX' as const, currency: 'MXN' as const, last4: '6666' } }))];
  })();

  // ---------- someone paid in dollars who also has a home in Mexico
  const both1 = (() => {
    const roll = dice(23), list = periods(today, 20), rate = 18, words = { paid: 'PAYMENT THANK YOU', interest: 'INTEREST CHARGE ON PURCHASES' };
    const cards = card(list, (days) => [...shop(days, SHOPS_US, roll), ...onDay(days, 7, 'NETFLIX.COM', -15.49)], { opening: 3900, pays: () => 1100, rate: 23.74, interest: true, words });
    let us2 = 3100, mx2 = 6000;
    return list.flatMap((p, i) => {
      const days = each(p), sends = days.filter((d) => d.endsWith('-02'));
      const dollars = order([...days.filter(everyOther).map((date) => ({ date, what: 'SAMPLE COMPANY PAYROLL DIRECT DEP', amount: 2380 })), ...onDay(days, 1, 'MAPLE STREET APARTMENTS RENT', -1300), ...onDay(days, 10, 'SAMPLE MOBILE PHONE BILL UTILITY', -55), ...sends.map((date) => ({ date, what: 'REMITLY TRANSFER', amount: -900 })), { date: cards[i]!.paidOn, what: 'SAMPLE CARD ONLINE PAYMENT', amount: -cards[i]!.paid }]);
      const pesos = order([...sends.map((d) => ({ date: addDays(d, 1), what: 'SPEI RECIBIDO REMITLY', amount: 900 * rate * 0.985 })), ...onDay(days, 5, 'PAGO CREDITO HIPOTECARIO', -9800), ...onDay(days, 12, 'CFE RECIBO DE LUZ', -cents(640 + roll() * 30)), ...shop(days, SHOPS_MX.slice(0, 2).map(([w, a, b, o]) => [w, a, b, o / 2] as [string, number, number, number]), roll)]);
      us2 = cents(us2 + sum(dollars)); const saldo = mx2; mx2 = cents(mx2 + sum(pesos));
      return [{ name: statementName('Example Bank', p.to, 'ofx'), data: ofx(dollars, p, '7777', us2), answer: checking('7777') }, { name: statementName('Sample Card', p.to, 'pdf'), data: cardUs({ ...cards[i]!, last4: '8888' }, 'Sample Card'), answer: sampleCard('Sample Card', '8888') }, { name: statementName('Banco Ejemplo 9999', p.to, 'csv'), data: csvMx(pesos, saldo), answer: banco('9999') }];
    });
  })();

  return {
    us: { name: 'Robin', owner: 'Robin Example', countries: 'US', main: 'USD', files: us1 },
    mx: { name: 'Luz', owner: 'Luz Muestra Ficticia', countries: 'MX', main: 'MXN', files: mx1 },
    both: { name: 'Sam', owner: 'Sam Sample', countries: 'both', main: 'USD', files: both1 },
  };
}
