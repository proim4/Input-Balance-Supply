/**
 * Input Balance Supply calculation engine — a faithful port of the formulas in
 * Template_Supply_Wk (sheet "Supply", rows 9-81, 7 day blocks of 15 columns H..V).
 *
 * Every formula below quotes the Excel original it implements (Monday block letters).
 * Do NOT change a formula without business sign-off: results must stay identical to
 * the Excel Template (see calc.test.ts, which compares against the WK52 files).
 */
import {
  type CellInput,
  type CellResult,
  DAY_COUNT,
  type DemandRow,
  type EngineInput,
  type EngineResult,
  emptyCell,
  type TemplateProduct,
} from './types';
import { type RawCell, type XlValue, div, isXlError, min, mul, neg, sum, toNum, xlError } from './xl';

const isBlank = (v: RawCell) => v === null || v === undefined;

/** SUMIFS(BSM_020!col, BSM_020!F:F, D, BSM_020!A:A, date): text match is case-insensitive like Excel. */
function buildDemandIndex(demand: DemandRow[]) {
  const fc = new Map<string, number>();
  const ob = new Map<string, number>();
  for (const d of demand) {
    const k = `${d.product.toLowerCase()}\u0000${d.date}`;
    // SUMIFS ignores text / blank cells in the sum range
    if (typeof d.fcDomestic === 'number') fc.set(k, (fc.get(k) ?? 0) + d.fcDomestic);
    if (typeof d.orderBaseline === 'number') ob.set(k, (ob.get(k) ?? 0) + d.orderBaseline);
  }
  return {
    fc: (product: string, date: string) => fc.get(`${product.toLowerCase()}\u0000${date}`) ?? 0,
    ob: (product: string, date: string) => ob.get(`${product.toLowerCase()}\u0000${date}`) ?? 0,
  };
}

/** Groups in template order: head row followed by its child rows. */
export function groupProducts(products: TemplateProduct[]): TemplateProduct[][] {
  const groups: TemplateProduct[][] = [];
  for (const p of products) {
    if (p.isHead || groups.length === 0) groups.push([p]);
    else groups[groups.length - 1].push(p);
  }
  return groups;
}

export function calculate(input: EngineInput): EngineResult {
  const { products, dates, days, rules, params } = input;
  const demand = buildDemandIndex(input.demand);
  const groups = groupProducts(products);
  const cellOf = (code: string, d: number): CellInput => input.cells[code]?.[d] ?? emptyCell();

  const cells: Record<string, CellResult[]> = {};
  for (const p of products) cells[p.code] = [];

  for (let d = 0; d < DAY_COUNT; d++) {
    const date = dates[d];
    const carcass = toNum(days[d]?.carcassWeight);
    const pigs = toNum(days[d]?.pigsUsed);

    // M / N: FC and Order Baseline from BSM020 (SUMIFS on product + production date)
    const fcOf: Record<string, XlValue> = {};
    const obOf: Record<string, XlValue> = {};
    for (const p of products) {
      fcOf[p.code] = demand.fc(p.code, date);
      obOf[p.code] = demand.ob(p.code, date);
    }

    // S (หลังแปรสภาพ): e.g. S28 = R9+R11+R44+R61 ; S38 = R39*0.6
    const after: Record<string, XlValue> = {};
    for (const r of rules) {
      const term = mul(toNum(cellOf(r.source, d).transform), r.factor === 1 ? 1 : r.factor);
      after[r.target] = after[r.target] === undefined ? term : sum(after[r.target], term);
    }

    const supplyOf: Record<string, XlValue | null> = {};
    const allocOf: Record<string, XlValue | null> = {};
    const defaultOf: Record<string, XlValue> = {};

    for (const g of groups) {
      const head = g[0];
      // H9 = $E$9 * J4 * J2 * $G$9   (yield × pigs used × carcass weight × %yield ตัดแต่ง)
      const e = input.yieldFg[head.code];
      const H = mul(e === null || e === undefined ? 0 : e, pigs, carcass, toNum(input.trimYield[head.code]));
      supplyOf[head.code] = H;
      allocOf[head.code] = null;

      // children: I10 = IF(M10=0, 0, MIN(M10, H9*M10/SUM(M9:M12)))  (SUM covers the whole group)
      //           J10 = IF(ISBLANK(K10), I10, K10)
      const groupFc = sum(...g.map((p) => fcOf[p.code]));
      // H9 - J10 - J11 ... evaluated left to right like Excel (keeps floating point identical)
      let headRemainder: XlValue = H;
      for (const child of g.slice(1)) {
        const m = fcOf[child.code];
        let I: XlValue;
        if (isXlError(m)) I = m;
        else if (m === 0) I = 0;
        else I = min(m, div(mul(H, m), groupFc));
        allocOf[child.code] = I;
        supplyOf[child.code] = null;
        const k = cellOf(child.code, d).changeAmount;
        const J = isBlank(k) ? I : toNum(k);
        defaultOf[child.code] = J;
        headRemainder = sum(headRemainder, neg(J));
      }

      // head: J9 = IF(ISBLANK(K9), H9 - J10 - J11 ..., K9) ; single rows: J = IF(ISBLANK(K), H, K)
      const k = cellOf(head.code, d).changeAmount;
      defaultOf[head.code] = isBlank(k) ? headRemainder : toNum(k);
    }

    for (const p of products) {
      const c = cellOf(p.code, d);
      const J = defaultOf[p.code];
      const M = fcOf[p.code];
      const L = toNum(c.supplyAdd);
      const O = toNum(c.demandAdd);
      const R = toNum(c.transform);
      const T = toNum(c.buffer);
      const S = after[p.code] ?? 0;
      cells[p.code][d] = {
        supply: supplyOf[p.code],
        alloc: allocOf[p.code],
        supplyDefault: J,
        fc: M,
        orderBaseline: obOf[p.code],
        // Q9 = J9-M9+L9-O9-R9-T9+S9
        supplyMinusFc: sum(J, neg(M), L, neg(O), neg(R), neg(T), S),
        afterTransform: after[p.code] ?? null,
        // V9 = J9-R9+S9+L9-T9-O9
        finalSupply: sum(J, neg(R), S, L, neg(T), neg(O)),
      };
    }
  }

  // J3 = (M9-L9+0.65*(M28-H28))/$E$9/J2   — ปริมาณหมูแนะนำ
  const anchor = params.recommendAnchorProduct;
  const grind = params.recommendGrindProduct;
  const dayResults = Array.from({ length: DAY_COUNT }, (_, d) => {
    const a = cells[anchor]?.[d];
    const g = cells[grind]?.[d];
    if (!a || !g) return { recommendedPigs: xlError('#N/A') as XlValue };
    const e = input.yieldFg[anchor];
    const value = div(
      div(
        sum(a.fc, neg(toNum(cellOf(anchor, d).supplyAdd)), mul(params.recommendGrindFactor, sum(g.fc, neg(g.supply ?? 0)))),
        e === null || e === undefined ? 0 : e,
      ),
      toNum(days[d]?.carcassWeight),
    );
    return { recommendedPigs: value };
  });

  return { cells, days: dayResults };
}

/**
 * %Yield FG (column E):
 *   =INDEX(Master_Warehouse_Yield!D:D, MATCH(CONCAT(<WarehouseForPlan1 of nickname E2>, C9), Master_Warehouse_Yield!E:E, 0)) / 100
 * A per-factory override (the factory typed a constant into E) replaces the lookup.
 * Not found -> #N/A, exactly like the Template.
 */
export function lookupYield(
  warehouseName: string,
  plan10: string,
  yields: Map<string, number | null>,
  override?: number | null,
): XlValue {
  if (override !== null && override !== undefined) return override;
  const key = `${warehouseName}${plan10}`;
  if (!yields.has(key)) return xlError('#N/A');
  const v = yields.get(key);
  return div(v ?? 0, 100);
}
