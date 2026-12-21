/**
 * Export / import round trip on a real factory workbook (รชล.นายายอาม WK52):
 *  - the exported Supply sheet carries the Template's formulas with the engine's values cached,
 *  - BSM_020 O/Q/R carry the Template formulas and the values Excel calculated,
 *  - importing the exported file gives back exactly the inputs that were exported.
 */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { fixtureToInput, load } from '../../engine/__fixtures__/fixtureInput';
import type { FactoryCalcContext } from '../../engine/build';
import { calculate } from '../../engine/calc';
import { DAY_FIELDS, dayCol, sheetLayout } from '../../engine/excelFormulas';
import { isXlError } from '../../engine/xl';
import type { Bsm020DbRow } from '../../data/api';
import type { Factory, Week } from '../../types/db';
import { buildFactoryWorkbook } from './exporter';
import { parseBsm020, parseTemplateWorkbook } from './importer';

const fx = load('nayayarm');
const { input, products } = fixtureToInput(fx);
const result = calculate(input);
const factory: Factory = {
  id: 7, code: 'OPRCDH221', plant_code: 'OPRCDH221', name: 'รชล.นายายอาม', warehouse_name: 'CPFT-EA-ขาย-รชล.นายายอาม',
  nickname: fx.nickname, region_code: 'ตะวันออก', in_scope: true, status: 'active',
};
const week: Week = { id: 1, iso_year: 2026, week_no: 52, start_date: fx.mondayDate, end_date: '2026-12-27', status: 'open', deadline: null, note: null, closed_at: null };
const ctx: FactoryCalcContext = {
  products, yieldFg: input.yieldFg, trimYield: input.trimYield, yieldFgAdj: {}, yieldOverridden: {}, rules: input.rules, params: input.params,
};
const bsm020: Bsm020DbRow[] = fx.bsm020.map((b: { date: string; plantCode: string; groupId: string; product: string; fcDomestic: number; orderBaseline: number }, i: number) => ({
  row_no: i + 1, production_date: b.date, plant_code: b.plantCode, product_for_plan1: 'Pork', product_group_id: b.groupId, product_for_plan19: null,
  product_custom: b.product, demand_fpp: null, demand_export: null, demand_in_group: null, demand_kfc: null, supply_for_export: null,
  fc_domestic: b.fcDomestic, sku_sp_adj_demand: 0, sku_sp_adj_supply: 0, supply_for_domestic: null, order_baseline: b.orderBaseline,
  transform: null, buffer: null, min_req: 0, supply_add: null, total_supply: null,
}));
const yields = fx.yieldMaster.map((y: { warehouse: string; product10: string; yieldPct: number }) => ({ warehouse_name: y.warehouse, product_for_plan10: y.product10, yield_pct: y.yieldPct, status: 'active' }));

async function exported() {
  const wb = await buildFactoryWorkbook({ week, factory, factories: [factory], ctx, input, result, bsm020, yields });
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf as ArrayBuffer);
  return { buf, back };
}
const norm = (f: string) => f.replace(/^=/, '').replace(/\$/g, '').replace(/_xlfn\./g, '').replace(/Supply!/g, '');
const res = (v: unknown) => (v as ExcelJS.CellFormulaValue).result ?? 0; // ExcelJS leaves a cached 0 out

describe('Excel export (Template structure)', () => {
  it('has the Template sheets in order, hidden like the Template', async () => {
    const { back } = await exported();
    expect(back.worksheets.map((w) => `${w.name}:${w.state}`)).toEqual([
      'Master_Nickname:hidden', 'Master_Warehouse_Yield:hidden', 'การทำข้อมูล:visible', 'กรอก Supply:hidden', 'Supply:visible', 'Master Yield ตัดแต่ง:hidden', 'BSM_020:visible',
    ]);
  });

  it('Supply formulas equal the factory workbook and cached values equal the engine (= Excel)', async () => {
    const { back } = await exported();
    const ws = back.getWorksheet('Supply')!;
    const layout = sheetLayout(products);
    let checked = 0;
    fx.rows.forEach((row: { key: string; days: { formula: Record<string, string>; expected: Record<string, number | null> }[] }, i: number) => {
      const r = layout.rowOf.get(products[i].code)!;
      expect(ws.getCell(`D${r}`).value).toBe(row.key);
      row.days.forEach((d, di) => {
        for (const [field, f] of Object.entries(d.formula)) {
          const v = ws.getCell(`${dayCol(di, field as never)}${r}`).value as ExcelJS.CellFormulaValue;
          expect(norm(v.formula), `${field} r${r} d${di}`).toBe(norm(f));
          checked++;
        }
        for (const field of DAY_FIELDS) {
          const cell = ws.getCell(`${dayCol(di, field)}${r}`).value as ExcelJS.CellFormulaValue | number | null;
          if (cell && typeof cell === 'object' && 'formula' in cell) {
            const eng = (result.cells[products[i].code][di] as unknown as Record<string, unknown>)[field];
            if (typeof eng === 'number') expect(res(cell)).toBeCloseTo(eng, 6);
            else if (isXlError(eng as never)) expect(cell.result).toEqual({ error: (eng as { error: string }).error });
          }
        }
      });
    });
    expect(checked).toBe(73 * 7 * 3);
    expect(ws.getCell('E2').value).toBe(fx.nickname);
    expect(ws.getCell('J2').value).toBeCloseTo(fx.days[0].carcassWeight, 9);
    expect((ws.getCell('J3').value as ExcelJS.CellFormulaValue).formula).toBe('(M9-L9+0.65*(M28-H28))/$E$9/J2');
    expect((ws.getCell('J3').value as ExcelJS.CellFormulaValue).result).toBeCloseTo(fx.days[0].expectedRecommended, 6);
    expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 4, ySplit: 8 });
    expect(ws.getCell('E2').dataValidation?.type).toBe('list');
  });

  it('BSM_020 O/Q/R formulas are the corrected Template formulas with Excel values cached', async () => {
    const { back } = await exported();
    const ws = back.getWorksheet('BSM_020')!;
    expect((ws.getCell('O2').value as ExcelJS.CellFormulaValue).formula).toBe(
      "IFERROR(INDEX('กรอก Supply'!$C$4:$J$76,MATCH($F2,'กรอก Supply'!$C$4:$C$76,0),MATCH($A2,'กรอก Supply'!$C$2:$J$2,0)),0)",
    );
    expect((ws.getCell('Q2').value as ExcelJS.CellFormulaValue).formula).toBe(
      "IFERROR(INDEX('กรอก Supply'!$K$4:$Q$76,MATCH($F2,'กรอก Supply'!$C$4:$C$76,0),MATCH($A2,'กรอก Supply'!$K$2:$Q$2,0)),0)",
    );
    fx.bsm020.forEach((b: { expected: { supplyForDomestic: number; transform: number; buffer: number } }, i: number) => {
      expect(res(ws.getCell(i + 2, 15).value)).toBeCloseTo(b.expected.supplyForDomestic, 6);
      expect(res(ws.getCell(i + 2, 17).value)).toBeCloseTo(b.expected.transform, 6);
      expect(res(ws.getCell(i + 2, 18).value)).toBeCloseTo(b.expected.buffer, 6);
    });
  });

  it('round trip: importing the export returns the same inputs and BSM020 rows, without errors', async () => {
    const { buf } = await exported();
    const file = new File([buf as ArrayBuffer], 'export.xlsx');
    const tpl = await parseTemplateWorkbook(file, { week, factories: [factory], products, selectedFactory: undefined });
    expect(tpl.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(tpl.factory?.id).toBe(factory.id);
    for (const p of products) expect(tpl.cells[p.code], p.code).toEqual(input.cells[p.code]);
    expect(tpl.days).toEqual(input.days);
    const bsm = await parseBsm020(file, { week, factory, products, knownCodes: new Set(products.map((p) => p.code.toLowerCase())) });
    expect(bsm.sheet).toBe('BSM_020');
    expect(bsm.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(bsm.rows.length).toBe(bsm020.length);
    expect(bsm.rows.map((r) => [r.production_date, r.product_custom, r.fc_domestic])).toEqual(bsm020.map((r) => [r.production_date, r.product_custom, r.fc_domestic]));
  });

  it('imports the original factory .xlsm the same way as the engine fixture', async () => {
    const { readFileSync, existsSync } = await import('node:fs');
    const path = '../1. INput to Create/Template_Supply_Wk_52_นายายอาม.xlsm';
    if (!existsSync(path)) return; // source files are not committed
    const file = new File([readFileSync(path)], 'nayayarm.xlsm');
    const tpl = await parseTemplateWorkbook(file, { week, factories: [factory], products, selectedFactory: undefined });
    expect(tpl.issues.filter((i) => i.severity === 'error')).toEqual([]);
    for (const p of products) expect(tpl.cells[p.code], p.code).toEqual(input.cells[p.code]);
  });
});
