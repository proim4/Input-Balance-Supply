/**
 * Minimal Excel value semantics used by the Supply calculation engine.
 *
 * Excel propagates errors (#N/A from a failed lookup, #DIV/0!, #VALUE! from text in
 * arithmetic) through every dependent formula. To give results identical to the
 * Template, the engine does the same instead of silently turning them into 0.
 */
export type XlErrorCode = '#N/A' | '#DIV/0!' | '#VALUE!';
export interface XlError {
  readonly error: XlErrorCode;
}
export type XlValue = number | XlError;

const errors: Record<XlErrorCode, XlError> = {
  '#N/A': Object.freeze({ error: '#N/A' }),
  '#DIV/0!': Object.freeze({ error: '#DIV/0!' }),
  '#VALUE!': Object.freeze({ error: '#VALUE!' }),
};

export const xlError = (code: XlErrorCode): XlError => errors[code];
export const isXlError = (v: unknown): v is XlError =>
  typeof v === 'object' && v !== null && 'error' in v;

/** A raw cell as stored: blank (null), a number, or text. Blank counts as 0 in arithmetic, like Excel. */
export type RawCell = number | string | null | undefined;

export function toNum(v: RawCell | XlValue): XlValue {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (isXlError(v)) return v;
  // Text in arithmetic: Excel coerces numeric text ("12") but errors on other text.
  const t = v.trim();
  if (t === '') return xlError('#VALUE!');
  const n = Number(t);
  return Number.isFinite(n) ? n : xlError('#VALUE!');
}

function firstError(vals: XlValue[]): XlError | null {
  for (const v of vals) if (isXlError(v)) return v;
  return null;
}

/** a + b - c ... with signs: terms are [sign, value]. */
export function sum(...vals: XlValue[]): XlValue {
  const e = firstError(vals);
  if (e) return e;
  let s = 0;
  for (const v of vals) s += v as number;
  return s;
}

export function mul(...vals: XlValue[]): XlValue {
  const e = firstError(vals);
  if (e) return e;
  let p = 1;
  for (const v of vals) p *= v as number;
  return p;
}

export function div(a: XlValue, b: XlValue): XlValue {
  const e = firstError([a, b]);
  if (e) return e;
  if (b === 0) return xlError('#DIV/0!');
  return (a as number) / (b as number);
}

export function neg(a: XlValue): XlValue {
  return isXlError(a) ? a : -a;
}

export function min(...vals: XlValue[]): XlValue {
  const e = firstError(vals);
  if (e) return e;
  return Math.min(...(vals as number[]));
}

/** Format for display the way the Template's "#,##0" cells look (errors shown as their code). */
export function formatXl(v: XlValue | null | undefined, decimals = 0): string {
  if (v === null || v === undefined) return '';
  if (isXlError(v)) return v.error;
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}
