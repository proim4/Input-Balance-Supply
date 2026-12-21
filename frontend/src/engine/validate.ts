/**
 * Data validation for one factory-week.
 *   error   — blocks Submit (ส่งข้อมูล) — data can still be kept as a draft so nothing typed is lost
 *   warning — Submit allowed, user is warned
 *   info    — general information
 */
import { type CellInput, DAY_COUNT, DAY_NAMES_TH, type EngineInput, type EngineResult, NUMERIC_INPUT_FIELDS } from './types';
import { isXlError, type RawCell, toNum } from './xl';

export type Severity = 'error' | 'warning' | 'info';
export interface Issue {
  severity: Severity;
  code: string;
  message: string;
  product?: string;
  day?: number;
  field?: string;
}

export const FIELD_LABELS: Record<string, string> = {
  changeAmount: 'Change Amount',
  supplyAdd: 'Supply Add',
  demandAdd: 'Demand Add',
  transform: 'เก็บแปรสภาพ',
  buffer: 'Buffer',
  remarkDemand: 'หมายเหตุ (Demand)',
  remark: 'หมายเหตุ',
  carcassWeight: 'น้ำหนักซากหมู',
  pigsUsed: 'ปริมาณหมูที่ใช้',
};

const isNumericText = (v: RawCell) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.trim()));

export function validateWeek(input: EngineInput, result: EngineResult, opts: { hasDemandData: boolean }): Issue[] {
  const issues: Issue[] = [];
  const productCodes = new Set(input.products.map((p) => p.code));

  // header (yellow cells) per day
  for (let d = 0; d < DAY_COUNT; d++) {
    const h = input.days[d];
    for (const f of ['carcassWeight', 'pigsUsed'] as const) {
      const v = h?.[f];
      if (v === null || v === undefined || v === '') {
        if (f === 'pigsUsed' || f === 'carcassWeight')
          issues.push({ severity: 'warning', code: 'MISSING_HEADER', day: d, field: f, message: `วัน${DAY_NAMES_TH[d]}: ยังไม่ได้กรอก ${FIELD_LABELS[f]}` });
      } else if (typeof v !== 'number' && !isNumericText(v)) {
        issues.push({ severity: 'error', code: 'NOT_NUMERIC', day: d, field: f, message: `วัน${DAY_NAMES_TH[d]}: ${FIELD_LABELS[f]} ต้องเป็นตัวเลข` });
      } else if (Number(v) < 0) {
        issues.push({ severity: 'error', code: 'NEGATIVE_HEADER', day: d, field: f, message: `วัน${DAY_NAMES_TH[d]}: ${FIELD_LABELS[f]} ติดลบไม่ได้` });
      }
    }
  }

  // input cells
  for (const [code, days] of Object.entries(input.cells)) {
    if (!productCodes.has(code)) {
      issues.push({ severity: 'error', code: 'INVALID_PRODUCT', product: code, message: `ไม่พบสินค้า "${code}" ใน Product Master` });
      continue;
    }
    days.forEach((c: CellInput, d) => {
      for (const f of NUMERIC_INPUT_FIELDS) {
        const v = c[f];
        if (v === null || v === undefined) continue;
        if (typeof v === 'string' && !isNumericText(v)) {
          issues.push({ severity: 'error', code: 'NOT_NUMERIC', product: code, day: d, field: f, message: `${code} วัน${DAY_NAMES_TH[d]}: ${FIELD_LABELS[f]} "${v}" ไม่ใช่ตัวเลข` });
          continue;
        }
        const n = toNum(v);
        if (!isXlError(n) && n < 0)
          issues.push({ severity: 'warning', code: 'NEGATIVE_VALUE', product: code, day: d, field: f, message: `${code} วัน${DAY_NAMES_TH[d]}: ${FIELD_LABELS[f]} ติดลบ (${n})` });
      }
    });
  }

  // calculated cells
  const missingYield = new Set<string>();
  for (const p of input.products) {
    const y = input.yieldFg[p.code];
    if (p.isHead && isXlError(y)) missingYield.add(p.code);
    result.cells[p.code]?.forEach((r, d) => {
      for (const [f, v] of Object.entries(r)) {
        if (isXlError(v) && !(missingYield.has(p.code) || missingYield.has(p.headCode))) {
          issues.push({ severity: 'error', code: 'FORMULA_ERROR', product: p.code, day: d, field: f, message: `${p.code} วัน${DAY_NAMES_TH[d]}: คำนวณ ${f} ไม่ได้ (${v.error})` });
          break;
        }
      }
      if (typeof r.finalSupply === 'number' && r.finalSupply < -0.0001)
        issues.push({ severity: 'warning', code: 'NEGATIVE_FINAL', product: p.code, day: d, field: 'finalSupply', message: `${p.code} วัน${DAY_NAMES_TH[d]}: Final Supply ติดลบ (${Math.round(r.finalSupply).toLocaleString()})` });
    });
  }
  for (const code of missingYield)
    issues.push({ severity: 'error', code: 'MISSING_YIELD', product: code, message: `ไม่พบ %Yield ของ "${code}" ใน Master Yield ของโรงงานนี้ (#N/A) — แจ้งผู้ดูแลระบบ` });

  if (!opts.hasDemandData)
    issues.push({ severity: 'warning', code: 'NO_BSM020', message: 'ยังไม่ได้นำเข้าไฟล์ BSM020 (FC / Order Baseline) ของสัปดาห์นี้ — FC จะเป็น 0 ทั้งหมด' });

  for (let d = 0; d < DAY_COUNT; d++) {
    const rec = result.days[d]?.recommendedPigs;
    const used = input.days[d]?.pigsUsed;
    if (typeof rec === 'number' && typeof used === 'number' && used > 0)
      issues.push({ severity: 'info', code: 'RECOMMENDED', day: d, message: `วัน${DAY_NAMES_TH[d]}: ปริมาณหมูแนะนำ ${Math.round(rec).toLocaleString()} ตัว / ใช้จริง ${used.toLocaleString()} ตัว` });
  }
  return issues;
}

export const countBySeverity = (issues: Issue[]) => ({
  error: issues.filter((i) => i.severity === 'error').length,
  warning: issues.filter((i) => i.severity === 'warning').length,
  info: issues.filter((i) => i.severity === 'info').length,
});
