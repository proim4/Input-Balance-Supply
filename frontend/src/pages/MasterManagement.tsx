/**
 * Master Data Management — one generic, config-driven screen for every master table:
 * add / edit / deactivate / delete, search, status filter, duplicate check, relation check before
 * delete, Excel import (validated, upsert by business key) / export, and change history (audit_log).
 * Nothing used by the calculation is hard-coded: yields, product rows, transform rules and the
 * recommended-pigs parameters are all edited here.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Modal, PageHeader, Spinner, useConfirm, useToast } from '../components/ui';
import { loadAudit } from '../data/api';
import { useMasters } from '../hooks/useData';
import { errorMessage, fetchAll, supabase } from '../lib/supabase';
import { formatDateTime, isoDate } from '../lib/week';

type FieldType = 'text' | 'number' | 'bool' | 'date' | 'select';
interface Field {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** select options: [value, label][] built from other masters */
  options?: (lk: Lookups) => [string, string][];
  /** numeric select value (ids) */
  numericValue?: boolean;
  width?: number;
  hint?: string;
  hideInTable?: boolean;
}
interface Ref {
  table: string;
  column: string;
  label: string;
  /** which field of this row is referenced (default "code") */
  from?: string;
}
interface MasterConfig {
  table: string;
  label: string;
  description: string;
  fields: Field[];
  /** business key used for duplicate check and import upsert */
  key: string[];
  refs: Ref[];
  orderBy: string;
  display: (r: Row) => string;
}
type Row = Record<string, unknown> & { id: number; status: string };
interface Lookups {
  regions: [string, string][];
  factories: [string, string][];
  warehouses: [string, string][];
  groups: [string, string][];
  products: [string, string][];
  plan8: [string, string][];
}

const GOV: Field[] = [
  { key: 'description', label: 'คำอธิบาย', type: 'text', hideInTable: true },
  { key: 'effective_date', label: 'วันที่มีผล', type: 'date', required: true },
];

const CONFIGS: MasterConfig[] = [
  {
    table: 'factories',
    label: 'Factory Master',
    description: 'โรงงาน (WarehouseForPlan1 = คีย์ของ %Yield · Nickname = ช่อง E2 ของ Template · Plant Code = PLANT_CODE ใน BSM020) · "อยู่ในรอบ" = โรงงานที่ต้องกรอก Supply รายสัปดาห์',
    key: ['warehouse_name'],
    orderBy: 'id',
    display: (r) => String(r.name),
    refs: [
      { table: 'weekly_inputs', column: 'factory_id', label: 'ข้อมูลรายสัปดาห์', from: 'id' },
      { table: 'user_factories', column: 'factory_id', label: 'สิทธิ์ผู้ใช้', from: 'id' },
      { table: 'warehouse_yields', column: 'warehouse_name', label: '%Yield FG', from: 'warehouse_name' },
      { table: 'factory_product_settings', column: 'factory_id', label: 'Factory Product Settings', from: 'id' },
    ],
    fields: [
      { key: 'code', label: 'Factory Code', type: 'text', hint: 'เว้นว่าง = ใช้ Plant Code หรือ F###' },
      { key: 'plant_code', label: 'Plant Code', type: 'text' },
      { key: 'name', label: 'ชื่อโรงงาน (แสดงผล)', type: 'text', required: true, width: 220 },
      { key: 'warehouse_name', label: 'WarehouseForPlan1', type: 'text', required: true, width: 220 },
      { key: 'nickname', label: 'Nickname', type: 'text' },
      { key: 'region_code', label: 'ภาค', type: 'select', options: (l) => l.regions },
      { key: 'in_scope', label: 'อยู่ในรอบกรอก', type: 'bool' },
      ...GOV,
    ],
  },
  {
    table: 'regions',
    label: 'Region Master',
    description: 'ภาค (ตัวกรองหน้าเข้าสู่ระบบ / Dashboard · WarehouseForPlan3)',
    key: ['code'],
    orderBy: 'sort_order',
    display: (r) => String(r.name),
    refs: [{ table: 'factories', column: 'region_code', label: 'โรงงาน' }],
    fields: [
      { key: 'code', label: 'Code', type: 'text', required: true },
      { key: 'name', label: 'ชื่อภาค', type: 'text', required: true },
      { key: 'sort_order', label: 'ลำดับ', type: 'number' },
      ...GOV,
    ],
  },
  {
    table: 'products',
    label: 'Product Master',
    description: 'แถวสินค้าของชีท Supply (ลำดับ = ลำดับแถว) · แถวหัวกลุ่ม (Head) มีสูตร Supply = %Yield × หมู × น้ำหนัก × %ตัดแต่ง · แถวลูกแบ่ง Supply ตามสัดส่วน FC (คอลัมน์ ทดเลข)',
    key: ['code'],
    orderBy: 'sort_order',
    display: (r) => String(r.code),
    refs: [
      { table: 'weekly_input_cells', column: 'product_code', label: 'ข้อมูลที่กรอก' },
      { table: 'transform_rules', column: 'target_code', label: 'กฎแปรสภาพ (ปลายทาง)' },
      { table: 'transform_rules', column: 'source_code', label: 'กฎแปรสภาพ (ต้นทาง)' },
      { table: 'factory_product_settings', column: 'product_code', label: 'Factory Product Settings' },
      { table: 'products', column: 'head_code', label: 'สินค้าในกลุ่ม' },
    ],
    fields: [
      { key: 'code', label: 'Product For Plan 10 Custom', type: 'text', required: true, width: 260 },
      { key: 'product_for_plan8', label: 'Product For Plan 8', type: 'select', options: (l) => l.plan8 },
      { key: 'product_for_plan10', label: 'Product For Plan10 (กลุ่ม)', type: 'select', required: true, options: (l) => l.groups },
      { key: 'product_group_id', label: 'PRODUCT_GROUP_ID', type: 'text' },
      { key: 'sort_order', label: 'ลำดับแถว', type: 'number', required: true },
      { key: 'is_template_row', label: 'แสดงในชีท Supply', type: 'bool' },
      { key: 'is_group_head', label: 'หัวกลุ่ม (Head)', type: 'bool' },
      { key: 'head_code', label: 'หัวกลุ่มของแถวนี้', type: 'select', options: (l) => l.products, hideInTable: true },
      { key: 'default_trim_yield', label: '%yield ตัดแต่ง (ค่าเริ่มต้น)', type: 'number', hint: '1 = 100%' },
      { key: 'yield_fg_adj_override', label: 'Yield FG Adj (ค่าคงที่)', type: 'number', hideInTable: true },
      ...GOV,
    ],
  },
  {
    table: 'product_groups',
    label: 'Product Group Master',
    description: 'ProductForPlan10 — คีย์ที่ใช้หา %Yield FG ร่วมกับ Warehouse',
    key: ['code'],
    orderBy: 'sort_order',
    display: (r) => String(r.code),
    refs: [
      { table: 'products', column: 'product_for_plan10', label: 'สินค้า' },
      { table: 'warehouse_yields', column: 'product_for_plan10', label: '%Yield FG' },
    ],
    fields: [
      { key: 'code', label: 'ProductForPlan10', type: 'text', required: true, width: 200 },
      { key: 'name', label: 'ชื่อ', type: 'text', required: true },
      { key: 'product_for_plan8', label: 'Product For Plan 8', type: 'select', options: (l) => l.plan8 },
      { key: 'sort_order', label: 'ลำดับ', type: 'number' },
      ...GOV,
    ],
  },
  {
    table: 'warehouse_yields',
    label: '%Yield FG (Master_Warehouse_Yield)',
    description: '%Yield ของแต่ละโรงงาน × กลุ่มสินค้า (หน่วย %) — Supply!E = Yield / 100',
    key: ['warehouse_name', 'product_for_plan10'],
    orderBy: 'id',
    display: (r) => `${r.warehouse_name} · ${r.product_for_plan10}`,
    refs: [],
    fields: [
      { key: 'warehouse_name', label: 'WarehouseForPlan1', type: 'select', required: true, options: (l) => l.warehouses, width: 240 },
      { key: 'product_for_plan10', label: 'ProductForPlan10', type: 'select', required: true, options: (l) => l.groups, width: 200 },
      { key: 'yield_pct', label: 'Yield (%)', type: 'number', required: true },
      ...GOV,
    ],
  },
  {
    table: 'factory_product_settings',
    label: 'Factory Product Settings',
    description: 'ค่าเฉพาะโรงงาน: %Yield FG แบบค่าคงที่ (แทนสูตร) และ %yield ตัดแต่ง — เช่นที่โรงงานพิมพ์ค่าทับในไฟล์ Excel',
    key: ['factory_id', 'product_code'],
    orderBy: 'id',
    display: (r) => `${r.factory_id} · ${r.product_code}`,
    refs: [],
    fields: [
      { key: 'factory_id', label: 'โรงงาน', type: 'select', required: true, numericValue: true, options: (l) => l.factories, width: 220 },
      { key: 'product_code', label: 'สินค้า', type: 'select', required: true, options: (l) => l.products, width: 240 },
      { key: 'yield_override', label: '%Yield FG (ค่าคงที่, 0–1)', type: 'number' },
      { key: 'trim_yield', label: '%yield ตัดแต่ง (0–1)', type: 'number' },
      ...GOV,
    ],
  },
  {
    table: 'transform_rules',
    label: 'Transform Rules (หลังแปรสภาพ)',
    description: 'หลังแปรสภาพ (ปลายทาง) = Σ เก็บแปรสภาพ (ต้นทาง) × ตัวคูณ',
    key: ['target_code', 'source_code'],
    orderBy: 'id',
    display: (r) => `${r.target_code} ← ${r.source_code}`,
    refs: [],
    fields: [
      { key: 'target_code', label: 'ปลายทาง (หลังแปรสภาพ)', type: 'select', required: true, options: (l) => l.products, width: 240 },
      { key: 'source_code', label: 'ต้นทาง (เก็บแปรสภาพ)', type: 'select', required: true, options: (l) => l.products, width: 240 },
      { key: 'factor', label: 'ตัวคูณ', type: 'number', required: true },
      ...GOV,
    ],
  },
  {
    table: 'calc_parameters',
    label: 'Calculation Parameters',
    description: 'พารามิเตอร์ของสูตร ปริมาณหมูแนะนำ = (FC[anchor] − SupplyAdd[anchor] + factor × (FC[grind] − Supply[grind])) / %Yield[anchor] / น้ำหนักซาก',
    key: ['code'],
    orderBy: 'code',
    display: (r) => String(r.code),
    refs: [],
    fields: [
      { key: 'code', label: 'Code', type: 'text', required: true, width: 220 },
      { key: 'value', label: 'ค่า', type: 'text', required: true, width: 260 },
      ...GOV,
    ],
  },
  {
    table: 'reference_values',
    label: 'Reference / Dropdown',
    description: 'รายการตัวเลือกอื่น ๆ (เช่น Product For Plan 8)',
    key: ['category', 'code'],
    orderBy: 'category',
    display: (r) => `${r.category} · ${r.code}`,
    refs: [],
    fields: [
      { key: 'category', label: 'หมวด', type: 'text', required: true },
      { key: 'code', label: 'Code', type: 'text', required: true },
      { key: 'name', label: 'ชื่อ', type: 'text', required: true },
      { key: 'sort_order', label: 'ลำดับ', type: 'number' },
      ...GOV,
    ],
  },
];

const PAGE = 200;

export default function MasterManagement() {
  const [tableKey, setTableKey] = useState(CONFIGS[0].table);
  const cfg = CONFIGS.find((c) => c.table === tableKey)!;
  return (
    <div>
      <PageHeader title="Master Management" subtitle="ข้อมูลหลักทั้งหมดที่ใช้คำนวณ — แก้ไขได้โดยไม่ต้องแก้โปรแกรม · ทุกการเปลี่ยนแปลงถูกบันทึกใน Audit Log" />
      <div className="mb-4 flex flex-wrap gap-1">
        {CONFIGS.map((c) => (
          <button key={c.table} className={c.table === tableKey ? 'btn-primary' : 'btn-secondary'} onClick={() => setTableKey(c.table)}>
            {c.label}
          </button>
        ))}
      </div>
      <MasterTable key={cfg.table} cfg={cfg} />
    </div>
  );
}

function MasterTable({ cfg }: { cfg: MasterConfig }) {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { data: masters } = useMasters();
  const { data: rows = [], isLoading, refetch, error } = useQuery({
    queryKey: ['master', cfg.table],
    queryFn: () => fetchAll<Row>((from, to) => supabase.from(cfg.table).select('*').order(cfg.orderBy).order('id').range(from, to)),
  });
  const { data: groups = [] } = useQuery({
    queryKey: ['master', 'product_groups'],
    queryFn: () => fetchAll<Row>((from, to) => supabase.from('product_groups').select('*').order('sort_order').range(from, to)),
  });
  const { data: refs = [] } = useQuery({
    queryKey: ['master', 'reference_values'],
    queryFn: () => fetchAll<Row>((from, to) => supabase.from('reference_values').select('*').order('sort_order').range(from, to)),
  });
  const lk: Lookups = useMemo(
    () => ({
      regions: (masters?.regions ?? []).map((r) => [r.code, r.name]),
      factories: (masters?.factories ?? []).map((f) => [String(f.id), f.name]),
      warehouses: (masters?.factories ?? []).map((f) => [f.warehouse_name, f.warehouse_name]),
      groups: groups.map((g) => [String(g.code), String(g.code)]),
      products: (masters?.products ?? []).map((p) => [p.code, p.code]),
      plan8: refs.filter((r) => r.category === 'product_for_plan8').map((r) => [String(r.code), String(r.name)]),
    }),
    [masters, groups, refs],
  );

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('active');
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState<Record<string, unknown> | null>(null);
  const [history, setHistory] = useState<Row | null>(null);
  const [importPlan, setImportPlan] = useState<ImportPlan | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const labelOf = (f: Field, v: unknown) => {
    if (v === null || v === undefined || v === '') return '';
    if (f.type === 'bool') return v ? '✓' : '';
    if (f.type === 'select' && f.options) return f.options(lk).find(([k]) => k === String(v))?.[1] ?? String(v);
    return String(v);
  };

  const filtered = rows.filter(
    (r) =>
      (status === 'all' || r.status === status) &&
      (!search || cfg.fields.some((f) => labelOf(f, r[f.key]).toLowerCase().includes(search.toLowerCase()))),
  );
  const pageRows = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));

  const invalidate = async () => {
    await refetch();
    void qc.invalidateQueries({ queryKey: ['masters'] });
    void qc.invalidateQueries({ queryKey: ['factory-ctx'] });
    void qc.invalidateQueries({ queryKey: ['week-compute'] });
  };

  const keyOf = (r: Record<string, unknown>) => cfg.key.map((k) => String(r[k] ?? '').trim().toLowerCase()).join('|');

  /** Normalise a form/import value to what the column stores; returns an error text when invalid. */
  const coerce = (f: Field, v: unknown): { value: unknown; error?: string } => {
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      if (f.type === 'bool') return { value: false };
      if (f.required) return { value: null, error: `${f.label}: ต้องระบุ` };
      return { value: null };
    }
    switch (f.type) {
      case 'number': {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
        return Number.isFinite(n) ? { value: n } : { value: null, error: `${f.label}: ต้องเป็นตัวเลข ("${String(v)}")` };
      }
      case 'bool':
        return { value: v === true || ['true', '1', 'y', 'yes', '✓', 'ใช่'].includes(String(v).trim().toLowerCase()) };
      case 'date': {
        if (v instanceof Date) return { value: isoDate(v) };
        if (typeof v === 'number') return { value: isoDate(new Date(Math.round((v - 25569) * 864e5))) };
        const s = String(v).trim();
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { value: s } : { value: null, error: `${f.label}: รูปแบบวันที่ต้องเป็น yyyy-mm-dd` };
      }
      case 'select': {
        const s = String(v).trim();
        const opts = f.options?.(lk) ?? [];
        const hit = opts.find(([k, l]) => k === s || l === s);
        if (!hit) return { value: null, error: `${f.label}: "${s}" ไม่มีใน Master ที่อ้างอิง` };
        return { value: f.numericValue ? Number(hit[0]) : hit[0] };
      }
      default:
        return { value: String(v).trim() };
    }
  };

  const save = async () => {
    if (!edit) return;
    const payload: Record<string, unknown> = {};
    for (const f of cfg.fields) {
      const c = coerce(f, edit[f.key]);
      if (c.error) return toast('error', c.error);
      payload[f.key] = c.value;
    }
    if (cfg.table === 'factories' && !payload.code) payload.code = null;
    payload.status = edit.status ?? 'active';
    const k = keyOf(payload);
    const dup = rows.find((r) => r.id !== edit.id && keyOf(r) === k);
    if (dup) return toast('error', `ข้อมูลซ้ำกับรายการที่มีอยู่: ${cfg.display(dup)}`);
    if (cfg.table === 'transform_rules' && payload.target_code === payload.source_code) return toast('error', 'ปลายทางและต้นทางต้องต่างกัน');
    try {
      const { error } = edit.id ? await supabase.from(cfg.table).update(payload).eq('id', edit.id) : await supabase.from(cfg.table).insert(payload);
      if (error) throw error;
      toast('success', 'บันทึกแล้ว');
      setEdit(null);
      await invalidate();
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const setStatusOf = async (r: Row, s: 'active' | 'inactive') => {
    const { error } = await supabase.from(cfg.table).update({ status: s }).eq('id', r.id);
    if (error) return toast('error', errorMessage(error));
    toast('success', s === 'inactive' ? 'ปิดใช้งานแล้ว (ข้อมูลเดิมยังอยู่)' : 'เปิดใช้งานแล้ว');
    await invalidate();
  };

  const remove = async (r: Row) => {
    // relation check
    const used: string[] = [];
    for (const ref of cfg.refs) {
      const { count, error } = await supabase.from(ref.table).select('*', { count: 'exact', head: true }).eq(ref.column, r[ref.from ?? 'code'] as string);
      if (!error && count) used.push(`${ref.label} ${count} รายการ`);
    }
    if (used.length) {
      toast('error', `ลบไม่ได้ — ถูกอ้างอิงโดย ${used.join(', ')} · ใช้ "ปิดใช้งาน" แทน`);
      return;
    }
    if (!(await confirm({ title: 'ลบข้อมูล', message: `ลบ "${cfg.display(r)}" ถาวร?`, confirmText: 'ลบ', danger: true }))) return;
    const { error } = await supabase.from(cfg.table).delete().eq('id', r.id);
    if (error) return toast('error', errorMessage(error));
    toast('success', 'ลบแล้ว');
    await invalidate();
  };

  // ---------------------------------------------------------------- Excel export / import
  const exportXlsx = async () => {
    const X = await import('xlsx');
    const head = [...cfg.fields.map((f) => f.label), 'สถานะ', 'แก้ไขล่าสุด'];
    const data = filtered.map((r) => [...cfg.fields.map((f) => (f.type === 'select' ? labelOf(f, r[f.key]) : (r[f.key] as never) ?? null)), r.status, r.updated_at ? String(r.updated_at) : null]);
    const ws = X.utils.aoa_to_sheet([head, ...data]);
    ws['!cols'] = head.map((_, i) => ({ wch: i < cfg.fields.length ? Math.max(12, (cfg.fields[i].width ?? 120) / 7) : 20 }));
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, cfg.table.slice(0, 31));
    X.writeFile(wb, `Master_${cfg.table}_${isoDate(new Date())}.xlsx`);
  };

  const readImport = async (file: File) => {
    const X = await import('xlsx');
    const wb = X.read(await file.arrayBuffer(), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = X.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const header = (aoa[0] ?? []).map((h) => String(h ?? '').trim());
    const colOf = new Map<string, number>();
    for (const f of [...cfg.fields, { key: 'status', label: 'สถานะ' } as Field]) {
      const i = header.findIndex((h) => h === f.label || h === f.key);
      if (i >= 0) colOf.set(f.key, i);
    }
    const plan: ImportPlan = { inserts: [], updates: [], errors: [], fileName: file.name };
    const missing = cfg.fields.filter((f) => f.required && !colOf.has(f.key));
    if (missing.length) plan.errors.push({ row: 1, message: `ไม่พบคอลัมน์ ${missing.map((f) => f.label).join(', ')}` });
    const existing = new Map(rows.map((r) => [keyOf(r), r]));
    const seen = new Set<string>();
    for (let i = 1; i < aoa.length && !missing.length; i++) {
      const src = aoa[i];
      const payload: Record<string, unknown> = {};
      let bad = false;
      for (const f of cfg.fields) {
        if (!colOf.has(f.key)) continue;
        const c = coerce(f, src[colOf.get(f.key)!]);
        if (c.error) {
          plan.errors.push({ row: i + 1, message: c.error });
          bad = true;
        }
        payload[f.key] = c.value;
      }
      if (colOf.has('status')) {
        const s = String(src[colOf.get('status')!] ?? 'active').trim().toLowerCase();
        payload.status = s === 'inactive' ? 'inactive' : 'active';
      }
      if (bad) continue;
      const k = keyOf(payload);
      if (seen.has(k)) {
        plan.errors.push({ row: i + 1, message: `ข้อมูลซ้ำในไฟล์ (${cfg.key.join(' + ')} = ${k})` });
        continue;
      }
      seen.add(k);
      const ex = existing.get(k);
      if (ex) {
        const changed = Object.keys(payload).some((key) => String(payload[key] ?? '') !== String(ex[key] ?? ''));
        if (changed) plan.updates.push({ id: ex.id, payload, row: i + 1 });
      } else plan.inserts.push({ payload, row: i + 1 });
    }
    setImportPlan(plan);
  };

  const applyImport = async () => {
    if (!importPlan || importPlan.errors.length) return;
    try {
      for (let i = 0; i < importPlan.inserts.length; i += 500) {
        const { error } = await supabase.from(cfg.table).insert(importPlan.inserts.slice(i, i + 500).map((x) => x.payload));
        if (error) throw error;
      }
      for (const u of importPlan.updates) {
        const { error } = await supabase.from(cfg.table).update(u.payload).eq('id', u.id);
        if (error) throw new Error(`แถว ${u.row}: ${errorMessage(error)}`);
      }
      toast('success', `นำเข้าแล้ว: เพิ่ม ${importPlan.inserts.length} · แก้ไข ${importPlan.updates.length}`);
      setImportPlan(null);
      await invalidate();
    } catch (e) {
      toast('error', errorMessage(e));
      await invalidate();
    }
  };

  const tableFields = cfg.fields.filter((f) => !f.hideInTable);

  return (
    <div className="card">
      <div className="border-b border-slate-200 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">{cfg.label}</h2>
          <span className="text-sm text-slate-500">{filtered.length} รายการ</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <input className="input w-56" placeholder="ค้นหา..." value={search} onChange={(e) => (setSearch(e.target.value), setPage(0))} />
            <select className="input w-auto" value={status} onChange={(e) => (setStatus(e.target.value as never), setPage(0))}>
              <option value="active">ใช้งาน</option>
              <option value="inactive">ปิดใช้งาน</option>
              <option value="all">ทั้งหมด</option>
            </select>
            <button className="btn-secondary" onClick={() => void exportXlsx()}>
              Export Excel
            </button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls" hidden onChange={(e) => e.target.files?.[0] && void readImport(e.target.files[0]).finally(() => (e.target.value = ''))} />
            <button className="btn-secondary" onClick={() => fileRef.current?.click()}>
              Import Excel
            </button>
            <button className="btn-primary" onClick={() => setEdit({ status: 'active', effective_date: isoDate(new Date()), is_template_row: true })}>
              + เพิ่ม
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-slate-500">{cfg.description}</p>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <div className="p-4 text-red-600">{errorMessage(error)}</div>
      ) : (
        <div className="overflow-auto">
          <table className="table-std">
            <thead>
              <tr>
                {tableFields.map((f) => (
                  <th key={f.key}>{f.label}</th>
                ))}
                <th>สถานะ</th>
                <th>แก้ไขล่าสุด</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r) => (
                <tr key={r.id} className={r.status === 'inactive' ? 'text-slate-400' : ''}>
                  {tableFields.map((f) => (
                    <td key={f.key} className={f.type === 'number' ? 'text-right tabular-nums' : ''} style={{ maxWidth: f.width ?? 180 }}>
                      <div className="truncate" title={labelOf(f, r[f.key])}>
                        {labelOf(f, r[f.key])}
                      </div>
                    </td>
                  ))}
                  <td>{r.status === 'active' ? 'ใช้งาน' : 'ปิดใช้งาน'}</td>
                  <td className="text-xs whitespace-nowrap">{formatDateTime(r.updated_at as string)}</td>
                  <td className="space-x-1 text-right whitespace-nowrap">
                    <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setEdit({ ...r, factory_id: r.factory_id !== undefined ? String(r.factory_id) : undefined })}>
                      แก้ไข
                    </button>
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => void setStatusOf(r, r.status === 'active' ? 'inactive' : 'active')}>
                      {r.status === 'active' ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                    </button>
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setHistory(r)}>
                      ประวัติ
                    </button>
                    <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => void remove(r)}>
                      ลบ
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-3 py-2 text-sm">
              หน้า {page + 1}/{pages}
              <button className="btn-secondary px-2 py-1" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                ‹
              </button>
              <button className="btn-secondary px-2 py-1" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
                ›
              </button>
            </div>
          )}
        </div>
      )}

      <Modal
        open={!!edit}
        title={edit?.id ? `แก้ไข ${cfg.label}` : `เพิ่ม ${cfg.label}`}
        onClose={() => setEdit(null)}
        wide
        footer={
          <>
            <button className="btn-secondary" onClick={() => setEdit(null)}>
              ยกเลิก
            </button>
            <button className="btn-primary" onClick={() => void save()}>
              บันทึก
            </button>
          </>
        }
      >
        {edit && (
          <div className="grid gap-3 md:grid-cols-2">
            {cfg.fields.map((f) => (
              <label key={f.key} className={f.key === 'description' ? 'md:col-span-2' : ''}>
                <span className="label">
                  {f.label}
                  {f.required && <span className="text-red-600"> *</span>}
                  {f.hint && <span className="ml-1 font-normal text-slate-400">({f.hint})</span>}
                </span>
                {f.type === 'bool' ? (
                  <input type="checkbox" className="mt-2" checked={!!edit[f.key]} onChange={(e) => setEdit({ ...edit, [f.key]: e.target.checked })} />
                ) : f.type === 'select' ? (
                  <select className="input" value={String(edit[f.key] ?? '')} onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })}>
                    <option value="">—</option>
                    {f.options?.(lk).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="input"
                    type={f.type === 'number' ? 'text' : f.type === 'date' ? 'date' : 'text'}
                    inputMode={f.type === 'number' ? 'decimal' : undefined}
                    value={String(edit[f.key] ?? '')}
                    onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })}
                  />
                )}
              </label>
            ))}
            {edit.id !== undefined && (
              <div className="text-xs text-slate-500 md:col-span-2">
                สร้าง {formatDateTime(edit.created_at as string)} · แก้ไขล่าสุด {formatDateTime(edit.updated_at as string)} (ผู้แก้ไขดูได้ที่ “ประวัติ”)
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!importPlan} title={`นำเข้า ${cfg.label}: ${importPlan?.fileName ?? ''}`} onClose={() => setImportPlan(null)} wide
        footer={
          <>
            <button className="btn-secondary" onClick={() => setImportPlan(null)}>
              ยกเลิก
            </button>
            <button className="btn-primary" disabled={!importPlan || importPlan.errors.length > 0 || importPlan.inserts.length + importPlan.updates.length === 0} onClick={() => void applyImport()}>
              นำเข้า
            </button>
          </>
        }
      >
        {importPlan && (
          <div className="text-sm">
            <p className="mb-2">
              เพิ่มใหม่ <b>{importPlan.inserts.length}</b> · แก้ไข <b>{importPlan.updates.length}</b> · Error <b className={importPlan.errors.length ? 'text-red-600' : ''}>{importPlan.errors.length}</b>
            </p>
            <p className="mb-2 text-xs text-slate-500">จับคู่รายการเดิมด้วย {cfg.key.join(' + ')} · หัวคอลัมน์ใช้ชื่อเดียวกับไฟล์ Export</p>
            {importPlan.errors.length > 0 && (
              <div className="max-h-72 overflow-auto rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                {importPlan.errors.map((e, i) => (
                  <div key={i}>
                    แถว {e.row}: {e.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!history} title={`ประวัติการแก้ไข: ${history ? cfg.display(history) : ''}`} onClose={() => setHistory(null)} wide>
        {history && <RowHistory table={cfg.table} id={history.id} />}
      </Modal>
    </div>
  );
}

interface ImportPlan {
  fileName: string;
  inserts: { payload: Record<string, unknown>; row: number }[];
  updates: { id: number; payload: Record<string, unknown>; row: number }[];
  errors: { row: number; message: string }[];
}

function RowHistory({ table, id }: { table: string; id: number }) {
  const { data, isLoading } = useQuery({ queryKey: ['audit-row', table, id], queryFn: () => loadAudit({ tableName: table, recordId: String(id) }, 0) });
  if (isLoading) return <Spinner />;
  return (
    <div className="max-h-[60vh] overflow-auto">
      <table className="table-std text-xs">
        <thead>
          <tr>
            <th>เวลา</th>
            <th>ผู้ใช้</th>
            <th>การกระทำ</th>
            <th>การเปลี่ยนแปลง</th>
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((r) => {
            const changes = (r.details?.changes ?? null) as Record<string, { old: unknown; new: unknown }> | null;
            return (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{formatDateTime(r.at)}</td>
                <td>{r.user_name}</td>
                <td>{r.action}</td>
                <td>
                  {changes
                    ? Object.entries(changes).map(([k, v]) => (
                        <div key={k}>
                          <b>{k}</b>: {JSON.stringify(v.old)} → {JSON.stringify(v.new)}
                        </div>
                      ))
                    : r.action === 'insert'
                      ? 'สร้างรายการ'
                      : r.action === 'delete'
                        ? 'ลบรายการ'
                        : ''}
                </td>
              </tr>
            );
          })}
          {!data?.rows.length && (
            <tr>
              <td colSpan={4} className="py-4 text-center text-slate-500">
                ไม่มีประวัติ (ข้อมูลตั้งต้นจากไฟล์ Template ไม่ถูกบันทึกเป็นประวัติ)
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
