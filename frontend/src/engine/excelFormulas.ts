/**
 * Excel formula text of every calculated Supply-sheet cell, with real addresses — used for the
 * web formula bar and written verbatim into exported workbooks (so the export recalculates in Excel
 * exactly like the Template).
 */
import { groupProducts } from './calc';
import type { CalcParams, TemplateProduct, TransformRule } from './types';

export const FIRST_ROW = 9;
export const DAY0_COL = 8; // H
export const DAY_WIDTH = 15;
export const DAY_FIELDS = [
  'supply',
  'alloc',
  'supplyDefault',
  'changeAmount',
  'supplyAdd',
  'fc',
  'orderBaseline',
  'demandAdd',
  'remarkDemand',
  'supplyMinusFc',
  'transform',
  'afterTransform',
  'buffer',
  'remark',
  'finalSupply',
] as const;
export type DayField = (typeof DAY_FIELDS)[number];

export const DAY_FIELD_TITLES: Record<DayField, string> = {
  supply: 'Supply',
  alloc: 'ทดเลข',
  supplyDefault: 'Supply Default',
  changeAmount: 'Change Amount',
  supplyAdd: 'Supply Add',
  fc: 'FC',
  orderBaseline: 'Order Baseline',
  demandAdd: 'Demand Add',
  remarkDemand: 'หมายเหตุ',
  supplyMinusFc: 'Supply-FC',
  transform: 'เก็บแปรสภาพ',
  afterTransform: 'หลังแปรสภาพ',
  buffer: 'Buffer',
  remark: 'หมายเหตุ',
  finalSupply: 'Final Supply',
};

export function colLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
export const dayCol = (d: number, f: DayField) => colLetter(DAY0_COL + DAY_WIDTH * d + DAY_FIELDS.indexOf(f));

export interface SheetLayout {
  rowOf: Map<string, number>;
  groups: TemplateProduct[][];
  groupOf: Map<string, TemplateProduct[]>;
  lastRow: number;
}

export function sheetLayout(products: TemplateProduct[]): SheetLayout {
  const rowOf = new Map<string, number>();
  products.forEach((p, i) => rowOf.set(p.code, FIRST_ROW + i));
  const groups = groupProducts(products);
  const groupOf = new Map<string, TemplateProduct[]>();
  for (const g of groups) for (const p of g) groupOf.set(p.code, g);
  return { rowOf, groups, groupOf, lastRow: FIRST_ROW + products.length - 1 };
}

/** Formula for a day-block cell; null when the cell is an input / blank in the Template. */
export function dayFormula(
  layout: SheetLayout,
  rules: TransformRule[],
  p: TemplateProduct,
  d: number,
  f: DayField,
): string | null {
  const r = layout.rowOf.get(p.code)!;
  const c = (x: DayField) => dayCol(d, x);
  const g = layout.groupOf.get(p.code)!;
  const head = g[0];
  const hr = layout.rowOf.get(head.code)!;
  const lastR = layout.rowOf.get(g[g.length - 1].code)!;
  const dateCell = `Supply!$${dayCol(d, 'supply')}$5`;
  switch (f) {
    case 'supply':
      return p.isHead ? `$E$${r}*${c('supplyDefault')}4*${c('supplyDefault')}2*$G$${r}` : null;
    case 'alloc':
      return p.isHead
        ? null
        : `IF(${c('fc')}${r}=0,0,MIN(${c('fc')}${r},${c('supply')}${hr}*${c('fc')}${r}/SUM(${c('fc')}${hr}:${c('fc')}${lastR})))`;
    case 'supplyDefault': {
      if (!p.isHead) return `IF(ISBLANK(${c('changeAmount')}${r}),${c('alloc')}${r},${c('changeAmount')}${r})`;
      const kids = g.slice(1).map((k) => `-${c('supplyDefault')}${layout.rowOf.get(k.code)}`).join('');
      return `IF(ISBLANK(${c('changeAmount')}${r}),${c('supply')}${r}${kids},${c('changeAmount')}${r})`;
    }
    case 'fc':
      return `SUMIFS(BSM_020!$L:$L,BSM_020!$F:$F,Supply!$D${r},BSM_020!$A:$A,${dateCell})`;
    case 'orderBaseline':
      return `SUMIFS(BSM_020!$P:$P,BSM_020!$F:$F,Supply!$D${r},BSM_020!$A:$A,${dateCell})`;
    case 'supplyMinusFc':
      return `${c('supplyDefault')}${r}-${c('fc')}${r}+${c('supplyAdd')}${r}-${c('demandAdd')}${r}-${c('transform')}${r}-${c('buffer')}${r}+${c('afterTransform')}${r}`;
    case 'afterTransform': {
      const mine = rules.filter((x) => x.target === p.code);
      if (!mine.length) return null;
      return mine
        .map((x) => `${c('transform')}${layout.rowOf.get(x.source)}${x.factor === 1 ? '' : `*${x.factor}`}`)
        .join('+');
    }
    case 'finalSupply':
      return `${c('supplyDefault')}${r}-${c('transform')}${r}+${c('afterTransform')}${r}+${c('supplyAdd')}${r}-${c('buffer')}${r}-${c('demandAdd')}${r}`;
    default:
      return null;
  }
}

export const yieldFormula = (r: number) =>
  `INDEX(Master_Warehouse_Yield!$D:$D,MATCH(_xlfn.CONCAT(INDEX(Master_Nickname!$A:$A,MATCH($E$2,Master_Nickname!$B:$B,0)),C${r}),Master_Warehouse_Yield!$E:$E,0))/100`;
export const yieldAdjFormula = (r: number) => `$J$2*E${r}`;

export function recommendedFormula(layout: SheetLayout, params: CalcParams, d: number): string {
  const a = layout.rowOf.get(params.recommendAnchorProduct);
  const g = layout.rowOf.get(params.recommendGrindProduct);
  const c = (x: DayField) => dayCol(d, x);
  return `(${c('fc')}${a}-${c('supplyAdd')}${a}+${params.recommendGrindFactor}*(${c('fc')}${g}-${c('supply')}${g}))/$E$${a}/${c('supplyDefault')}2`;
}
