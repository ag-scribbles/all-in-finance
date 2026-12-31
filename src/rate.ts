// Finds the yearly interest of a card in the text of its statement.
import { normalize } from './text.ts';

const PERCENT = /(\d{1,3}[.,]\d{1,3}) ?%/g;
/** Words that come with other percentages: rewards, fees, late interest, the cost with everything in it, and what other balances pay. */
const OTHER = /cash ?back|reward|\bpts\b|points|puntos|penalty|moratori|foreign|\bfee\b|comision|\biva 16|impuesto|importe|anualizada|promedio|cash advance|balance transfer|disposicion|preferencial/;

/** `lines` are the rows of the statement from top to bottom. The number can be beside its label, or up to three rows under it. */
export function yearlyRate(lines: string[]): number | undefined {
  const rows = lines.map((l) => normalize(l)), good = (text: string, last = false) => { const all = [...text.matchAll(PERCENT)].map((m) => Number(m[1]!.replace(',', '.'))).filter((x) => x >= 3 && x <= 200); return last ? all.at(-1) : all[0]; };
  const mexican = rows.map((r) => /(\d{1,3}\.\d{1,2}) ?% ?sin i?va (\d{1,3}\.\d{1,2})\b/.exec(r)?.[2]).find(Boolean);
  if (mexican) return Number(mexican); // "CAT 90.1% Sin IVA 60.25%": the second one is the interest.
  for (const label of [/^purchases? /, /tasa de interes (ordinaria )?anual|tasa anual|interes anual|purchase (rate|apr)|apr for purchases|annual percentage rate.*purchase/, /annual percentage rate|\bapr\b|\btasa\b/]) {
    for (let i = 0; i < rows.length; i++) {
      if (!label.test(rows[i]!) || OTHER.test(rows[i]!)) continue;
      const own = good(rows[i]!);
      if (own !== undefined) return own;
      if (label.source.startsWith('^')) continue;
      for (const next of rows.slice(i + 1, i + 4)) { if (OTHER.test(next)) continue; const x = good(next); if (x !== undefined) return x; }
    }
  }
  return undefined;
}
