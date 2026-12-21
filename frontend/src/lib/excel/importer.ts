/**
 * Excel import with validation. Two kinds of file:
 *
 *  1. BSM020_BalanceSupply (.xls / .xlsx from SMART SALES, sheet "Export", or the BSM_020 sheet of
 *     a Template workbook): demand lines (FC / Order Baseline) of one plant for one week.
 *  2. A filled-in Template_Supply_Wk workbook (.xlsm / .xlsx): the yellow input cells of the Supply
 *     sheet (น้ำหนักซากหมู, ปริมาณหมูที่ใช้, Change Amount, Supply Add, Demand Add, หมายเหตุ,
 *     เก็บแปรสภาพ, Buffer, หมายเหตุ) — formulas in the file are ignored and recalculated by the engine.
 *
 * Every problem is reported with Sheet / Row / Column / Factory / Description. Errors block the import.
 */
import { BSM020_COLUMNS, BSM020_FIELDS, normaliseBsmDate } from '../../engine/bsm020';
import { DAY0_COL, DAY_FIELDS, DAY_WIDTH, colLetter, type DayField, FIRST_ROW } from '../../engine/excelFormulas';
import type { CellInput, DayHeader, TemplateProduct } from '../../engine/types';
import { emptyCell } from '../../engine/types';
import type { Bsm020DbRow } from '../../data/api';
import type { Factory, Week } from '../../types/db';
import { weekDates } from '../week';

type XLSXType = typeof import('xlsx');
type Sheet = import('xlsx').WorkSheet;

export interface ImportIssue {
  severity: 'error' | 'warning' | 'info';
  sheet: string;
  row: number | null;
  column: string | null;
  factory: string;
  description: string;
}

async function xlsx(): Promise<XLSXType> {
  return await import('xlsx');
}

export async function readWorkbook(file: File) {
  const X = await xlsx();
  const buf = await file.arrayBuffer();
  return { X, wb: X.read(buf, { type: 'array', cellDates: false, cellFormula: false, cellStyles: false }) };
}

const cellValue = (ws: Sheet, addr: string): unknown => {
  const c = ws[addr] as { v?: unknown } | undefined;
  return c?.v ?? null;
};

// ------------------------------------------------------------------ BSM020
const NUMERIC_BSM = new Set(BSM020_FIELDS.filter((_f, i) => i >= 6));
const TEXT_BSM = new Set(['plant_code', 'product_for_plan1', 'product_group_id', 'product_for_plan19', 'product_custom']);

export interface Bsm020Parse {
  sheet: string;
  rows: Bsm020DbRow[];
  plantCodes: string[];
  dates: string[];
  issues: ImportIssue[];
}

/** Find the BSM020 table (header row containing PRODUCTION_DATE / PLANT_CODE) in any sheet of the workbook. */
export async function parseBsm020(file: File, opts: { week: Week; factory: Factory | undefined; products: TemplateProduct[]; knownCodes: Set<string> }): Promise<Bsm020Parse> {
  const { X, wb } = await readWorkbook(file);
  const factoryLabel = opts.factory?.name ?? '-';
  const issues: ImportIssue[] = [];
  const order = [...wb.SheetNames].sort((a, b) => (a === 'Export' || a === 'BSM_020' ? -1 : 0) - (b === 'Export' || b === 'BSM_020' ? -1 : 0));
  for (const name of order) {
    const ws = wb.Sheets[name];
    const aoa = X.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const hIdx = aoa.findIndex((r) => r.some((v) => typeof v === 'string' && v.toUpperCase().startsWith('PRODUCTION_DATE')));
    if (hIdx < 0) continue;
    const header = aoa[hIdx].map((v) => String(v ?? '').trim().toUpperCase());
    const colOf: Partial<Record<(typeof BSM020_FIELDS)[number], number>> = {};
    BSM020_COLUMNS.forEach((title, i) => {
      const key = title.toUpperCase();
      const at = header.findIndex((h) => h === key || (i === 0 && h.startsWith('PRODUCTION_DATE')));
      if (at >= 0) colOf[BSM020_FIELDS[i]] = at;
      else issues.push({ severity: i < 6 || i === 11 || i === 15 ? 'error' : 'warning', sheet: name, row: hIdx + 1, column: title, factory: factoryLabel, description: `ไม่พบคอลัมน์ ${title}` });
    });
    const dates = weekDates(opts.week.start_date);
    const rows: Bsm020DbRow[] = [];
    const plantCodes = new Set<string>();
    const seenDates = new Set<string>();
    for (let i = hIdx + 1; i < aoa.length; i++) {
      const src = aoa[i];
      if (!src || src.every((v) => v === null || v === '')) continue;
      const excelRow = i + 1;
      const row = { row_no: rows.length + 1 } as Bsm020DbRow;
      for (const f of BSM020_FIELDS) {
        const at = colOf[f];
        let v: unknown = at === undefined ? null : src[at];
        if (typeof v === 'string') v = v.trim();
        if (v === '') v = null;
        const colName = at === undefined ? f : `${colLetter(at + 1)} (${BSM020_COLUMNS[BSM020_FIELDS.indexOf(f)]})`;
        if (f === 'production_date') {
          const iso = normaliseBsmDate(v);
          if (!iso) issues.push({ severity: 'error', sheet: name, row: excelRow, column: colName, factory: factoryLabel, description: `วันที่ไม่ถูกต้อง: ${String(v ?? '(ว่าง)')}` });
          else if (!dates.includes(iso))
            issues.push({ severity: 'error', sheet: name, row: excelRow, column: colName, factory: factoryLabel, description: `วันที่ ${iso} ไม่อยู่ในสัปดาห์ ${dates[0]} – ${dates[6]}` });
          else seenDates.add(iso);
          (row as Record<string, unknown>)[f] = iso;
        } else if (NUMERIC_BSM.has(f)) {
          if (v === null) (row as Record<string, unknown>)[f] = null;
          else {
            const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
            if (!Number.isFinite(n)) {
              issues.push({ severity: 'error', sheet: name, row: excelRow, column: colName, factory: factoryLabel, description: `ต้องเป็นตัวเลข: "${String(v)}"` });
              (row as Record<string, unknown>)[f] = null;
            } else (row as Record<string, unknown>)[f] = n;
          }
        } else (row as Record<string, unknown>)[f] = v === null ? null : TEXT_BSM.has(f) ? String(v) : v;
      }
      const plant = row.plant_code ? String(row.plant_code) : '';
      if (!plant) issues.push({ severity: 'error', sheet: name, row: excelRow, column: 'PLANT_CODE', factory: factoryLabel, description: 'PLANT_CODE ว่าง' });
      else plantCodes.add(plant);
      if (opts.factory?.plant_code && plant && plant !== opts.factory.plant_code)
        issues.push({ severity: 'error', sheet: name, row: excelRow, column: 'PLANT_CODE', factory: factoryLabel, description: `PLANT_CODE ${plant} ไม่ตรงกับโรงงาน ${opts.factory.name} (${opts.factory.plant_code})` });
      const code = row.product_custom ? String(row.product_custom) : '';
      if (!code) issues.push({ severity: 'error', sheet: name, row: excelRow, column: 'PRODUCT_FOR_PLAN19Custom', factory: factoryLabel, description: 'รหัสสินค้าว่าง' });
      else if (!opts.knownCodes.has(code.toLowerCase()))
        issues.push({ severity: 'warning', sheet: name, row: excelRow, column: 'PRODUCT_FOR_PLAN19Custom', factory: factoryLabel, description: `สินค้า "${code}" ไม่มีใน Product Master — ไม่ถูกนำไปคำนวณ (Final Supply = 0 เหมือน Template)` });
      else if (!opts.products.some((p) => p.code.toLowerCase() === code.toLowerCase()))
        issues.push({ severity: 'info', sheet: name, row: excelRow, column: 'PRODUCT_FOR_PLAN19Custom', factory: factoryLabel, description: `สินค้า "${code}" ไม่อยู่ในชีท Supply — SUPPLY_FOR_DOMESTIC จะเป็น 0` });
      rows.push(row);
    }
    if (!rows.length) issues.push({ severity: 'error', sheet: name, row: null, column: null, factory: factoryLabel, description: 'ไม่พบข้อมูลในไฟล์' });
    for (const d of dates)
      if (rows.length && !seenDates.has(d)) issues.push({ severity: 'warning', sheet: name, row: null, column: 'PRODUCTION_DATE', factory: factoryLabel, description: `ไม่มีข้อมูลของวันที่ ${d}` });
    const dupKey = new Map<string, number>();
    rows.forEach((r) => {
      const k = `${r.production_date}|${String(r.product_custom).toLowerCase()}`;
      dupKey.set(k, (dupKey.get(k) ?? 0) + 1);
    });
    for (const [k, n] of dupKey)
      if (n > 1) issues.push({ severity: 'info', sheet: name, row: null, column: null, factory: factoryLabel, description: `${k.replace('|', ' · ')} มี ${n} แถว — FC / Order Baseline จะถูกรวมกัน (SUMIFS)` });
    return { sheet: name, rows, plantCodes: [...plantCodes], dates: [...seenDates].sort(), issues };
  }
  return {
    sheet: '',
    rows: [],
    plantCodes: [],
    dates: [],
    issues: [{ severity: 'error', sheet: '-', row: null, column: null, factory: factoryLabel, description: 'ไม่พบตาราง BSM020 (หัวคอลัมน์ PRODUCTION_DATE) ในไฟล์' }],
  };
}

// ------------------------------------------------------------------ Template workbook (Supply sheet inputs)
const INPUT_FIELDS: { field: DayField; key: keyof CellInput; text?: boolean }[] = [
  { field: 'changeAmount', key: 'changeAmount' },
  { field: 'supplyAdd', key: 'supplyAdd' },
  { field: 'demandAdd', key: 'demandAdd' },
  { field: 'remarkDemand', key: 'remarkDemand', text: true },
  { field: 'transform', key: 'transform' },
  { field: 'buffer', key: 'buffer' },
  { field: 'remark', key: 'remark', text: true },
];

export interface TemplateParse {
  nickname: string | null;
  factory: Factory | undefined;
  days: DayHeader[];
  cells: Record<string, CellInput[]>;
  filledCells: number;
  issues: ImportIssue[];
  hasBsm020: boolean;
}

export async function parseTemplateWorkbook(file: File, opts: { week: Week; factories: Factory[]; products: TemplateProduct[]; selectedFactory: Factory | undefined }): Promise<TemplateParse> {
  const { X, wb } = await readWorkbook(file);
  const issues: ImportIssue[] = [];
  const ws = wb.Sheets['Supply'];
  const base: TemplateParse = { nickname: null, factory: opts.selectedFactory, days: [], cells: {}, filledCells: 0, issues, hasBsm020: wb.SheetNames.includes('BSM_020') };
  if (!ws) {
    issues.push({ severity: 'error', sheet: '-', row: null, column: null, factory: '-', description: 'ไม่พบชีท "Supply" — ไม่ใช่ไฟล์ Template_Supply_Wk' });
    return base;
  }
  const nickname = cellValue(ws, 'E2') ? String(cellValue(ws, 'E2')).trim() : null;
  base.nickname = nickname;
  const byNick = opts.factories.find((f) => f.nickname && nickname && f.nickname.trim() === nickname);
  const factory = opts.selectedFactory ?? byNick;
  base.factory = factory;
  const fl = factory?.name ?? nickname ?? '-';
  if (!factory) issues.push({ severity: 'error', sheet: 'Supply', row: 2, column: 'E', factory: fl, description: `ไม่พบโรงงานจากชื่อเล่น "${nickname ?? ''}" ใน Master — เลือกโรงงานก่อนนำเข้า` });
  else if (byNick && byNick.id !== factory.id)
    issues.push({ severity: 'warning', sheet: 'Supply', row: 2, column: 'E', factory: fl, description: `ไฟล์เป็นของ "${nickname}" แต่จะนำเข้าเป็น ${factory.name}` });

  // header check (row 8 titles)
  if (String(cellValue(ws, 'H8') ?? '').trim() !== 'Supply' || String(cellValue(ws, 'D6') ?? '').trim() !== 'Product For Plan 10 Custom')
    issues.push({ severity: 'error', sheet: 'Supply', row: 8, column: 'D/H', factory: fl, description: 'โครงสร้างชีท Supply ไม่ตรงกับ Template (หัวตาราง D6 / H8)' });

  const num = (addr: string, label: string): number | null => {
    const v = cellValue(ws, addr);
    if (v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
    if (!Number.isFinite(n)) {
      issues.push({ severity: 'error', sheet: 'Supply', row: Number(addr.replace(/\D/g, '')), column: addr.replace(/\d/g, ''), factory: fl, description: `${label} ต้องเป็นตัวเลข: "${String(v)}"` });
      return null;
    }
    return n;
  };

  // dates: the file's own week (H5 is TODAY()-based in the Template; cached value tells which week it was made for)
  const expect = weekDates(opts.week.start_date);
  const h5 = normaliseBsmDate(cellValue(ws, 'H5'));
  if (h5 && h5 !== expect[0])
    issues.push({ severity: 'warning', sheet: 'Supply', row: 5, column: 'H', factory: fl, description: `วันที่ในไฟล์ (${h5}) ไม่ใช่วันจันทร์ของสัปดาห์ที่เลือก (${expect[0]}) — ข้อมูลจะถูกนำเข้าเป็นสัปดาห์ที่เลือก` });

  const col = (d: number, f: DayField) => colLetter(DAY0_COL + DAY_WIDTH * d + DAY_FIELDS.indexOf(f));
  for (let d = 0; d < 7; d++) {
    const j = col(d, 'supplyDefault');
    base.days.push({ carcassWeight: num(`${j}2`, 'น้ำหนักซากหมู'), pigsUsed: num(`${j}4`, 'ปริมาณหมูที่ใช้') });
  }

  // product rows: match column D to the product master (old Template keys without "(group)" are mapped)
  const byCode = new Map(opts.products.map((p) => [p.code.toLowerCase(), p]));
  const seen = new Set<string>();
  const range = X.utils.decode_range(ws['!ref'] ?? 'A1');
  for (let r = FIRST_ROW; r <= range.e.r + 1; r++) {
    const dRaw = cellValue(ws, `D${r}`);
    if (dRaw === null || dRaw === '') continue;
    const code = String(dRaw).trim();
    const group = String(cellValue(ws, `C${r}`) ?? '').trim();
    const p = byCode.get(code.toLowerCase()) ?? byCode.get(`${code}(${group})`.toLowerCase());
    if (!p) {
      issues.push({ severity: 'error', sheet: 'Supply', row: r, column: 'D', factory: fl, description: `สินค้า "${code}" ไม่มีใน Product Master` });
      continue;
    }
    if (p.code.toLowerCase() !== code.toLowerCase())
      issues.push({ severity: 'info', sheet: 'Supply', row: r, column: 'D', factory: fl, description: `รหัสแบบเดิม "${code}" → ${p.code}` });
    if (seen.has(p.code)) {
      issues.push({ severity: 'error', sheet: 'Supply', row: r, column: 'D', factory: fl, description: `สินค้า ${p.code} ซ้ำในไฟล์` });
      continue;
    }
    seen.add(p.code);
    const arr: CellInput[] = [];
    for (let d = 0; d < 7; d++) {
      const c = emptyCell();
      for (const it of INPUT_FIELDS) {
        const addr = `${col(d, it.field)}${r}`;
        if (it.text) {
          const v = cellValue(ws, addr);
          (c as unknown as Record<string, unknown>)[it.key] = v === null || v === '' ? null : String(v);
        } else (c as unknown as Record<string, unknown>)[it.key] = num(addr, it.field);
        if ((c as unknown as Record<string, unknown>)[it.key] !== null) base.filledCells++;
      }
      arr.push(c);
    }
    base.cells[p.code] = arr;
  }
  for (const p of opts.products)
    if (!seen.has(p.code)) {
      issues.push({ severity: 'warning', sheet: 'Supply', row: null, column: 'D', factory: fl, description: `ไม่พบสินค้า ${p.code} ในไฟล์ — ช่องกรอกของสินค้านี้จะว่าง` });
      base.cells[p.code] = Array.from({ length: 7 }, emptyCell);
    }
  return base;
}

/** Error report download (Sheet / Row / Column / Factory / Description). */
export async function downloadIssueReport(issues: ImportIssue[], fileName: string) {
  const X = await xlsx();
  const sev = { error: 'Error', warning: 'Warning', info: 'Information' };
  const sheet = X.utils.aoa_to_sheet([
    ['Severity', 'Sheet', 'Row', 'Column', 'Factory', 'Description'],
    ...issues.map((i) => [sev[i.severity], i.sheet, i.row, i.column, i.factory, i.description]),
  ]);
  sheet['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 6 }, { wch: 30 }, { wch: 30 }, { wch: 90 }];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, sheet, 'Errors');
  X.writeFile(wb, fileName);
}
