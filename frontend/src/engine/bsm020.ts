/**
 * BSM020 (SMART SALES "BSM020 Input Balance Supply") file layout and the three columns
 * the Template writes back before upload:
 *
 *   O SUPPLY_FOR_DOMESTIC = Final Supply (V)   of the product on that PRODUCTION_DATE
 *   Q TRANSFORM           = เก็บแปรสภาพ (R)
 *   R BUFFER              = Buffer (T)
 *
 * Excel: BSM_020!O2 = IFERROR(INDEX('กรอก Supply'!$C$4:$J$76, MATCH($F2,'กรอก Supply'!$C$4:$C$76,0),
 *                          MATCH($A2,'กรอก Supply'!$C$2:$J$2,0)),0)
 *        'กรอก Supply'!D4 = SUMIFS(Supply!$V$9:$V$81, Supply!$D$9:$D$81, C4)   (and R / T for Q / R)
 *
 * The Q/R formulas follow the corrected WK52 version (คลองหลวง / นายายอาม files: match on column C,
 * dates K2:Q2 / R2:X2). The older version (ลาดหลุมแก้ว / แปดริ้ว) matched on column B and always
 * returned 0 — documented in docs/01-analysis.md, open question Q2.
 */
import type { EngineResult, TemplateProduct } from './types';
import { isXlError, type RawCell, toNum } from './xl';
import type { CellInput } from './types';

export const BSM020_COLUMNS = [
  'PRODUCTION_DATE (yyyy/MM/dd)',
  'PLANT_CODE',
  'PRODUCT_FOR_PLAN1',
  'PRODUCT_GROUP_ID',
  'PRODUCT_FOR_PLAN19',
  'PRODUCT_FOR_PLAN19Custom',
  'DEMAND_FPP',
  'DEMAND_EXPORT',
  'DEMAND_IN_GROUP',
  'DEMAND_KFC',
  'SUPPLY_FOR_EXPORT',
  'FC_DOMESTIC',
  'SKU_SP_ADJ_DEMAND',
  'SKU_SP_ADJ_SUPPLY',
  'SUPPLY_FOR_DOMESTIC',
  'ORDER_BASELINE',
  'TRANSFORM',
  'BUFFER',
  'MIN_REQ',
  'SUPPLY_ADD',
  'TOTAL_SUPPLY',
] as const;

export const BSM020_FIELDS = [
  'production_date',
  'plant_code',
  'product_for_plan1',
  'product_group_id',
  'product_for_plan19',
  'product_custom',
  'demand_fpp',
  'demand_export',
  'demand_in_group',
  'demand_kfc',
  'supply_for_export',
  'fc_domestic',
  'sku_sp_adj_demand',
  'sku_sp_adj_supply',
  'supply_for_domestic',
  'order_baseline',
  'transform',
  'buffer',
  'min_req',
  'supply_add',
  'total_supply',
] as const;
export type Bsm020Field = (typeof BSM020_FIELDS)[number];
export type Bsm020Row = Record<Bsm020Field, RawCell>;

/** Columns the Template overwrites (yellow header cells in BSM_020). */
export const BSM020_COMPUTED: Bsm020Field[] = ['supply_for_domestic', 'transform', 'buffer'];

export interface Bsm020Computed {
  supplyForDomestic: number;
  transform: number;
  buffer: number;
}

/**
 * Compute O/Q/R for each BSM020 line. A product not on the Supply sheet, or a date outside the
 * week, gives 0 (IFERROR(...,0)); an Excel error inside the Supply sheet also becomes 0 there.
 */
export function computeBsm020(
  rows: { date: string; product: string }[],
  products: TemplateProduct[],
  dates: string[],
  result: EngineResult,
  cells: Record<string, CellInput[]>,
): Bsm020Computed[] {
  const byKey = new Map<string, TemplateProduct>();
  // MATCH returns the first match; SUMIFS over the Supply sheet sums every row with the key.
  for (const p of products) if (!byKey.has(p.code.toLowerCase())) byKey.set(p.code.toLowerCase(), p);
  const sumOver = (key: string, _d: number, pick: (code: string) => number) =>
    products.filter((p) => p.code.toLowerCase() === key).reduce((s, p) => s + pick(p.code), 0);

  return rows.map((r) => {
    const key = r.product?.toLowerCase() ?? '';
    const d = dates.indexOf(r.date);
    if (!byKey.has(key) || d < 0) return { supplyForDomestic: 0, transform: 0, buffer: 0 };
    let anyError = false;
    const v = sumOver(key, d, (code) => {
      const x = result.cells[code]?.[d]?.finalSupply;
      if (x === undefined || isXlError(x)) {
        anyError = true;
        return 0;
      }
      return x;
    });
    const num = (raw: RawCell) => {
      const x = toNum(raw);
      if (isXlError(x)) {
        anyError = true;
        return 0;
      }
      return x;
    };
    const t = sumOver(key, d, (code) => num(cells[code]?.[d]?.transform));
    const b = sumOver(key, d, (code) => num(cells[code]?.[d]?.buffer));
    // SUMIFS propagates an error from the summed range -> IFERROR(...) gives 0 for that line
    if (anyError) return { supplyForDomestic: 0, transform: 0, buffer: 0 };
    return { supplyForDomestic: v, transform: t, buffer: b };
  });
}

/** BSM020 dates arrive as "2026/12/21" text or Excel dates; normalise to ISO yyyy-mm-dd. */
export function normaliseBsmDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof v === 'number') {
    // Excel serial date (1900 system)
    const ms = Math.round((v - 25569) * 86400 * 1000);
    const dt = new Date(ms);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); // dd/mm/yyyy (SMART SALES UI format)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
