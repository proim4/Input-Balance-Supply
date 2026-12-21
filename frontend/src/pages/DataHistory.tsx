import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, PageHeader, Spinner } from '../components/ui';
import { useWeekFactoryParams, WeekSelect } from '../components/WeekFactoryBar';
import { type AuditFilter, loadAudit, loadVersions, loadWeekStatus } from '../data/api';
import { DAY_NAMES_EN } from '../engine/types';
import { FIELD_LABELS } from '../engine/validate';
import { useAuth } from '../hooks/useAuth';
import { useMasters } from '../hooks/useData';
import { errorMessage } from '../lib/supabase';
import { formatDateTime } from '../lib/week';
import type { AuditEntry } from '../types/db';

const ACTIONS: Record<string, string> = {
  cell: 'แก้ไขข้อมูล',
  submit: 'ส่งข้อมูล',
  import: 'นำเข้าไฟล์',
  insert: 'เพิ่ม Master',
  update: 'แก้ไข Master',
  delete: 'ลบ Master',
  lock: 'ปิดรอบ',
  unlock: 'เปิดรอบ',
  reopen: 'เปิดสิทธิ์ย้อนหลัง',
  create_week: 'สร้างรอบ',
  create_user: 'สร้างผู้ใช้',
  update_user: 'แก้ไขผู้ใช้',
  bootstrap_admin: 'สร้าง Admin แรก',
};

export default function DataHistory() {
  const { week, factory, factories } = useWeekFactoryParams();
  const { isAdmin } = useAuth();
  const { data: masters } = useMasters();
  const [f, setF] = useState<AuditFilter>({});
  const [page, setPage] = useState(0);
  const [tab, setTab] = useState<'audit' | 'versions'>('audit');
  const [detail, setDetail] = useState<AuditEntry | null>(null);

  const filter: AuditFilter = { ...f, weekId: f.weekId === undefined ? week?.id : f.weekId, factoryId: factory?.id ?? null };
  const { data, isLoading, error } = useQuery({
    queryKey: ['audit', filter, page],
    queryFn: () => loadAudit(filter, page),
    enabled: tab === 'audit',
  });
  const factoryName = (id: number | null) => masters?.factories.find((x) => x.id === id)?.name ?? (id ? `#${id}` : '');
  const set = (k: keyof AuditFilter, v: string | number | null) => {
    setPage(0);
    setF((p) => ({ ...p, [k]: v === '' ? null : v }));
  };
  const pages = Math.max(1, Math.ceil((data?.count ?? 0) / 100));

  return (
    <div>
      <PageHeader title="Data History" subtitle="Audit Log ทุกการเปลี่ยนแปลง (ใคร · เมื่อไร · ค่าเดิม · ค่าใหม่) และ Version ที่ส่งข้อมูล" />
      <div className="mb-3 flex gap-1">
        {(['audit', 'versions'] as const).map((t) => (
          <button key={t} className={tab === t ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(t)}>
            {t === 'audit' ? 'Audit Log' : 'Version History'}
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <WeekSelect withFactory allowAllFactories />
        {tab === 'audit' && (
          <>
            <label className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={f.weekId === null} onChange={(e) => set('weekId', e.target.checked ? null : (week?.id ?? null))} />
              ทุกสัปดาห์ / Master
            </label>
            <select className="input w-auto" value={f.action ?? ''} onChange={(e) => set('action', e.target.value)}>
              <option value="">ทุกการกระทำ</option>
              {Object.entries(ACTIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <input className="input w-36" placeholder="ผู้ใช้" value={f.user ?? ''} onChange={(e) => set('user', e.target.value)} />
            <input className="input w-48" placeholder="สินค้า" value={f.product ?? ''} onChange={(e) => set('product', e.target.value)} />
            <input className="input w-auto" type="date" value={f.from ?? ''} onChange={(e) => set('from', e.target.value)} />
            <span>–</span>
            <input className="input w-auto" type="date" value={f.to ?? ''} onChange={(e) => set('to', e.target.value)} />
          </>
        )}
      </div>

      {tab === 'versions' ? (
        <Versions weekId={week?.id} factoryIds={factory ? [factory.id] : factories.map((x) => x.id)} factoryName={factoryName} />
      ) : isLoading ? (
        <Spinner />
      ) : error ? (
        <div className="text-red-600">{errorMessage(error)}</div>
      ) : (
        <div className="card overflow-auto">
          <table className="table-std">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>ผู้ใช้</th>
                <th>การกระทำ</th>
                <th>โรงงาน / ตาราง</th>
                <th>สินค้า</th>
                <th>วัน</th>
                <th>ช่อง</th>
                <th className="text-right">ค่าเดิม</th>
                <th className="text-right">ค่าใหม่</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data?.rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{formatDateTime(r.at)}</td>
                  <td>{r.user_name}</td>
                  <td>{ACTIONS[r.action] ?? r.action}</td>
                  <td>{r.factory_id ? factoryName(r.factory_id) : r.table_name}</td>
                  <td className="max-w-56 truncate" title={r.product_code ?? ''}>
                    {r.product_code}
                  </td>
                  <td>{r.day_idx !== null ? DAY_NAMES_EN[r.day_idx]?.slice(0, 3) : ''}</td>
                  <td>{r.field ? (FIELD_LABELS[r.field] ?? r.field) : ''}</td>
                  <td className="text-right text-slate-500">{r.old_value}</td>
                  <td className="text-right font-medium">{r.new_value}</td>
                  <td>
                    {r.details && (
                      <button className="text-xs text-brand-600 hover:underline" onClick={() => setDetail(r)}>
                        รายละเอียด
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!data?.rows.length && (
                <tr>
                  <td colSpan={10} className="py-6 text-center text-slate-500">
                    ไม่พบรายการ{!isAdmin && ' (แสดงเฉพาะโรงงานที่คุณมีสิทธิ์)'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-3 py-2 text-sm">
            {data?.count ?? 0} รายการ · หน้า {page + 1}/{pages}
            <button className="btn-secondary px-2 py-1" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              ‹
            </button>
            <button className="btn-secondary px-2 py-1" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
              ›
            </button>
          </div>
        </div>
      )}
      <Modal open={!!detail} title="รายละเอียด" onClose={() => setDetail(null)}>
        <pre className="max-h-[60vh] overflow-auto rounded bg-slate-50 p-3 text-xs whitespace-pre-wrap">{JSON.stringify(detail?.details, null, 2)}</pre>
      </Modal>
    </div>
  );
}

function Versions({ weekId, factoryIds, factoryName }: { weekId?: number; factoryIds: number[]; factoryName: (id: number) => string }) {
  const { data: status = [] } = useQuery({ queryKey: ['week-status', weekId], queryFn: () => loadWeekStatus(weekId!), enabled: !!weekId });
  const inputs = status.filter((s) => factoryIds.includes(s.factory_id) && s.weekly_input_id);
  const [sel, setSel] = useState<number | null>(null);
  const current = sel ?? inputs[0]?.weekly_input_id ?? null;
  const { data: versions = [], isLoading } = useQuery({ queryKey: ['versions', current], queryFn: () => loadVersions(current!), enabled: !!current });
  return (
    <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
      <div className="card max-h-[70vh] overflow-auto">
        {inputs.map((s) => (
          <button
            key={s.factory_id}
            className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm ${current === s.weekly_input_id ? 'bg-brand-50 font-semibold' : 'hover:bg-slate-50'}`}
            onClick={() => setSel(s.weekly_input_id)}
          >
            {factoryName(s.factory_id)}
            <div className="text-xs font-normal text-slate-500">version ปัจจุบัน {s.version ?? '-'}</div>
          </button>
        ))}
      </div>
      <div className="card overflow-auto">
        {isLoading ? (
          <Spinner />
        ) : (
          <table className="table-std">
            <thead>
              <tr>
                <th>Version</th>
                <th>การกระทำ</th>
                <th>โดย</th>
                <th>เวลา</th>
                <th>เซลล์ที่กรอก</th>
                <th>Issues</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td className="font-semibold">{v.version}</td>
                  <td>{v.action}</td>
                  <td>{v.created_by_name}</td>
                  <td>{formatDateTime(v.created_at)}</td>
                  <td>{v.inputs?.cells?.length ?? 0}</td>
                  <td>{Array.isArray(v.issues) ? v.issues.length : 0}</td>
                </tr>
              ))}
              {!versions.length && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    ยังไม่มี Version ที่ส่งข้อมูล (สร้างเมื่อกด Submit)
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
