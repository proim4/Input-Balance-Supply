import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import SpreadsheetGrid, { type CellChange, type SheetCell, type SheetColumn } from '../components/grid/SpreadsheetGrid';
import { displayStatus, Spinner, StatusBadge, useConfirm, useToast, ValidationBadge } from '../components/ui';
import { useWeekFactoryParams, WeekSelect } from '../components/WeekFactoryBar';
import { loadSettingsFor, loadWeeklyBundle, loadYieldsFor, saveWeeklyInput, submitWeeklyInput } from '../data/api';
import { computeBsm020 } from '../engine/bsm020';
import { buildEngineInput, cellsFromDb, daysFromDb, demandFromBsm, factoryContext, inputToDbCell } from '../engine/build';
import { calculate } from '../engine/calc';
import { DAY_FIELD_TITLES, DAY_FIELDS, type DayField, dayFormula, recommendedFormula, sheetLayout, yieldAdjFormula, yieldFormula } from '../engine/excelFormulas';
import { type CellInput, DAY_NAMES_EN, type DayHeader, type TemplateProduct, TEXT_INPUT_FIELDS } from '../engine/types';
import { countBySeverity, type Issue, validateWeek } from '../engine/validate';
import { formatXl, isXlError, type XlValue } from '../engine/xl';
import { useMasters } from '../hooks/useData';
import { errorMessage } from '../lib/supabase';
import { formatDateTime, formatDdMm, weekDates, weekLabel } from '../lib/week';
import { exportBsm020File, exportFactoryWorkbook } from '../lib/excel/exporter';

const INPUT_FIELDS = new Set<DayField>(['changeAmount', 'supplyAdd', 'demandAdd', 'remarkDemand', 'transform', 'buffer', 'remark']);
const FIELD_WIDTH: Partial<Record<DayField, number>> = { remarkDemand: 110, remark: 110, transform: 90, afterTransform: 90, changeAmount: 84, orderBaseline: 80 };
const YELLOW = '#F1FC0F';
const COLORS: Partial<Record<DayField, string>> = { changeAmount: YELLOW, buffer: YELLOW, supplyAdd: '#DDEBF7', demandAdd: '#E2EFDA' };

type Change = { kind: 'cell'; code: string; d: number; field: keyof CellInput; before: unknown; after: unknown } | { kind: 'day'; d: number; field: keyof DayHeader; before: unknown; after: unknown };

/** Parse what a user typed / pasted into a numeric cell ("1,234", "(12)", "-" are accepted like Excel text). */
export function parseNumberInput(v: string | null): { ok: boolean; value: number | null } {
  if (v === null) return { ok: true, value: null };
  let t = v.trim().replace(/,/g, '').replace(/\s/g, '');
  if (t === '') return { ok: true, value: null };
  if (t === '-') return { ok: true, value: 0 };
  let neg = false;
  if (/^\(.*\)$/.test(t)) {
    neg = true;
    t = t.slice(1, -1);
  }
  const n = Number(t);
  if (!Number.isFinite(n)) return { ok: false, value: null };
  return { ok: true, value: neg ? -n : n };
}

export default function InputSupply() {
  const { week, factory, factories } = useWeekFactoryParams();
  const { data: masters } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();

  const bundleQ = useQuery({
    queryKey: ['weekly', week?.id, factory?.id],
    queryFn: () => loadWeeklyBundle(week!.id, factory!.id),
    enabled: !!week && !!factory,
    staleTime: Infinity,
  });
  const ctxQ = useQuery({
    queryKey: ['factory-ctx', factory?.id],
    enabled: !!factory && !!masters,
    queryFn: async () => {
      const [yields, settings] = await Promise.all([loadYieldsFor([factory!.warehouse_name]), loadSettingsFor([factory!.id])]);
      return factoryContext(factory!, masters!.products, yields, settings, masters!.rules, masters!.params);
    },
  });

  const ctx = ctxQ.data;
  const bundle = bundleQ.data;
  const dates = useMemo(() => (week ? weekDates(week.start_date) : []), [week]);

  // ------------------------------------------------------------------ local editable state
  const [days, setDays] = useState<DayHeader[]>([]);
  const [cells, setCells] = useState<Record<string, CellInput[]>>({});
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<string>('not_started');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error' | 'conflict'>('idle');
  const [saveError, setSaveError] = useState('');
  const [undo, setUndo] = useState<Change[][]>([]);
  const [redo, setRedo] = useState<Change[][]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const loadedKey = useRef('');

  useEffect(() => {
    if (!bundle || !ctx) return;
    const key = `${bundle.input.id}:${bundle.input.version}:${bundleQ.dataUpdatedAt}`;
    if (loadedKey.current === key) return;
    loadedKey.current = key;
    setDays(daysFromDb(bundle.days));
    setCells(cellsFromDb(ctx.products, bundle.cells));
    setVersion(bundle.input.version);
    setStatus(bundle.input.status);
    setUpdatedAt(bundle.input.updated_at);
    setDirty(new Set());
    setUndo([]);
    setRedo([]);
    setSaveState('idle');
    setDataVersion((v) => v + 1);
  }, [bundle, ctx, bundleQ.dataUpdatedAt]);

  const readOnly = !bundle?.canEdit || saveState === 'conflict';
  const demand = useMemo(() => demandFromBsm(bundle?.bsm020 ?? []), [bundle]);
  const engineInput = useMemo(
    () => (ctx && days.length ? buildEngineInput(ctx, dates, days, cells, demand) : null),
    [ctx, dates, days, cells, demand],
  );
  const result = useMemo(() => (engineInput ? calculate(engineInput) : null), [engineInput]);
  const issues = useMemo<Issue[]>(
    () => (engineInput && result ? validateWeek(engineInput, result, { hasDemandData: (bundle?.bsm020.length ?? 0) > 0 }) : []),
    [engineInput, result, bundle],
  );
  const counts = countBySeverity(issues);
  const layout = useMemo(() => (ctx ? sheetLayout(ctx.products) : null), [ctx]);

  // ------------------------------------------------------------------ view options (filter / sort / day)
  const [dayView, setDayView] = useState<'all' | number>('all');
  const [plan8Filter, setPlan8Filter] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [textFilter, setTextFilter] = useState('');
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [showIssues, setShowIssues] = useState(false);

  const visibleDays = useMemo(() => (dayView === 'all' ? [0, 1, 2, 3, 4, 5, 6] : [dayView]), [dayView]);

  const columns = useMemo<SheetColumn[]>(() => {
    const navy: CSSProperties = { background: '#002060', color: '#fff' };
    const cols: SheetColumn[] = [
      { key: 'plan8', title: 'Product For Plan 8', width: 92, frozen: true, sortable: true, headerStyle: navy },
      { key: 'plan10', title: 'Product For Plan10', width: 118, frozen: true, sortable: true, headerStyle: navy },
      { key: 'code', title: 'Product For Plan 10 Custom', width: 220, frozen: true, sortable: true, headerStyle: navy },
      { key: 'yieldFg', title: '%Yield FG', width: 62, frozen: true, sortable: true, headerStyle: navy },
      { key: 'yieldAdj', title: 'Yield FG Adj', width: 62, frozen: true, headerStyle: navy },
      { key: 'trim', title: '%yield ตัดแต่ง', width: 62, frozen: true, headerStyle: { background: '#C55A9E', color: '#fff' } },
    ];
    for (const d of visibleDays) {
      for (const f of DAY_FIELDS) {
        cols.push({
          key: `${d}:${f}`,
          title: DAY_FIELD_TITLES[f],
          width: FIELD_WIDTH[f] ?? 76,
          group: `${DAY_NAMES_EN[d]} · ${dates[d] ? formatDdMm(dates[d]) : ''}`,
          groupStyle: d === 6 ? { background: '#DE1B1B', color: '#fff' } : { background: '#FFC000' },
          sortable: !INPUT_FIELDS.has(f) || !TEXT_INPUT_FIELDS.includes(f as never),
          headerStyle: f === 'finalSupply' ? { background: '#ED7D31', color: '#fff' } : undefined,
        });
      }
    }
    return cols;
  }, [visibleDays, dates]);

  const transformSources = useMemo(() => new Set(ctx?.rules.map((r) => r.source)), [ctx]);
  const transformTargets = useMemo(() => new Set(ctx?.rules.map((r) => r.target)), [ctx]);

  const rowProducts = useMemo<TemplateProduct[]>(() => {
    if (!ctx) return [];
    let list = ctx.products.filter(
      (p) =>
        (!plan8Filter || p.plan8 === plan8Filter) &&
        (!groupFilter || p.plan10 === groupFilter) &&
        (!textFilter || p.code.toLowerCase().includes(textFilter.toLowerCase())) &&
        (!onlyFilled || (cells[p.code] ?? []).some((c) => Object.values(c).some((v) => v !== null && v !== ''))),
    );
    if (sort && result) {
      const val = (p: TemplateProduct): string | number => {
        if (sort.key === 'plan8') return p.plan8 ?? '';
        if (sort.key === 'plan10') return p.plan10;
        if (sort.key === 'code') return p.code;
        if (sort.key === 'yieldFg') {
          const y = ctx.yieldFg[p.code];
          return typeof y === 'number' ? y : -Infinity;
        }
        const [d, f] = sort.key.split(':');
        const r = result.cells[p.code]?.[Number(d)];
        const c = cells[p.code]?.[Number(d)];
        const v = (r as unknown as Record<string, XlValue | null>)?.[f] ?? (c as unknown as Record<string, unknown>)?.[f];
        return typeof v === 'number' ? v : typeof v === 'string' ? v : -Infinity;
      };
      list = [...list].sort((a, b) => {
        const x = val(a);
        const y = val(b);
        const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'th');
        return sort.dir === 'asc' ? cmp : -cmp;
      });
    }
    return list;
  }, [ctx, plan8Filter, groupFilter, textFilter, onlyFilled, sort, result, cells]);

  const PARAM_ROWS = 3;
  const rowCount = PARAM_ROWS + rowProducts.length;

  // ------------------------------------------------------------------ cell model
  const getCell = useCallback(
    (row: number, col: number): SheetCell => {
      const column = columns[col];
      const empty: SheetCell = { raw: null, display: '', editable: false };
      if (!ctx || !result || !layout) return empty;
      if (row < PARAM_ROWS) {
        if (column.key === 'code' && row === 0) return { ...empty, display: 'โรงงาน', style: { textAlign: 'right', fontWeight: 600 } };
        if (column.key === 'yieldFg' && row === 0) return { ...empty, raw: factory?.nickname ?? '', display: factory?.nickname ?? factory?.name ?? '', style: { fontWeight: 600 } };
        const [ds, f] = column.key.split(':');
        if (f === undefined) return empty;
        const d = Number(ds);
        if (f === 'supply') return { ...empty, display: ['น้ำหนักซากหมู', 'ปริมาณหมูแนะนำ', 'ปริมาณหมูที่ใช้'][row], style: { fontSize: 11 } };
        if (f === 'supplyDefault') {
          if (row === 1) {
            const v = result.days[d].recommendedPigs;
            return { raw: isXlError(v) ? v.error : v, display: formatXl(v), editable: false, numeric: true, formula: recommendedFormula(layout, ctx.params, d), className: isXlError(v) ? 'err' : undefined };
          }
          const field = row === 0 ? 'carcassWeight' : 'pigsUsed';
          const v = days[d]?.[field];
          return {
            raw: (v as number | null) ?? null,
            display: v === null || v === undefined ? '' : String(v),
            editable: !readOnly,
            numeric: true,
            style: { background: '#FFFF00' },
            className: dirty.has(`day|${d}|${field}`) ? 'dirty' : undefined,
          };
        }
        return empty;
      }
      const p = rowProducts[row - PARAM_ROWS];
      const r = layout.rowOf.get(p.code)!;
      const headBg = p.isHead ? (p.plan8 === 'Main Product' ? '#FCE4D6' : '#F8DCEB') : undefined;
      switch (column.key) {
        case 'plan8':
          return { ...empty, raw: p.plan8, display: p.plan8 ?? '', style: { background: headBg } };
        case 'plan10':
          return { ...empty, raw: p.plan10, display: p.plan10, style: { background: headBg } };
        case 'code':
          return { ...empty, raw: p.code, display: p.code, style: { background: headBg } };
        case 'yieldFg': {
          if (!p.isHead) return empty;
          const y = ctx.yieldFg[p.code];
          const s = engineInput?.yieldFg[p.code];
          return {
            raw: isXlError(y) ? y.error : (y as number | null),
            display: isXlError(y) ? y.error : y === null || y === undefined ? '' : String(+Number(y).toFixed(6)),
            editable: false,
            numeric: true,
            formula: s !== undefined && typeof s === 'number' && !isXlError(s) ? yieldFormula(r) : null,
            className: isXlError(y) ? 'err' : undefined,
            title: 'แก้ไขได้ที่ Master Management › %Yield FG / Factory Product Settings',
          };
        }
        case 'yieldAdj': {
          if (!p.isHead) return empty;
          if (p.yieldFgAdjOverride !== null) return { ...empty, raw: p.yieldFgAdjOverride, display: String(p.yieldFgAdjOverride), numeric: true };
          const y = ctx.yieldFg[p.code];
          const j2 = days[0]?.carcassWeight;
          const v = isXlError(y) ? y : typeof y === 'number' ? y * (typeof j2 === 'number' ? j2 : 0) : 0;
          return { ...empty, raw: isXlError(v) ? v.error : v, display: isXlError(v) ? v.error : String(+v.toFixed(3)), numeric: true, formula: yieldAdjFormula(r) };
        }
        case 'trim': {
          if (!p.isHead) return empty;
          const t = ctx.trimYield[p.code];
          return { ...empty, raw: t, display: t === null || t === undefined ? '' : `${Math.round(Number(t) * 100)}%`, numeric: true, title: 'แก้ไขได้ที่ Master Management › Factory Product Settings' };
        }
      }
      const [ds, fs] = column.key.split(':');
      const d = Number(ds);
      const f = fs as DayField;
      if (INPUT_FIELDS.has(f)) {
        const v = cells[p.code]?.[d]?.[f as keyof CellInput];
        let bg = COLORS[f];
        if (f === 'transform' && transformSources.has(p.code)) bg = '#FCE4D6';
        const isText = f === 'remarkDemand' || f === 'remark';
        return {
          raw: (v as string | number | null) ?? null,
          display: v === null || v === undefined ? '' : isText ? String(v) : formatXl(Number(v)),
          editable: !readOnly,
          numeric: !isText,
          style: bg ? { background: bg } : undefined,
          className: dirty.has(`cell|${p.code}|${d}`) ? 'dirty' : undefined,
        };
      }
      const res = result.cells[p.code]?.[d];
      const v = res ? ((res as unknown as Record<string, XlValue | null>)[f] ?? null) : null;
      const formula = dayFormula(layout, ctx.rules, p, d, f);
      const isNeg = typeof v === 'number' && v < -0.5 && (f === 'supplyMinusFc' || f === 'finalSupply');
      return {
        raw: v === null ? null : isXlError(v) ? v.error : v,
        display: v === null ? '' : formatXl(v),
        editable: false,
        numeric: true,
        formula,
        className: [isXlError(v) ? 'err' : '', isNeg ? 'neg' : ''].join(' '),
        style:
          f === 'finalSupply'
            ? { fontWeight: 600, background: '#FFF7ED' }
            : f === 'afterTransform' && transformTargets.has(p.code)
              ? { background: '#DDEBF7' }
              : undefined,
      };
    },
    // dataVersion forces a new function when local data changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, ctx, result, layout, rowProducts, days, cells, readOnly, dirty, factory, engineInput, transformSources, transformTargets, dataVersion],
  );

  // ------------------------------------------------------------------ applying edits
  const applyChanges = useCallback((batch: Change[], dir: 'do' | 'undo') => {
    setCells((prev) => {
      let next = prev;
      for (const ch of batch) {
        if (ch.kind !== 'cell') continue;
        if (next === prev) next = { ...prev };
        const arr = [...(next[ch.code] ?? [])];
        arr[ch.d] = { ...arr[ch.d], [ch.field]: dir === 'do' ? ch.after : ch.before };
        next[ch.code] = arr;
      }
      return next;
    });
    setDays((prev) => {
      let next = prev;
      for (const ch of batch) {
        if (ch.kind !== 'day') continue;
        if (next === prev) next = [...prev];
        next[ch.d] = { ...next[ch.d], [ch.field]: dir === 'do' ? ch.after : ch.before };
      }
      return next;
    });
    setDirty((prev) => {
      const n = new Set(prev);
      for (const ch of batch) n.add(ch.kind === 'cell' ? `cell|${ch.code}|${ch.d}` : `day|${ch.d}|${ch.field}`);
      return n;
    });
    setDataVersion((v) => v + 1);
    setSaveState('idle');
  }, []);

  const onGridChange = useCallback(
    (changes: CellChange[]) => {
      const batch: Change[] = [];
      let rejected = 0;
      for (const ch of changes) {
        const column = columns[ch.col];
        if (ch.row < PARAM_ROWS) {
          const [ds, f] = column.key.split(':');
          if (f !== 'supplyDefault' || ch.row === 1) continue;
          const parsed = parseNumberInput(ch.value);
          if (!parsed.ok || (parsed.value !== null && parsed.value < 0)) {
            rejected++;
            continue;
          }
          const field = ch.row === 0 ? 'carcassWeight' : 'pigsUsed';
          const d = Number(ds);
          batch.push({ kind: 'day', d, field, before: days[d]?.[field] ?? null, after: parsed.value });
          continue;
        }
        const p = rowProducts[ch.row - PARAM_ROWS];
        const [ds, fs] = column.key.split(':');
        const f = fs as keyof CellInput;
        if (!INPUT_FIELDS.has(fs as DayField)) continue;
        const d = Number(ds);
        let after: string | number | null;
        if (f === 'remarkDemand' || f === 'remark') after = ch.value;
        else {
          const parsed = parseNumberInput(ch.value);
          if (!parsed.ok) {
            rejected++;
            continue;
          }
          after = parsed.value;
        }
        const before = cells[p.code]?.[d]?.[f] ?? null;
        if (before === after) continue;
        batch.push({ kind: 'cell', code: p.code, d, field: f, before, after });
      }
      if (rejected) toast('warning', `ไม่รับค่า ${rejected} เซลล์ — ต้องเป็นตัวเลข (น้ำหนักซาก/จำนวนหมูต้องไม่ติดลบ)`);
      if (!batch.length) return;
      applyChanges(batch, 'do');
      setUndo((u) => [...u.slice(-199), batch]);
      setRedo([]);
    },
    [columns, rowProducts, cells, days, applyChanges, toast],
  );

  const doUndo = useCallback(() => {
    const last = undo[undo.length - 1];
    if (!last || readOnly) return;
    applyChanges(last, 'undo');
    setUndo((u) => u.slice(0, -1));
    setRedo((r) => [...r, last]);
  }, [undo, applyChanges, readOnly]);
  const doRedo = useCallback(() => {
    const last = redo[redo.length - 1];
    if (!last || readOnly) return;
    applyChanges(last, 'do');
    setRedo((r) => r.slice(0, -1));
    setUndo((u) => [...u, last]);
  }, [redo, applyChanges, readOnly]);

  // ------------------------------------------------------------------ autosave
  const saving = useRef(false);
  const save = useCallback(async (): Promise<boolean> => {
    if (!bundle || saving.current || dirty.size === 0) return dirty.size === 0;
    saving.current = true;
    setSaveState('saving');
    const sent = new Set(dirty);
    const dayRows = [...new Set([...sent].filter((k) => k.startsWith('day|')).map((k) => Number(k.split('|')[1])))].map((d) => ({
      day_idx: d,
      carcass_weight: (days[d]?.carcassWeight as number | null) ?? null,
      pigs_used: (days[d]?.pigsUsed as number | null) ?? null,
    }));
    const cellRows = [...sent]
      .filter((k) => k.startsWith('cell|'))
      .map((k) => {
        const [, code, ds] = k.split('|');
        return inputToDbCell(code, Number(ds), cells[code][Number(ds)]);
      });
    try {
      const res = await saveWeeklyInput(bundle.input.id, version, dayRows, cellRows, counts.error, counts.warning);
      setVersion(res.version);
      setStatus(res.status);
      setUpdatedAt(res.updated_at);
      setDirty((prev) => {
        const n = new Set(prev);
        for (const k of sent) n.delete(k);
        return n;
      });
      setSaveState('saved');
      setDataVersion((v) => v + 1);
      void qc.invalidateQueries({ queryKey: ['week-status'] });
      return true;
    } catch (e) {
      const msg = errorMessage(e);
      if (msg.includes('CONFLICT')) {
        setSaveState('conflict');
        setSaveError(msg);
      } else {
        setSaveState('error');
        setSaveError(msg);
        toast('error', `บันทึกไม่สำเร็จ: ${msg}`);
      }
      return false;
    } finally {
      saving.current = false;
    }
  }, [bundle, dirty, days, cells, version, counts.error, counts.warning, qc, toast]);

  useEffect(() => {
    if (!dirty.size || readOnly || saveState === 'error' || saveState === 'saving') return;
    const t = setTimeout(() => void save(), 1500);
    return () => clearTimeout(t);
  }, [dirty, readOnly, save, saveState]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty.size) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  // ------------------------------------------------------------------ submit / export
  const submit = async () => {
    if (!bundle || !result || !engineInput) return;
    if (counts.error) {
      setShowIssues(true);
      toast('error', `ยังมี Error ${counts.error} รายการ — แก้ไขก่อนส่งข้อมูล`);
      return;
    }
    const ok = await confirm({
      title: 'ส่งข้อมูล Supply',
      message: (
        <>
          ยืนยันส่งข้อมูล {factory?.name} {week && weekLabel(week)}
          {counts.warning > 0 && <div className="mt-2 text-amber-700">มีคำเตือน {counts.warning} รายการ (ส่งได้)</div>}
        </>
      ),
      confirmText: 'ส่งข้อมูล',
    });
    if (!ok) return;
    if (dirty.size && !(await save())) return;
    try {
      const snapshot = Object.fromEntries(
        engineInput.products.map((p) => [p.code, result.cells[p.code].map((c) => (typeof c.finalSupply === 'number' ? Math.round(c.finalSupply * 1000) / 1000 : null))]),
      );
      const res = await submitWeeklyInput(bundle.input.id, version, { finalSupply: snapshot }, issues, 0, counts.warning);
      setVersion(res.version);
      setStatus(res.status);
      setUpdatedAt(res.updated_at);
      toast('success', 'ส่งข้อมูลเรียบร้อย');
      void qc.invalidateQueries({ queryKey: ['week-status'] });
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const doExport = async (kind: 'template' | 'bsm') => {
    if (!bundle || !result || !engineInput || !ctx || !week || !factory || !masters) return;
    try {
      const yields = await loadYieldsFor(masters.factories.map((f) => f.warehouse_name));
      if (kind === 'template')
        await exportFactoryWorkbook({ week, factory, factories: masters.factories, ctx, input: engineInput, result, bsm020: bundle.bsm020, yields });
      else {
        const computed = computeBsm020(
          bundle.bsm020.map((b) => ({ date: String(b.production_date).slice(0, 10), product: String(b.product_custom) })),
          engineInput.products,
          dates,
          result,
          engineInput.cells,
        );
        exportBsm020File(bundle.bsm020, computed, `BSM020_BalanceSupply_${factory.plant_code ?? factory.code}_${weekLabel(week).replace('/', '_')}.xls`);
      }
    } catch (e) {
      toast('error', `Export ไม่สำเร็จ: ${errorMessage(e)}`);
    }
  };

  // ------------------------------------------------------------------ render
  if (!week)
    return (
      <div className="card p-8 text-center text-slate-600">
        ยังไม่มีรอบการกรอก — <Link className="text-brand-600 underline" to="/settings">สร้างรอบการกรอก</Link>
      </div>
    );

  const statusKey = displayStatus(status as never, counts.error ? 'error' : null, counts.error);
  const lockReason = !bundle?.canEdit ? (week.status === 'closed' ? 'รอบการกรอกปิดแล้ว (Lock) — แก้ไขได้เมื่อ Admin เปิดสิทธิ์แก้ไขย้อนหลัง' : 'คุณไม่มีสิทธิ์แก้ไขข้อมูลโรงงานนี้') : null;
  const groupsList = ctx ? [...new Set(ctx.products.map((p) => p.plan10))] : [];

  return (
    <div className="-m-5 flex h-[calc(100%+2.5rem)] flex-col">
      {/* header section */}
      <div className="border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="mr-2 text-lg font-semibold">Input Balance Supply</h1>
          <WeekSelect withFactory />
          <div className="ml-auto flex items-center gap-2">
            <SaveIndicator state={saveState} dirty={dirty.size} error={saveError} />
            <button className="btn-secondary" onClick={doUndo} disabled={!undo.length || readOnly} title="Ctrl+Z">
              ↶
            </button>
            <button className="btn-secondary" onClick={doRedo} disabled={!redo.length || readOnly} title="Ctrl+Y">
              ↷
            </button>
            <button className="btn-secondary" onClick={() => void save()} disabled={!dirty.size || readOnly}>
              บันทึก
            </button>
            <button className="btn-secondary" onClick={() => void doExport('template')} disabled={!result}>
              Export Excel
            </button>
            <button className="btn-secondary" onClick={() => void doExport('bsm')} disabled={!result || !bundle?.bsm020.length} title="ไฟล์ BSM020 พร้อมอัปโหลดเข้าโปรแกรม SMART SALES">
              Export BSM020
            </button>
            <button className="btn-primary" onClick={() => void submit()} disabled={readOnly || !result}>
              ส่งข้อมูล (Submit)
            </button>
          </div>
        </div>
        {factory && bundle && (
          <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-600">
            <span>
              Week No. <b>{week.week_no}</b>
            </span>
            <span>
              Year <b>{week.iso_year}</b>
            </span>
            <span>
              Factory Code <b className="font-mono">{factory.plant_code ?? factory.code}</b>
            </span>
            <span>
              Factory Name <b>{factory.name}</b>
            </span>
            <span>Input Date {formatDateTime(bundle.input.updated_at ? bundle.input.updated_at : null) === '-' ? '-' : formatDateTime(bundle.input.submitted_at ?? bundle.input.updated_at)}</span>
            <span>Last Updated <b>{formatDateTime(updatedAt)}</b></span>
            <span className="flex items-center gap-1">
              Input Status <StatusBadge status={statusKey} />
            </span>
            <button className="flex items-center gap-1 hover:underline" onClick={() => setShowIssues((s) => !s)}>
              Validation <ValidationBadge v={counts.error ? 'error' : counts.warning ? 'warning' : 'pass'} errors={counts.error} warnings={counts.warning} />
            </button>
            <span>BSM020: {bundle.bsm020.length ? `${bundle.bsm020.length} แถว` : <Link className="text-red-600 underline" to={`/import-export?week=${week.id}&factory=${factory.id}`}>ยังไม่นำเข้า</Link>}</span>
            <span className="text-slate-400">version {version}</span>
          </div>
        )}
        {lockReason && <div className="mt-2 rounded-md bg-slate-100 px-3 py-1.5 text-xs text-slate-700">🔒 {lockReason}</div>}
        {saveState === 'conflict' && (
          <div className="mt-2 flex items-center gap-3 rounded-md bg-red-50 px-3 py-1.5 text-xs text-red-700">
            {saveError}
            <button
              className="btn-danger px-2 py-0.5 text-xs"
              onClick={() => {
                loadedKey.current = '';
                void bundleQ.refetch();
              }}
            >
              โหลดข้อมูลล่าสุด (ทิ้งการแก้ไขที่ยังไม่บันทึก {dirty.size} เซลล์)
            </button>
          </div>
        )}
      </div>

      {!factory ? (
        <div className="p-8 text-center text-slate-600">
          เลือกโรงงานที่ต้องการกรอกข้อมูล ({factories.length} โรงงานในขอบเขตของคุณ)
          <div className="mx-auto mt-4 grid max-w-4xl grid-cols-2 gap-2 md:grid-cols-3">
            {factories.map((f) => (
              <Link key={f.id} className="card px-3 py-2 text-left text-sm hover:border-brand-500" to={`/input?week=${week.id}&factory=${f.id}`}>
                <div className="text-xs text-slate-400">{f.region_code}</div>
                {f.name}
              </Link>
            ))}
          </div>
        </div>
      ) : bundleQ.isLoading || ctxQ.isLoading || !result ? (
        bundleQ.error || ctxQ.error ? (
          <div className="p-6 text-red-600">{errorMessage(bundleQ.error ?? ctxQ.error)}</div>
        ) : (
          <Spinner />
        )
      ) : (
        <>
          {/* view toolbar: day / filter / sort */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-5 py-1.5 text-xs">
            <span className="text-slate-500">แสดง</span>
            <select className="input w-auto py-0.5 text-xs" value={String(dayView)} onChange={(e) => setDayView(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
              <option value="all">ทั้ง 7 วัน</option>
              {DAY_NAMES_EN.map((n, i) => (
                <option key={n} value={i}>
                  {n} {dates[i] && formatDdMm(dates[i])}
                </option>
              ))}
            </select>
            <select className="input w-auto py-0.5 text-xs" value={plan8Filter} onChange={(e) => setPlan8Filter(e.target.value)}>
              <option value="">Main + By Product</option>
              <option value="Main Product">Main Product</option>
              <option value="By Product">By Product</option>
            </select>
            <select className="input w-auto py-0.5 text-xs" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
              <option value="">ทุกกลุ่มสินค้า</option>
              {groupsList.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <input className="input w-48 py-0.5 text-xs" placeholder="กรองสินค้า..." value={textFilter} onChange={(e) => setTextFilter(e.target.value)} />
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={onlyFilled} onChange={(e) => setOnlyFilled(e.target.checked)} /> เฉพาะแถวที่มีการกรอก
            </label>
            {(plan8Filter || groupFilter || textFilter || onlyFilled || sort) && (
              <button
                className="text-brand-600 hover:underline"
                onClick={() => {
                  setPlan8Filter('');
                  setGroupFilter('');
                  setTextFilter('');
                  setOnlyFilled(false);
                  setSort(null);
                }}
              >
                ล้างตัวกรอง/การเรียง
              </button>
            )}
            <span className="ml-auto text-slate-400">
              Ctrl+C/V คัดลอก-วางจาก Excel · ลากจุดมุมขวาล่างเพื่อ Fill · Ctrl+Z/Y · Ctrl+F ค้นหา · Delete ล้างค่า · คลิกหัวคอลัมน์เพื่อเรียง
            </span>
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1">
              <SpreadsheetGrid
                columns={columns}
                rowCount={rowCount}
                getCell={getCell}
                dataVersion={dataVersion}
                stickyRows={PARAM_ROWS}
                rowLabel={(r) => (r < PARAM_ROWS ? String(r + 2) : String(layout!.rowOf.get(rowProducts[r - PARAM_ROWS].code)))}
                readOnly={readOnly}
                onChange={onGridChange}
                onUndo={doUndo}
                onRedo={doRedo}
                sortState={sort}
                onSortColumn={(key) =>
                  setSort((s) => (s?.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null))
                }
                storageKey="supply"
                onBlockedEdit={(m) => toast('info', m)}
              />
            </div>
            {showIssues && (
              <IssuesPanel
                issues={issues}
                onClose={() => setShowIssues(false)}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function SaveIndicator({ state, dirty, error }: { state: string; dirty: number; error: string }) {
  if (state === 'saving') return <span className="text-xs text-slate-500">⏳ กำลังบันทึก...</span>;
  if (state === 'error') return <span className="text-xs text-red-600" title={error}>⚠ บันทึกไม่สำเร็จ ({dirty})</span>;
  if (state === 'conflict') return <span className="text-xs text-red-600">⚠ ข้อมูลขัดแย้ง</span>;
  if (dirty) return <span className="text-xs text-amber-600">● ยังไม่บันทึก {dirty} เซลล์</span>;
  if (state === 'saved') return <span className="text-xs text-emerald-600">✓ บันทึกแล้ว</span>;
  return <span className="text-xs text-slate-400">✓ ข้อมูลล่าสุด</span>;
}

function IssuesPanel({ issues, onClose }: { issues: Issue[]; onClose: () => void }) {
  const [tab, setTab] = useState<'error' | 'warning' | 'info'>('error');
  const list = issues.filter((i) => i.severity === tab);
  const c = countBySeverity(issues);
  return (
    <div className="flex w-96 shrink-0 flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
        <span className="text-sm font-semibold">ผลการตรวจสอบข้อมูล</span>
        <button className="btn-ghost px-2" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="flex gap-1 border-b border-slate-200 p-2 text-xs">
        {(
          [
            ['error', `Error ${c.error}`, 'bg-red-600'],
            ['warning', `Warning ${c.warning}`, 'bg-amber-500'],
            ['info', `Information ${c.info}`, 'bg-slate-600'],
          ] as const
        ).map(([k, label, color]) => (
          <button key={k} className={`rounded-md px-2 py-1 ${tab === k ? `${color} text-white` : 'bg-slate-100 text-slate-600'}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-auto p-2 text-xs">
        {tab === 'error' && <p className="mb-2 text-slate-500">Error: ส่งข้อมูลไม่ได้จนกว่าจะแก้ไข (ข้อมูลที่กรอกยังบันทึกเป็นฉบับร่างได้)</p>}
        {tab === 'warning' && <p className="mb-2 text-slate-500">Warning: ส่งข้อมูลได้ แต่ควรตรวจสอบ</p>}
        {list.length === 0 && <p className="text-slate-400">ไม่มีรายการ</p>}
        {list.map((i, n) => (
          <div key={n} className="mb-1 rounded border border-slate-100 px-2 py-1.5">
            <span className="mr-1 font-mono text-[10px] text-slate-400">{i.code}</span>
            {i.message}
          </div>
        ))}
      </div>
    </div>
  );
}
