import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Modal, PageHeader, useToast } from '../components/ui';
import { useWeekFactoryParams, WeekSelect } from '../components/WeekFactoryBar';
import { importBsm020, loadWeeklyBundle, saveWeeklyInput } from '../data/api';
import { computeWeek } from '../data/weekCompute';
import { computeBsm020 } from '../engine/bsm020';
import { inputToDbCell, templateProducts } from '../engine/build';
import { useAuth } from '../hooks/useAuth';
import { useMasters } from '../hooks/useData';
import { exportAllFactories, exportBsm020File, exportFactoryWorkbook } from '../lib/excel/exporter';
import { downloadIssueReport, type ImportIssue, parseBsm020, parseTemplateWorkbook, type Bsm020Parse, type TemplateParse } from '../lib/excel/importer';
import { errorMessage } from '../lib/supabase';
import { weekDates, weekLabel } from '../lib/week';
import type { Factory } from '../types/db';

type Kind = 'bsm020' | 'template';
interface Item {
  id: number;
  file: File;
  kind: Kind;
  factory: Factory | undefined;
  issues: ImportIssue[];
  bsm?: Bsm020Parse;
  tpl?: TemplateParse;
  /** Template file: also import its BSM_020 sheet */
  withBsm?: boolean;
  state: 'ready' | 'importing' | 'done' | 'failed';
  message?: string;
}

export default function ImportExport({ mode }: { mode: 'import' | 'export' }) {
  const { week, factory, factories } = useWeekFactoryParams();
  const { data: masters } = useMasters();
  const { isCentral } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [items, setItems] = useState<Item[]>([]);
  const [parsing, setParsing] = useState(false);
  const [view, setView] = useState<Item | null>(null);
  const [busy, setBusy] = useState('');
  const nextId = useRef(1);
  const bsmInput = useRef<HTMLInputElement>(null);
  const tplInput = useRef<HTMLInputElement>(null);

  const products = useMemo(() => (masters ? templateProducts(masters.products) : []), [masters]);
  const knownCodes = useMemo(() => new Set((masters?.products ?? []).map((p) => p.code.toLowerCase())), [masters]);

  const addFiles = async (files: FileList | null, kind: Kind) => {
    if (!files?.length || !week || !masters) return;
    setParsing(true);
    const added: Item[] = [];
    for (const file of Array.from(files)) {
      try {
        if (kind === 'bsm020') {
          // factory: selected one, or detected from PLANT_CODE in the file
          let bsm = await parseBsm020(file, { week, factory, products, knownCodes });
          let f = factory;
          if (!f && bsm.plantCodes.length === 1) {
            f = factories.find((x) => x.plant_code === bsm.plantCodes[0]);
            if (f) bsm = await parseBsm020(file, { week, factory: f, products, knownCodes });
          }
          const issues = [...bsm.issues];
          if (!f)
            issues.unshift({ severity: 'error', sheet: bsm.sheet, row: null, column: 'PLANT_CODE', factory: '-', description: `ไม่พบโรงงานของ PLANT_CODE ${bsm.plantCodes.join(', ') || '-'} ในขอบเขตของคุณ — เลือกโรงงานก่อน` });
          added.push({ id: nextId.current++, file, kind, factory: f, issues, bsm, state: 'ready' });
        } else {
          const single = files.length === 1 ? factory : undefined;
          const tpl = await parseTemplateWorkbook(file, { week, factories, products, selectedFactory: single });
          const issues = [...tpl.issues];
          let bsm: Bsm020Parse | undefined;
          if (tpl.hasBsm020 && tpl.factory) {
            bsm = await parseBsm020(file, { week, factory: tpl.factory, products, knownCodes });
            if (bsm.rows.length === 0) bsm = undefined;
          }
          added.push({ id: nextId.current++, file, kind, factory: tpl.factory, issues, tpl, bsm, withBsm: false, state: 'ready' });
        }
      } catch (e) {
        added.push({
          id: nextId.current++,
          file,
          kind,
          factory,
          issues: [{ severity: 'error', sheet: '-', row: null, column: null, factory: factory?.name ?? '-', description: `อ่านไฟล์ไม่ได้: ${errorMessage(e)}` }],
          state: 'ready',
        });
      }
    }
    setItems((p) => [...added, ...p]);
    setParsing(false);
  };

  const errorsOf = (it: Item) => {
    const own = it.issues.filter((i) => i.severity === 'error').length;
    const bsmErr = it.kind === 'template' && it.withBsm ? (it.bsm?.issues.filter((i) => i.severity === 'error').length ?? 0) : 0;
    return own + bsmErr;
  };

  const runImport = async (it: Item) => {
    if (!week || !it.factory || errorsOf(it)) return;
    setItems((p) => p.map((x) => (x.id === it.id ? { ...x, state: 'importing' } : x)));
    try {
      let msg = '';
      if (it.kind === 'bsm020' && it.bsm) {
        await importBsm020(week.id, it.factory.id, it.file.name, it.bsm.rows);
        msg = `นำเข้า BSM020 ${it.bsm.rows.length} แถว`;
      } else if (it.tpl) {
        const bundle = await loadWeeklyBundle(week.id, it.factory.id);
        if (!bundle.canEdit) throw new Error('ไม่มีสิทธิ์แก้ไข หรือรอบการกรอกปิดแล้ว');
        const days = it.tpl.days.map((d, i) => ({ day_idx: i, carcass_weight: d.carcassWeight as number | null, pigs_used: d.pigsUsed as number | null }));
        const cells = Object.entries(it.tpl.cells).flatMap(([code, arr]) => arr.map((c, d) => inputToDbCell(code, d, c)));
        if (it.withBsm && it.bsm) await importBsm020(week.id, it.factory.id, `${it.file.name} [BSM_020]`, it.bsm.rows);
        const res = await saveWeeklyInput(bundle.input.id, bundle.input.version, days, cells, null, null);
        msg = `นำเข้าข้อมูล Supply ${it.tpl.filledCells} ช่อง (${res.changes} การเปลี่ยนแปลง)${it.withBsm && it.bsm ? ` + BSM020 ${it.bsm.rows.length} แถว` : ''}`;
      }
      setItems((p) => p.map((x) => (x.id === it.id ? { ...x, state: 'done', message: msg } : x)));
      void qc.invalidateQueries({ queryKey: ['weekly'] });
      void qc.invalidateQueries({ queryKey: ['week-status'] });
      void qc.invalidateQueries({ queryKey: ['week-compute'] });
    } catch (e) {
      setItems((p) => p.map((x) => (x.id === it.id ? { ...x, state: 'failed', message: errorMessage(e) } : x)));
    }
  };

  const importAll = async () => {
    for (const it of items) if (it.state === 'ready' && !errorsOf(it) && it.factory) await runImport(it);
  };

  // ---------------------------------------------------------------- exports
  const doExport = async (what: 'template' | 'bsm' | 'all') => {
    if (!week || !masters) return;
    const list = what === 'all' ? factories : factory ? [factory] : [];
    if (!list.length) return toast('warning', 'เลือกโรงงานก่อน');
    setBusy(what);
    try {
      const { list: calc, yields } = await computeWeek(week, list, masters);
      const args = calc.map((c) => ({ week, factory: c.factory, factories: masters.factories, ctx: c.ctx, input: c.input, result: c.result, bsm020: c.bsm020, yields }));
      if (what === 'all') await exportAllFactories(args, week, (n, t) => setBusy(`all ${n}/${t}`));
      else if (what === 'template') await exportFactoryWorkbook(args[0]);
      else {
        const c = calc[0];
        if (!c.bsm020.length) throw new Error('ยังไม่ได้นำเข้า BSM020 ของโรงงานนี้');
        const computed = computeBsm020(
          c.bsm020.map((b) => ({ date: String(b.production_date).slice(0, 10), product: String(b.product_custom ?? '') })),
          c.input.products,
          weekDates(week.start_date),
          c.result,
          c.input.cells,
        );
        await exportBsm020File(c.bsm020, computed, `BSM020_BalanceSupply_${c.factory.plant_code ?? c.factory.code}_${weekLabel(week).replace('/', '_')}.xls`);
      }
    } catch (e) {
      toast('error', errorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const ready = items.filter((it) => it.state === 'ready' && !errorsOf(it) && it.factory).length;

  return (
    <div className="space-y-5">
      {mode === 'import' ? (
        <PageHeader title="Import BSM020" subtitle="นำเข้า BSM020 (และไฟล์ Template เดิม) จาก Excel · ตรวจสอบก่อนนำเข้า" />
      ) : (
        <PageHeader title="Export" subtitle="ส่งออกไฟล์ Template / BSM020 สำหรับอัปโหลด" />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <WeekSelect withFactory allowAllFactories />
        {week?.status === 'closed' && <span className="text-sm text-slate-600">🔒 รอบนี้ปิดแล้ว — นำเข้าได้เฉพาะ Admin / โรงงานที่เปิดสิทธิ์ย้อนหลัง</span>}
      </div>

      {mode === 'import' && (<>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="card p-4">
          <h2 className="font-semibold">1. นำเข้า BSM020_BalanceSupply</h2>
          <p className="mt-1 mb-3 text-sm text-slate-600">
            ไฟล์ .xls / .xlsx ที่ดาวน์โหลดจาก SMART SALES (FC / Order Baseline) — แทนขั้นตอน “เปลี่ยนไฟล์ BSM020 + Refresh” ของ Template · เลือกหลายไฟล์ได้ (ระบุโรงงานจาก PLANT_CODE อัตโนมัติ)
          </p>
          <input ref={bsmInput} type="file" accept=".xls,.xlsx,.xlsm" multiple hidden onChange={(e) => void addFiles(e.target.files, 'bsm020').finally(() => (e.target.value = ''))} />
          <button className="btn-primary" onClick={() => bsmInput.current?.click()} disabled={!week || parsing}>
            เลือกไฟล์ BSM020
          </button>
        </div>
        <div className="card p-4">
          <h2 className="font-semibold">2. นำเข้าไฟล์ Template_Supply_Wk</h2>
          <p className="mt-1 mb-3 text-sm text-slate-600">
            ไฟล์ Excel เดิมของโรงงาน (.xlsm / .xlsx) — นำเข้าเฉพาะช่องกรอก (ช่องเหลือง) ของชีท Supply แล้วคำนวณใหม่ด้วยระบบ · ระบุโรงงานจากชื่อในช่อง E2 · เลือกหลายไฟล์ได้
          </p>
          <input ref={tplInput} type="file" accept=".xlsm,.xlsx,.xls" multiple hidden onChange={(e) => void addFiles(e.target.files, 'template').finally(() => (e.target.value = ''))} />
          <button className="btn-primary" onClick={() => tplInput.current?.click()} disabled={!week || parsing}>
            เลือกไฟล์ Template
          </button>
        </div>
      </div>

      {(items.length > 0 || parsing) && (
        <div className="card overflow-auto">
          <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-2">
            <h2 className="font-semibold">ตรวจสอบก่อนนำเข้า {parsing && <span className="text-sm font-normal text-slate-500">กำลังอ่านไฟล์...</span>}</h2>
            <button className="btn-primary ml-auto" disabled={!ready} onClick={() => void importAll()}>
              นำเข้าทั้งหมดที่ผ่าน ({ready})
            </button>
            <button className="btn-ghost" onClick={() => setItems([])}>
              ล้างรายการ
            </button>
          </div>
          <table className="table-std">
            <thead>
              <tr>
                <th>ไฟล์</th>
                <th>ประเภท</th>
                <th>โรงงาน</th>
                <th>ข้อมูล</th>
                <th>Error</th>
                <th>Warning</th>
                <th>สถานะ</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((it) => {
                const errs = errorsOf(it);
                const warns = it.issues.filter((i) => i.severity === 'warning').length;
                return (
                  <tr key={it.id}>
                    <td className="max-w-64 truncate" title={it.file.name}>
                      {it.file.name}
                    </td>
                    <td>{it.kind === 'bsm020' ? 'BSM020' : 'Template'}</td>
                    <td>{it.factory?.name ?? <span className="text-red-600">ไม่ทราบ</span>}</td>
                    <td className="text-xs">
                      {it.kind === 'bsm020' ? `${it.bsm?.rows.length ?? 0} แถว · ${it.bsm?.dates.length ?? 0} วัน` : `${it.tpl?.filledCells ?? 0} ช่องที่กรอก`}
                      {it.kind === 'template' && it.bsm && (
                        <label className="mt-1 flex items-center gap-1">
                          <input type="checkbox" checked={!!it.withBsm} disabled={it.state !== 'ready'} onChange={(e) => setItems((p) => p.map((x) => (x.id === it.id ? { ...x, withBsm: e.target.checked } : x)))} />
                          นำเข้าชีท BSM_020 ด้วย ({it.bsm.rows.length} แถว)
                        </label>
                      )}
                    </td>
                    <td className={errs ? 'font-semibold text-red-600' : ''}>{errs}</td>
                    <td className={warns ? 'text-amber-600' : ''}>{warns}</td>
                    <td className="text-xs">
                      {it.state === 'ready' && (errs ? <span className="text-red-600">ต้องแก้ไขไฟล์</span> : 'พร้อมนำเข้า')}
                      {it.state === 'importing' && 'กำลังนำเข้า...'}
                      {it.state === 'done' && <span className="text-emerald-700">✓ {it.message}</span>}
                      {it.state === 'failed' && <span className="text-red-600">✕ {it.message}</span>}
                    </td>
                    <td className="space-x-1 text-right whitespace-nowrap">
                      <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setView(it)}>
                        ดูรายละเอียด
                      </button>
                      {it.state === 'ready' && (
                        <button className="btn-primary px-2 py-1 text-xs" disabled={!!errs || !it.factory} onClick={() => void runImport(it)}>
                          นำเข้า
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </>)}

      {mode === 'export' && (
      <div className="card p-4">
        <h2 className="mb-1 font-semibold">ส่งออก (Export)</h2>
        <p className="mb-3 text-sm text-slate-600">
          ไฟล์ Template คงโครงสร้างชีท สูตร รูปแบบ สี และ Data Validation ของ Template_Supply_Wk (คำนวณซ้ำใน Excel ได้) · ไฟล์ BSM020 คือไฟล์ที่ใส่ SUPPLY_FOR_DOMESTIC / TRANSFORM / BUFFER แล้ว พร้อมอัปโหลดเข้าโปรแกรม
        </p>
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary" disabled={!factory || !!busy} onClick={() => void doExport('template')}>
            {busy === 'template' ? 'กำลังสร้าง...' : 'Template Excel (โรงงานที่เลือก)'}
          </button>
          <button className="btn-secondary" disabled={!factory || !!busy} onClick={() => void doExport('bsm')}>
            {busy === 'bsm' ? 'กำลังสร้าง...' : 'BSM020 สำหรับอัปโหลด (โรงงานที่เลือก)'}
          </button>
          {isCentral && (
            <button className="btn-primary" disabled={!factories.length || !!busy} onClick={() => void doExport('all')}>
              {busy.startsWith('all') ? `กำลังสร้าง ${busy.slice(4)}` : `ทุกโรงงาน (${factories.length}) .zip`}
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-slate-500">Master Data ส่งออก/นำเข้าได้ที่เมนู Master Management</p>
      </div>
      )}

      <Modal open={!!view} title={view?.file.name ?? ''} onClose={() => setView(null)} wide>
        {view && <ItemDetail it={view} />}
      </Modal>
    </div>
  );
}

function ItemDetail({ it }: { it: Item }) {
  const all = [...it.issues, ...(it.kind === 'template' && it.withBsm ? (it.bsm?.issues ?? []) : [])];
  const [tab, setTab] = useState<'issues' | 'preview'>(all.length ? 'issues' : 'preview');
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <button className={tab === 'issues' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab('issues')}>
          ผลการตรวจสอบ ({all.length})
        </button>
        <button className={tab === 'preview' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab('preview')}>
          ตัวอย่างข้อมูล
        </button>
        {all.length > 0 && (
          <button className="btn-ghost ml-auto" onClick={() => void downloadIssueReport(all, `Import_Errors_${it.file.name.replace(/\.[^.]+$/, '')}.xlsx`)}>
            ดาวน์โหลดรายงาน Error
          </button>
        )}
      </div>
      {tab === 'issues' ? (
        <div className="max-h-[60vh] overflow-auto">
          <table className="table-std text-xs">
            <thead>
              <tr>
                <th>ระดับ</th>
                <th>Sheet</th>
                <th>Row</th>
                <th>Column</th>
                <th>Factory</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {all.map((i, n) => (
                <tr key={n}>
                  <td className={i.severity === 'error' ? 'text-red-600' : i.severity === 'warning' ? 'text-amber-600' : 'text-slate-500'}>{i.severity}</td>
                  <td>{i.sheet}</td>
                  <td>{i.row ?? ''}</td>
                  <td>{i.column ?? ''}</td>
                  <td>{i.factory}</td>
                  <td>{i.description}</td>
                </tr>
              ))}
              {!all.length && (
                <tr>
                  <td colSpan={6} className="py-4 text-center text-emerald-700">
                    ✓ ไม่พบปัญหา
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : it.kind === 'bsm020' || (it.withBsm && it.bsm && !it.tpl) ? (
        <BsmPreview p={it.bsm} />
      ) : (
        <TplPreview p={it.tpl} />
      )}
    </div>
  );
}

function BsmPreview({ p }: { p?: Bsm020Parse }) {
  if (!p) return null;
  return (
    <div className="max-h-[60vh] overflow-auto">
      <table className="table-std text-xs">
        <thead>
          <tr>
            <th>#</th>
            <th>วันที่</th>
            <th>Plant</th>
            <th>สินค้า</th>
            <th className="text-right">FC_DOMESTIC</th>
            <th className="text-right">ORDER_BASELINE</th>
          </tr>
        </thead>
        <tbody>
          {p.rows.slice(0, 300).map((r) => (
            <tr key={r.row_no}>
              <td>{r.row_no}</td>
              <td>{String(r.production_date)}</td>
              <td>{String(r.plant_code ?? '')}</td>
              <td>{String(r.product_custom ?? '')}</td>
              <td className="text-right">{String(r.fc_domestic ?? '')}</td>
              <td className="text-right">{String(r.order_baseline ?? '')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.rows.length > 300 && <p className="mt-2 text-xs text-slate-500">แสดง 300 จาก {p.rows.length} แถว</p>}
    </div>
  );
}

function TplPreview({ p }: { p?: TemplateParse }) {
  if (!p) return null;
  const filled = Object.entries(p.cells).filter(([, arr]) => arr.some((c) => Object.values(c).some((v) => v !== null)));
  return (
    <div className="max-h-[60vh] overflow-auto text-sm">
      <p className="mb-2">
        โรงงานในไฟล์ (E2): <b>{p.nickname ?? '-'}</b> → {p.factory?.name ?? '-'}
      </p>
      <table className="table-std mb-3 text-xs">
        <thead>
          <tr>
            <th />
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <th key={d} className="text-right">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>น้ำหนักซากหมู</td>
            {p.days.map((d, i) => (
              <td key={i} className="text-right">
                {String(d.carcassWeight ?? '')}
              </td>
            ))}
          </tr>
          <tr>
            <td>ปริมาณหมูที่ใช้</td>
            {p.days.map((d, i) => (
              <td key={i} className="text-right">
                {String(d.pigsUsed ?? '')}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <p className="mb-1 font-medium">สินค้าที่มีการกรอก ({filled.length})</p>
      <ul className="list-disc pl-5 text-xs">
        {filled.map(([code]) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </div>
  );
}
