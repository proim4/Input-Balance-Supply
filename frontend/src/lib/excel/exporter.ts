/**
 * Excel export that reproduces Template_Supply_Wk (.xlsm without the VBA macro):
 *
 *   Master_Nickname (hidden) · Master_Warehouse_Yield (hidden) · การทำข้อมูล · กรอก Supply (hidden)
 *   · Supply · Master Yield ตัดแต่ง (hidden) · BSM_020
 *
 * Every calculated cell is written as the Template's formula, with the value the web engine
 * calculated as its cached result, so the file opens with correct numbers and keeps recalculating
 * in Excel exactly like the Template. Differences from the Template (see docs/01-analysis.md):
 *  - Supply!H5 is the week's Monday as a constant (the Template uses =TODAY()+7-WEEKDAY(TODAY(),2)+1,
 *    which changes with the day the file is opened).
 *  - Template_Program and CT01 are left out: legacy data from April 2025 that no formula refers to.
 *  - The VBA macro (Power Query refresh of BSM020) is not included: BSM020 is imported in the web app,
 *    and its rows are written straight into BSM_020.
 */
import type ExcelJSNS from 'exceljs';
import { BSM020_COLUMNS, BSM020_FIELDS, computeBsm020 } from '../../engine/bsm020';
import type { FactoryCalcContext } from '../../engine/build';
import { DAY_FIELDS, type DayField, dayCol, dayFormula, recommendedFormula, sheetLayout, yieldAdjFormula, yieldFormula } from '../../engine/excelFormulas';
import { DAY_NAMES_EN, type EngineInput, type EngineResult } from '../../engine/types';
import { isXlError, type XlValue } from '../../engine/xl';
import type { Bsm020DbRow } from '../../data/api';
import type { Factory, WarehouseYield, Week } from '../../types/db';
import { downloadBlob } from '../../components/ui';
import { weekDates, weekLabel } from '../week';

type Workbook = ExcelJSNS.Workbook;
type Fill = ExcelJSNS.Fill;

const FONT = 'FreesiaUPC';
const NUM = '#,##0';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const solid = (argb: string): Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const theme = (t: number, tint = 0): Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { theme: t, tint } as never });
const thin = { style: 'thin' as const, color: { argb: 'FFBFBFBF' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

/** Day banner colours of the Template (row 6): Mon FFC000 … Sun DE1B1B, others theme tints. */
const DAY_FILLS: Fill[] = [solid('FFFFC000'), theme(8, 0.6), theme(9, 0.4), theme(5, 0.4), theme(4, 0.6), theme(8, 0.6), solid('FFDE1B1B')];
const DAY_WIDTHS: Record<DayField, number> = {
  supply: 11.1, alloc: 11.1, supplyDefault: 11.1, changeAmount: 13, supplyAdd: 11.1, fc: 10.5, orderBaseline: 11.7,
  demandAdd: 13, remarkDemand: 13, supplyMinusFc: 10.5, transform: 19.5, afterTransform: 11.5, buffer: 13.9, remark: 11.5, finalSupply: 10.5,
};
const DAY_TITLES: Record<DayField, string> = {
  supply: 'Supply', alloc: 'ทดเลข', supplyDefault: 'Supply Default', changeAmount: 'Change Amount', supplyAdd: 'Supply Add', fc: 'FC',
  orderBaseline: 'Order Baseline', demandAdd: 'Demand Add', remarkDemand: 'หมายเหตุ', supplyMinusFc: 'Supply-FC', transform: 'เก็บแปรสภาพ',
  afterTransform: 'หลังแปรสภาพ', buffer: 'Buffer', remark: 'หมายเหตุ', finalSupply: 'Final Supply',
};
const INPUT_FILL: Partial<Record<DayField, Fill>> = { changeAmount: solid('FFF1FC0F'), buffer: solid('FFF1FC0F'), supplyAdd: solid('FFDDEBF7'), demandAdd: solid('FFE2EFDA') };

const utcDate = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
/** Cached formula result as ExcelJS wants it (errors as { error }). */
const xlResult = (v: XlValue | null | undefined): number | { error: string } | undefined =>
  v === null || v === undefined ? undefined : isXlError(v) ? { error: v.error } : v;
const fx = (formula: string, v: XlValue | null | undefined) => ({ formula, result: xlResult(v) }) as ExcelJSNS.CellFormulaValue;

async function excelJs(): Promise<typeof ExcelJSNS> {
  const m = await import('exceljs');
  return (m.default ?? m) as typeof ExcelJSNS;
}

export interface FactoryExportArgs {
  week: Week;
  factory: Factory;
  /** All factories (Master_Nickname list + region of Master_Warehouse_Yield). */
  factories: Factory[];
  ctx: FactoryCalcContext;
  input: EngineInput;
  result: EngineResult;
  bsm020: Bsm020DbRow[];
  /** Yield rows of all warehouses (Master_Warehouse_Yield). */
  yields: WarehouseYield[];
}

export async function buildFactoryWorkbook(a: FactoryExportArgs): Promise<Workbook> {
  const ExcelJS = await excelJs();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Input Balance Supply';
  wb.created = new Date();
  const dates = weekDates(a.week.start_date);
  const layout = sheetLayout(a.input.products);
  const products = a.input.products;
  const lastRow = layout.lastRow;

  // ---------------------------------------------------------------- Master_Nickname
  const nick = wb.addWorksheet('Master_Nickname', { state: 'hidden' });
  nick.addRow(['Warehouseforplan1', 'Nickname', null, 'week']);
  const nickFactories = a.factories.filter((f) => f.nickname && f.status === 'active');
  const rowsN = Math.max(nickFactories.length, 53);
  for (let i = 0; i < rowsN; i++) {
    const f = nickFactories[i];
    nick.addRow([f?.warehouse_name ?? null, f?.nickname ?? null, null, i < 53 ? i + 1 : null]);
  }
  nick.getColumn(1).width = 38;
  nick.getColumn(2).width = 22;

  // ---------------------------------------------------------------- Master_Warehouse_Yield
  const my = wb.addWorksheet('Master_Warehouse_Yield', { state: 'hidden' });
  my.addRow(['WarehouseForPlan3', 'WarehouseForPlan1', 'ProductForPlan10', 'Yield', 'Keys']);
  const regionOf = new Map(a.factories.map((f) => [f.warehouse_name, f.region_code]));
  a.yields
    .filter((y) => y.status === 'active')
    .forEach((y, i) => {
      const r = i + 2;
      my.addRow([regionOf.get(y.warehouse_name) ?? null, y.warehouse_name, y.product_for_plan10, Number(y.yield_pct), null]);
      my.getCell(`E${r}`).value = fx(`B${r}&C${r}`, `${y.warehouse_name}${y.product_for_plan10}` as never);
    });
  [12, 34, 26, 8, 50].forEach((w, i) => (my.getColumn(i + 1).width = w));

  // ---------------------------------------------------------------- การทำข้อมูล
  const how = wb.addWorksheet('การทำข้อมูล');
  how.getCell('B3').value = '1.เปลี่ยนไฟล์ BSM020_BalanceSupply (ในระบบเว็บ: เมนู Import / Export › นำเข้า BSM020)';
  how.getCell('B6').value = '2.กรอกข้อมูล Supply รายวันในชีท Supply';
  how.getCell('B9').value = '3.Copy ข้อมูลในชีท BSM_020 ทั้งหมด นำไป Paste Value ในไฟล์ BSM020_BalanceSupply ที่ได้ดาวน์โหลดมา (หรือใช้ปุ่ม Export BSM020 ในระบบเว็บ)';
  how.getCell('B12').value = '4.อัพโหลด File เข้าสู่ โปรแกรม';
  how.getCell('B15').value = `ไฟล์นี้ส่งออกจากระบบ Input Balance Supply · ${a.factory.name} · ${weekLabel(a.week)} · ${new Date().toLocaleString('th-TH')}`;
  how.getCell('B15').font = { italic: true, color: { argb: 'FF808080' } };
  how.getColumn(2).width = 110;

  // ---------------------------------------------------------------- กรอก Supply
  const ks = wb.addWorksheet('กรอก Supply', { state: 'hidden' });
  ks.getCell('D1').value = 'Final Supply';
  ks.getCell('K1').value = 'แปรสภาพ';
  ks.getCell('R1').value = 'Buffer';
  const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  for (let b = 0; b < 3; b++)
    for (let d = 0; d < 7; d++) {
      const col = 4 + b * 7 + d;
      ks.getCell(2, col).value = utcDate(dates[d]);
      ks.getCell(2, col).numFmt = 'd/m/yyyy';
      ks.getCell(3, col).value = SHORT[d];
    }
  const blockField: DayField[] = ['finalSupply', 'transform', 'buffer'];
  const sumFor = (code: string, d: number, f: DayField): number => {
    let s = 0;
    for (const p of products)
      if (p.code === code) {
        const v = f === 'finalSupply' ? a.result.cells[p.code][d].finalSupply : Number(a.input.cells[p.code]?.[d]?.[f as 'transform' | 'buffer'] ?? 0);
        if (typeof v === 'number') s += v;
      }
    return s;
  };
  products.forEach((p, i) => {
    const r = 4 + i;
    ks.getCell(r, 1).value = p.plan8;
    ks.getCell(r, 2).value = p.plan10;
    ks.getCell(r, 3).value = p.code;
    for (let b = 0; b < 3; b++)
      for (let d = 0; d < 7; d++) {
        const src = dayCol(d, blockField[b]);
        ks.getCell(r, 4 + b * 7 + d).value = fx(`SUMIFS(Supply!$${src}$9:$${src}$${lastRow},Supply!$D$9:$D$${lastRow},'กรอก Supply'!C${r})`, sumFor(p.code, d, blockField[b]));
      }
  });
  const ksLast = 3 + products.length;
  ks.getColumn(3).width = 36;

  // ---------------------------------------------------------------- Supply
  const ws = wb.addWorksheet('Supply', { views: [{ state: 'frozen', xSplit: 4, ySplit: 8, topLeftCell: 'E9', activeCell: 'K9' }] });
  ws.properties.defaultRowHeight = 15.75;
  ws.getColumn(1).width = 2.5;
  [11.5, 11.5, 25.1, 9, 13.1, 11.5].forEach((w, i) => (ws.getColumn(2 + i).width = w));
  for (let d = 0; d < 7; d++) DAY_FIELDS.forEach((f, k) => (ws.getColumn(8 + d * 15 + k).width = DAY_WIDTHS[f]));
  [15.6, 15.6, 15.6, 15.6, 16.2, 26.4, 13.5, 25.5].forEach((h, i) => (ws.getRow(i + 1).height = h));

  const base = { name: FONT, size: 11 };
  ws.getCell('D2').value = 'โรงงาน';
  ws.getCell('E2').value = a.factory.nickname ?? a.factory.name;
  ws.getCell('E2').font = { ...base, bold: true };
  ws.getCell('E2').dataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: [`Master_Nickname!$B$2:$B$${nickFactories.length + 1}`],
  };

  const anchorRow = layout.rowOf.get(a.ctx.params.recommendAnchorProduct);
  for (let d = 0; d < 7; d++) {
    const c0 = 8 + d * 15;
    const col = (f: DayField) => dayCol(d, f);
    ws.getCell(2, c0).value = 'น้ำหนักซากหมู';
    ws.getCell(3, c0).value = 'ปริมาณหมูแนะนำ';
    ws.getCell(4, c0).value = 'ปริมาณหมูที่ใช้';
    const j2 = ws.getCell(`${col('supplyDefault')}2`);
    j2.value = numOrNull(a.input.days[d]?.carcassWeight);
    j2.fill = solid('FFFFFF00');
    j2.font = { ...base, bold: true };
    const j3 = ws.getCell(`${col('supplyDefault')}3`);
    j3.value = anchorRow ? fx(recommendedFormula(layout, a.ctx.params, d), a.result.days[d].recommendedPigs) : null;
    j3.numFmt = '0';
    j3.font = { ...base, bold: true };
    const j4 = ws.getCell(`${col('supplyDefault')}4`);
    j4.value = numOrNull(a.input.days[d]?.pigsUsed);
    j4.fill = solid('FFFFFF00');
    j4.font = { ...base, bold: true };
    // row 5: date (merged across the day block)
    ws.mergeCells(5, c0, 5, c0 + 14);
    const dc = ws.getCell(5, c0);
    dc.value = utcDate(dates[d]);
    dc.numFmt = 'd mmmm yyyy';
    dc.alignment = { horizontal: 'center' };
    dc.fill = d === 0 ? solid('FFFFFF00') : theme(2, -0.1);
    dc.font = { ...base, bold: true };
    // row 6: day name banner
    ws.mergeCells(6, c0, 6, c0 + 14);
    const bc = ws.getCell(6, c0);
    bc.value = DAY_NAMES_EN[d];
    bc.fill = DAY_FILLS[d];
    bc.alignment = { horizontal: 'center', vertical: 'middle' };
    bc.font = { ...base, bold: true, size: 14, color: d === 6 ? { argb: 'FFFFFFFF' } : undefined };
    // row 7 notes, row 8 titles
    ws.getCell(`${col('transform')}7`).value = 'เก็บทำเป็นหมูบด, ขาหน้า, มันแข็ง';
    ws.getCell(`${col('buffer')}7`).value = 'เก็บจ่ายวันต่อไป, ทำ FZ';
    for (const f of [col('transform'), col('buffer')]) ws.getCell(`${f}7`).font = { ...base, bold: true, size: 9 };
    DAY_FIELDS.forEach((f, k) => {
      const t = ws.getCell(8, c0 + k);
      t.value = DAY_TITLES[f];
      t.fill = f === 'finalSupply' ? theme(5) : theme(2, -0.1);
      t.font = { ...base, bold: f === 'finalSupply', color: f === 'finalSupply' ? { argb: 'FFFFFFFF' } : undefined };
      t.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      t.border = BORDER;
    });
  }
  // product header B6:G8
  const heads = ['Product For Plan 8', 'Product For Plan10', 'Product For Plan 10 Custom', '%Yield FG', 'Yield FG Adj', '%yield ตัดแต่ง'];
  heads.forEach((h, i) => {
    ws.mergeCells(6, 2 + i, 8, 2 + i);
    const c = ws.getCell(6, 2 + i);
    c.value = h;
    c.fill = i === 5 ? theme(8) : solid('FF002060');
    c.font = { ...base, bold: true, color: { argb: 'FFFFFFFF' } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BORDER;
  });
  ws.autoFilter = 'B8:E8';

  const sNotes = new Set(a.input.rules.map((r) => r.target));
  for (const p of products) {
    const r = layout.rowOf.get(p.code)!;
    const row = ws.getRow(r);
    const headFill = p.isHead ? (p.plan8 === 'Main Product' ? theme(5, 0.8) : theme(9, 0.8)) : undefined;
    row.getCell(2).value = p.plan8;
    row.getCell(3).value = p.plan10;
    row.getCell(4).value = p.code;
    for (const c of [2, 3, 4]) if (headFill) row.getCell(c).fill = headFill;
    if (p.isHead) {
      const yfg = a.ctx.yieldFg[p.code];
      // %Yield FG: the Template formula; a factory override is a constant, as in the factory files
      row.getCell(5).value = a.ctx.yieldOverridden[p.code] ? (yfg as number) : fx(yieldFormula(r), yfg);
      row.getCell(5).numFmt = '0%';
      if (p.yieldFgAdjOverride !== null) row.getCell(6).value = p.yieldFgAdjOverride;
      else {
        const j2 = numOrNull(a.input.days[0]?.carcassWeight) ?? 0;
        row.getCell(6).value = fx(yieldAdjFormula(r), isXlError(yfg) ? yfg : typeof yfg === 'number' ? yfg * j2 : 0);
      }
      row.getCell(6).numFmt = '0.00';
      row.getCell(7).value = a.ctx.trimYield[p.code] ?? null;
      row.getCell(7).numFmt = '0%';
    }
    for (let d = 0; d < 7; d++) {
      const res = a.result.cells[p.code][d] as unknown as Record<string, XlValue | null>;
      const inp = a.input.cells[p.code]?.[d];
      DAY_FIELDS.forEach((f, k) => {
        const cell = row.getCell(8 + d * 15 + k);
        cell.border = BORDER;
        cell.numFmt = NUM;
        const formula = dayFormula(layout, a.input.rules, p, d, f);
        if (formula) cell.value = fx(formula, res[f]);
        else if (f in (inp ?? {})) {
          const v = inp?.[f as keyof typeof inp];
          cell.value = v === null || v === undefined || v === '' ? null : f === 'remarkDemand' || f === 'remark' ? String(v) : Number(v);
        }
        const fill = INPUT_FILL[f] ?? (f === 'transform' && p.isHead ? headFill : f === 'afterTransform' && sNotes.has(p.code) ? theme(7, 0.8) : undefined);
        if (fill) cell.fill = fill;
      });
    }
    row.font = base;
    for (let c = 2; c <= 7; c++) row.getCell(c).border = BORDER;
  }

  // ---------------------------------------------------------------- Master Yield ตัดแต่ง
  const mt = wb.addWorksheet('Master Yield ตัดแต่ง', { state: 'hidden' });
  mt.addRow(['Plantcode', 'Plantname', '% ตัดแต่ง']);
  for (const f of a.factories) if (f.plant_code) mt.addRow([f.plant_code, f.warehouse_name, 1]);
  mt.getColumn(2).width = 38;

  // ---------------------------------------------------------------- BSM_020
  const bs = wb.addWorksheet('BSM_020');
  bs.addRow([...BSM020_COLUMNS]);
  bs.getRow(1).font = { bold: true };
  for (const k of [15, 17, 18]) bs.getCell(1, k).fill = solid('FFFFFF00');
  const computed = computeBsm020(
    a.bsm020.map((b) => ({ date: String(b.production_date).slice(0, 10), product: String(b.product_custom ?? '') })),
    products,
    dates,
    a.result,
    a.input.cells,
  );
  const kLast = ksLast;
  a.bsm020.forEach((b, i) => {
    const r = i + 2;
    const values = BSM020_FIELDS.map((f) => {
      const v = b[f];
      if (f === 'production_date') return v ? utcDate(String(v)) : null;
      if (v === null || v === undefined || v === '') return null;
      return typeof v === 'number' ? v : f === 'plant_code' || f === 'product_for_plan1' || f === 'product_group_id' || f === 'product_for_plan19' || f === 'product_custom' ? String(v) : isFinite(Number(v)) ? Number(v) : String(v);
    });
    bs.addRow(values);
    bs.getCell(r, 1).numFmt = 'mm-dd-yy';
    const m = (from: string, to: string) =>
      `IFERROR(INDEX('กรอก Supply'!$${from}$4:$${to}$${kLast},MATCH($F${r},'กรอก Supply'!$C$4:$C$${kLast},0),MATCH($A${r},'กรอก Supply'!$${from}$2:$${to}$2,0)),0)`;
    bs.getCell(r, 15).value = fx(m('C', 'J'), computed[i].supplyForDomestic);
    bs.getCell(r, 17).value = fx(m('K', 'Q'), computed[i].transform);
    bs.getCell(r, 18).value = fx(m('R', 'X'), computed[i].buffer);
  });
  [12, 12, 10, 24, 12, 38].forEach((w, i) => (bs.getColumn(i + 1).width = w));
  bs.views = [{ state: 'frozen', ySplit: 1 }];
  bs.autoFilter = { from: 'A1', to: `U${Math.max(1, a.bsm020.length + 1)}` };

  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 4, visibility: 'visible' }];
  // Excel recalculates everything when the file is opened (cached values are only a fallback).
  wb.calcProperties = { fullCalcOnLoad: true };
  return wb;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const factoryFileName = (factory: Factory, week: Week) =>
  `Template_Supply_${weekLabel(week).replace('/', '_')}_${(factory.nickname ?? factory.name).replace(/[\\/:*?"<>|]/g, '_')}.xlsx`;

export async function exportFactoryWorkbook(a: FactoryExportArgs) {
  const wb = await buildFactoryWorkbook(a);
  const buf = await wb.xlsx.writeBuffer();
  downloadBlob(buf, factoryFileName(a.factory, a.week), XLSX_MIME);
}

/** All factories: one Template workbook per factory in a ZIP + a combined summary workbook. */
export async function exportAllFactories(list: FactoryExportArgs[], week: Week, onProgress?: (done: number, total: number) => void) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  let n = 0;
  for (const a of list) {
    const wb = await buildFactoryWorkbook(a);
    zip.file(factoryFileName(a.factory, a.week), await wb.xlsx.writeBuffer());
    onProgress?.(++n, list.length);
  }
  const summary = await buildSummaryWorkbook(list, week);
  zip.file(`Supply_All_Factories_${weekLabel(week).replace('/', '_')}.xlsx`, await summary.xlsx.writeBuffer());
  const blob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(blob, `Supply_${weekLabel(week).replace('/', '_')}_${list.length}_factories.zip`, 'application/zip');
}

/** One sheet "Final Supply" (factory × product × day) and one with the 3 BSM020 columns per factory. */
export async function buildSummaryWorkbook(list: FactoryExportArgs[], week: Week): Promise<Workbook> {
  const ExcelJS = await excelJs();
  const wb = new ExcelJS.Workbook();
  const dates = weekDates(week.start_date);
  const ws = wb.addWorksheet('Final Supply', { views: [{ state: 'frozen', xSplit: 4, ySplit: 1 }] });
  ws.addRow(['Plant Code', 'Factory', 'Product For Plan10', 'Product For Plan 10 Custom', ...dates.map((d, i) => `${DAY_NAMES_EN[i]} ${d}`), 'รวม']);
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = solid('FF002060');
  for (const a of list)
    for (const p of a.input.products) {
      const vals = a.result.cells[p.code].map((c) => (typeof c.finalSupply === 'number' ? c.finalSupply : null));
      const r = ws.addRow([a.factory.plant_code ?? a.factory.code, a.factory.name, p.plan10, p.code, ...vals]);
      r.getCell(12).value = { formula: `SUM(E${r.number}:K${r.number})`, result: vals.reduce<number>((s, v) => s + (v ?? 0), 0) };
      for (let c = 5; c <= 12; c++) r.getCell(c).numFmt = NUM;
    }
  [12, 34, 22, 40].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.autoFilter = { from: 'A1', to: 'L1' };
  const st = wb.addWorksheet('Status');
  st.addRow(['Plant Code', 'Factory', 'Week', 'BSM020 rows']);
  st.getRow(1).font = { bold: true };
  for (const a of list) st.addRow([a.factory.plant_code ?? a.factory.code, a.factory.name, weekLabel(week), a.bsm020.length]);
  st.getColumn(2).width = 34;
  return wb;
}

/**
 * BSM020 file to upload into SMART SALES: the downloaded BSM020 rows with SUPPLY_FOR_DOMESTIC,
 * TRANSFORM and BUFFER replaced by the calculated values (step 3 of the Template manual
 * "Paste Value ในไฟล์ BSM020_BalanceSupply"). Same layout as the system's file: sheet "Export",
 * dates as text yyyy/MM/dd, Excel 97-2003 .xls.
 */
export async function exportBsm020File(rows: Bsm020DbRow[], computed: { supplyForDomestic: number; transform: number; buffer: number }[], fileName: string) {
  const XLSX = await import('xlsx');
  const aoa: (string | number | null)[][] = [[...BSM020_COLUMNS]];
  rows.forEach((b, i) => {
    aoa.push(
      BSM020_FIELDS.map((f) => {
        if (f === 'supply_for_domestic') return round(computed[i].supplyForDomestic);
        if (f === 'transform') return round(computed[i].transform);
        if (f === 'buffer') return round(computed[i].buffer);
        const v = b[f];
        if (f === 'production_date') return v ? String(v).slice(0, 10).replace(/-/g, '/') : null;
        if (v === null || v === undefined || v === '') return null;
        return typeof v === 'number' ? v : String(v);
      }),
    );
  });
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Export');
  const out = XLSX.write(wb, { bookType: fileName.endsWith('.xlsx') ? 'xlsx' : 'biff8', type: 'array' });
  downloadBlob(out, fileName, fileName.endsWith('.xlsx') ? XLSX_MIME : 'application/vnd.ms-excel');
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;
