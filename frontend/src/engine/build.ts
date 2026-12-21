/** Turn database rows into an EngineInput (Template-faithful) for one factory-week. */
import type {
  CalcParameterRow,
  Factory,
  FactoryProductSetting,
  Product,
  TransformRuleRow,
  WarehouseYield,
  WeeklyInputCell,
  WeeklyInputDay,
} from '../types/db';
import { lookupYield } from './calc';
import type { CalcParams, CellInput, DayHeader, DemandRow, EngineInput, TemplateProduct } from './types';
import { DAY_COUNT, emptyCell } from './types';
import type { XlValue } from './xl';

export function templateProducts(products: Product[]): TemplateProduct[] {
  return products
    .filter((p) => p.is_template_row && p.status === 'active')
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => ({
      code: p.code,
      plan8: p.product_for_plan8,
      plan10: p.product_for_plan10,
      isHead: p.is_group_head,
      headCode: p.head_code ?? p.code,
      trimYield: p.default_trim_yield,
      yieldFgAdjOverride: p.yield_fg_adj_override,
    }));
}

export function calcParams(params: CalcParameterRow[]): CalcParams {
  const get = (c: string) => params.find((p) => p.code === c && p.status === 'active')?.value;
  return {
    recommendAnchorProduct: get('recommend_anchor_product') ?? 'กลุ่มเนื้อสะโพก(กลุ่มเนื้อสะโพก)',
    recommendGrindProduct: get('recommend_grind_product') ?? 'กลุ่มหมูบด(กลุ่มหมูบด)',
    recommendGrindFactor: Number(get('recommend_grind_factor') ?? 0.65),
  };
}

export interface FactoryCalcContext {
  products: TemplateProduct[];
  yieldFg: Record<string, XlValue | null>;
  trimYield: Record<string, number | null>;
  yieldFgAdj: Record<string, number | null>;
  /** Head rows whose %Yield FG comes from a factory override instead of Master_Warehouse_Yield. */
  yieldOverridden: Record<string, boolean>;
  rules: EngineInput['rules'];
  params: CalcParams;
}

/** Column E / F / G values for a factory (Master_Warehouse_Yield lookup + per-factory overrides). */
export function factoryContext(
  factory: Factory,
  products: Product[],
  yields: WarehouseYield[],
  settings: FactoryProductSetting[],
  rules: TransformRuleRow[],
  params: CalcParameterRow[],
): FactoryCalcContext {
  const tps = templateProducts(products);
  const yieldMap = new Map<string, number | null>();
  for (const y of yields) if (y.warehouse_name === factory.warehouse_name && y.status === 'active') yieldMap.set(`${y.warehouse_name}${y.product_for_plan10}`, y.yield_pct);
  const mySettings = new Map(settings.filter((s) => s.factory_id === factory.id && s.status === 'active').map((s) => [s.product_code, s]));
  const yieldFg: Record<string, XlValue | null> = {};
  const trimYield: Record<string, number | null> = {};
  const yieldFgAdj: Record<string, number | null> = {};
  const yieldOverridden: Record<string, boolean> = {};
  const p = calcParams(params);
  for (const t of tps) {
    if (!t.isHead) {
      yieldFg[t.code] = null;
      trimYield[t.code] = null;
      yieldFgAdj[t.code] = null;
      continue;
    }
    const s = mySettings.get(t.code);
    const e = lookupYield(factory.warehouse_name, t.plan10, yieldMap, s?.yield_override);
    yieldFg[t.code] = e;
    yieldOverridden[t.code] = s?.yield_override !== null && s?.yield_override !== undefined;
    trimYield[t.code] = s?.trim_yield ?? t.trimYield;
    yieldFgAdj[t.code] = t.yieldFgAdjOverride; // F = $J$2*E unless a constant; computed for display
  }
  return {
    products: tps,
    yieldFg,
    trimYield,
    yieldFgAdj,
    yieldOverridden,
    rules: rules.filter((r) => r.status === 'active').map((r) => ({ target: r.target_code, source: r.source_code, factor: Number(r.factor) })),
    params: p,
  };
}

export const dbCellToInput = (c: WeeklyInputCell): CellInput => ({
  changeAmount: c.change_amount === null ? null : Number(c.change_amount),
  supplyAdd: c.supply_add === null ? null : Number(c.supply_add),
  demandAdd: c.demand_add === null ? null : Number(c.demand_add),
  remarkDemand: c.remark_demand,
  transform: c.transform === null ? null : Number(c.transform),
  buffer: c.buffer === null ? null : Number(c.buffer),
  remark: c.remark,
});

export const inputToDbCell = (code: string, d: number, c: CellInput): WeeklyInputCell => ({
  product_code: code,
  day_idx: d,
  change_amount: numOrNull(c.changeAmount),
  supply_add: numOrNull(c.supplyAdd),
  demand_add: numOrNull(c.demandAdd),
  remark_demand: c.remarkDemand || null,
  transform: numOrNull(c.transform),
  buffer: numOrNull(c.buffer),
  remark: c.remark || null,
});

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function cellsFromDb(products: TemplateProduct[], rows: WeeklyInputCell[]): Record<string, CellInput[]> {
  const cells: Record<string, CellInput[]> = {};
  for (const p of products) cells[p.code] = Array.from({ length: DAY_COUNT }, emptyCell);
  for (const r of rows) {
    if (!cells[r.product_code]) cells[r.product_code] = Array.from({ length: DAY_COUNT }, emptyCell); // inactive product kept
    cells[r.product_code][r.day_idx] = dbCellToInput(r);
  }
  return cells;
}

export function daysFromDb(rows: WeeklyInputDay[]): DayHeader[] {
  const days: DayHeader[] = Array.from({ length: DAY_COUNT }, () => ({ carcassWeight: null, pigsUsed: null }));
  for (const r of rows)
    days[r.day_idx] = {
      carcassWeight: r.carcass_weight === null ? null : Number(r.carcass_weight),
      pigsUsed: r.pigs_used === null ? null : Number(r.pigs_used),
    };
  return days;
}

export function demandFromBsm(rows: { production_date: unknown; product_custom: unknown; fc_domestic: unknown; order_baseline: unknown }[]): DemandRow[] {
  return rows.map((r) => ({
    date: String(r.production_date).slice(0, 10),
    product: String(r.product_custom ?? ''),
    fcDomestic: r.fc_domestic === null || r.fc_domestic === undefined ? null : Number(r.fc_domestic),
    orderBaseline: r.order_baseline === null || r.order_baseline === undefined ? null : Number(r.order_baseline),
  }));
}

export function buildEngineInput(
  ctx: FactoryCalcContext,
  dates: string[],
  days: DayHeader[],
  cells: Record<string, CellInput[]>,
  demand: DemandRow[],
): EngineInput {
  return {
    products: ctx.products,
    yieldFg: ctx.yieldFg,
    trimYield: ctx.trimYield,
    rules: ctx.rules,
    params: ctx.params,
    dates,
    days,
    cells,
    demand,
  };
}
