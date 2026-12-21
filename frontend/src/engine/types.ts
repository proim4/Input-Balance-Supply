import type { RawCell, XlValue } from './xl';

export const DAY_COUNT = 7;
export const DAY_NAMES_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const DAY_NAMES_TH = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'] as const;

/** One row of the Supply sheet (rows 9-81 of the Template). */
export interface TemplateProduct {
  /** "Product For Plan 10 Custom" (column D) — the key that joins Supply <-> BSM020. */
  code: string;
  /** Column B: Main Product / By Product. */
  plan8: string | null;
  /** Column C: product group, also the key into Master_Warehouse_Yield. */
  plan10: string;
  /** Group head rows carry the theoretical Supply (column H); child rows share it (column I). */
  isHead: boolean;
  /** Code of the head row of this row's group (itself for heads). */
  headCode: string;
  /** Column G "%yield ตัดแต่ง" default (head rows only, Template value 1). */
  trimYield: number | null;
  /** Column F constant override (Template: 1.053 for กลุ่มหนังหมูรวม); display only. */
  yieldFgAdjOverride: number | null;
}

/** Column S "หลังแปรสภาพ": target += source's เก็บแปรสภาพ (column R) × factor. */
export interface TransformRule {
  target: string;
  source: string;
  factor: number;
}

/** Inputs of the J3 "ปริมาณหมูแนะนำ" formula: (M[anchor]-L[anchor]+f*(M[grind]-H[grind]))/E[anchor]/J2. */
export interface CalcParams {
  recommendAnchorProduct: string;
  recommendGrindProduct: string;
  recommendGrindFactor: number;
}

/** Per-day header inputs (yellow cells J2 / J4 of each day block). */
export interface DayHeader {
  /** น้ำหนักซากหมู (J2). */
  carcassWeight: RawCell;
  /** ปริมาณหมูที่ใช้ (J4). */
  pigsUsed: RawCell;
}

/** User-entered cells of one product on one day. */
export interface CellInput {
  changeAmount: RawCell; // K  (blank ≠ 0: blank means "use Supply Default")
  supplyAdd: RawCell; // L
  demandAdd: RawCell; // O
  remarkDemand: string | null; // P
  transform: RawCell; // R  เก็บแปรสภาพ
  buffer: RawCell; // T
  remark: string | null; // U
}
export type InputField = keyof CellInput;
export const NUMERIC_INPUT_FIELDS = ['changeAmount', 'supplyAdd', 'demandAdd', 'transform', 'buffer'] as const;
export const TEXT_INPUT_FIELDS = ['remarkDemand', 'remark'] as const;

export const emptyCell = (): CellInput => ({
  changeAmount: null,
  supplyAdd: null,
  demandAdd: null,
  remarkDemand: null,
  transform: null,
  buffer: null,
  remark: null,
});

/** One line of the BSM020 export (only the columns the calculation reads). */
export interface DemandRow {
  /** PRODUCTION_DATE as ISO yyyy-mm-dd. */
  date: string;
  /** PRODUCT_FOR_PLAN19Custom. */
  product: string;
  /** FC_DOMESTIC (column L) -> Supply "FC". */
  fcDomestic: RawCell;
  /** ORDER_BASELINE (column P) -> Supply "Order Baseline". */
  orderBaseline: RawCell;
}

export interface EngineInput {
  products: TemplateProduct[];
  /** %Yield FG (column E) per product code, as a fraction; XlValue so a failed lookup can be #N/A. */
  yieldFg: Record<string, XlValue | null>;
  /** %yield ตัดแต่ง (column G) per head product code. */
  trimYield: Record<string, RawCell>;
  rules: TransformRule[];
  params: CalcParams;
  /** 7 ISO dates, Monday..Sunday. */
  dates: string[];
  days: DayHeader[];
  /** cells[productCode][dayIndex] */
  cells: Record<string, CellInput[]>;
  demand: DemandRow[];
}

export interface CellResult {
  supply: XlValue | null; // H (head rows)
  alloc: XlValue | null; // I ทดเลข (child rows)
  supplyDefault: XlValue; // J
  fc: XlValue; // M
  orderBaseline: XlValue; // N
  supplyMinusFc: XlValue; // Q
  afterTransform: XlValue | null; // S (rows with a transform rule)
  finalSupply: XlValue; // V
}
export type ResultField = keyof CellResult;

export interface DayResult {
  recommendedPigs: XlValue; // J3
}

export interface EngineResult {
  /** results[productCode][dayIndex] */
  cells: Record<string, CellResult[]>;
  days: DayResult[];
}
