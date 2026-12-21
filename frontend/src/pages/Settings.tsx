import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { displayStatus, PageHeader, StatusBadge, useConfirm, useToast } from '../components/ui';
import { createWeek, loadWeekStatus, reopenWeeklyInput, setWeekStatus } from '../data/api';
import { useAuth } from '../hooks/useAuth';
import { useWeeks } from '../hooks/useData';
import { errorMessage } from '../lib/supabase';
import { formatDateTime, formatThaiDate, isoWeekOf, mondayOfIsoWeek, addDays, weekLabel } from '../lib/week';
import type { Week } from '../types/db';

export default function Settings() {
  const { isAdmin } = useAuth();
  const { data: weeks = [], refetch } = useWeeks();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const next = isoWeekOf(new Date(Date.now() + 7 * 864e5));
  const [year, setYear] = useState(next.year);
  const [weekNo, setWeekNo] = useState(next.week);
  const [deadline, setDeadline] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Week | null>(null);

  let preview = '';
  try {
    const mon = mondayOfIsoWeek(year, weekNo);
    preview = `${formatThaiDate(mon)} – ${formatThaiDate(addDays(mon, 6))}`;
  } catch {
    preview = '-';
  }

  const create = async () => {
    setBusy(true);
    try {
      await createWeek(year, weekNo, deadline ? new Date(deadline).toISOString() : null, note || null);
      toast('success', `สร้าง/อัปเดตรอบ WK${String(weekNo).padStart(2, '0')}/${year} แล้ว — สร้างรายการกรอกให้ทุกโรงงานในรอบอัตโนมัติ`);
      await refetch();
      void qc.invalidateQueries({ queryKey: ['week-status'] });
    } catch (e) {
      toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (w: Week) => {
    const closing = w.status === 'open';
    const ok = await confirm({
      title: closing ? 'ปิดรอบการกรอก (Lock)' : 'เปิดรอบการกรอกอีกครั้ง',
      message: closing
        ? `ปิด ${weekLabel(w)}: Factory User และ Central Planning จะแก้ไขข้อมูลไม่ได้ (Admin ยังแก้ไขได้ หรือเปิดสิทธิ์ย้อนหลังรายโรงงาน)`
        : `เปิด ${weekLabel(w)} ให้ทุกโรงงานแก้ไขได้อีกครั้ง`,
      confirmText: closing ? 'ปิดรอบ' : 'เปิดรอบ',
      danger: closing,
    });
    if (!ok) return;
    try {
      await setWeekStatus(w.id, closing ? 'closed' : 'open');
      await refetch();
      toast('success', closing ? 'ปิดรอบแล้ว' : 'เปิดรอบแล้ว');
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="System Settings" subtitle="รอบการกรอก (Week) · การล็อกรอบ · สิทธิ์แก้ไขย้อนหลัง" />
      <div className="card p-4">
        <h2 className="mb-3 font-semibold">สร้างรอบการกรอกใหม่</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label>
            <span className="label">ปี (ISO)</span>
            <input className="input w-24" type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} />
          </label>
          <label>
            <span className="label">Week No.</span>
            <input className="input w-20" type="number" min={1} max={53} value={weekNo} onChange={(e) => setWeekNo(Number(e.target.value))} />
          </label>
          <div className="pb-2 text-sm text-slate-600">{preview}</div>
          <label>
            <span className="label">กำหนดส่ง (ไม่บังคับ)</span>
            <input className="input" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </label>
          <label className="min-w-60 flex-1">
            <span className="label">หมายเหตุ</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="btn-primary" onClick={() => void create()} disabled={busy}>
            สร้างรอบ
          </button>
        </div>
      </div>

      <div className="card overflow-hidden">
        <table className="table-std">
          <thead>
            <tr>
              <th>Week</th>
              <th>ช่วงวันที่</th>
              <th>กำหนดส่ง</th>
              <th>สถานะ</th>
              <th>หมายเหตุ</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.id} className={selected?.id === w.id ? 'bg-brand-50' : ''}>
                <td className="font-semibold">{weekLabel(w)}</td>
                <td>
                  {formatThaiDate(w.start_date)} – {formatThaiDate(w.end_date)}
                </td>
                <td>{formatDateTime(w.deadline)}</td>
                <td>{w.status === 'open' ? <span className="text-emerald-700">เปิด</span> : <span className="text-slate-600">🔒 ปิด {formatDateTime(w.closed_at)}</span>}</td>
                <td className="text-slate-500">{w.note}</td>
                <td className="space-x-2 text-right whitespace-nowrap">
                  <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setSelected(selected?.id === w.id ? null : w)}>
                    รายโรงงาน
                  </button>
                  {isAdmin && (
                    <button className={`${w.status === 'open' ? 'btn-danger' : 'btn-secondary'} px-2 py-1 text-xs`} onClick={() => void toggle(w)}>
                      {w.status === 'open' ? 'ปิดรอบ' : 'เปิดรอบ'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!weeks.length && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">
                  ยังไม่มีรอบการกรอก
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {selected && <WeekFactories week={selected} canReopen={isAdmin} />}
    </div>
  );
}

function WeekFactories({ week, canReopen }: { week: Week; canReopen: boolean }) {
  const toast = useToast();
  const { data: rows = [], refetch } = useQuery({ queryKey: ['week-status', week.id], queryFn: () => loadWeekStatus(week.id) });
  const [until, setUntil] = useState(() => {
    const d = new Date(Date.now() + 2 * 864e5);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  });
  const reopen = async (id: number | null, clear = false) => {
    if (!id) return;
    try {
      await reopenWeeklyInput(id, clear ? null : new Date(until).toISOString());
      toast('success', clear ? 'ยกเลิกสิทธิ์แก้ไขย้อนหลังแล้ว' : 'เปิดสิทธิ์แก้ไขย้อนหลังแล้ว');
      await refetch();
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3">
        <h2 className="font-semibold">{weekLabel(week)} — รายโรงงาน</h2>
        {canReopen && (
          <label className="ml-auto flex items-center gap-2 text-sm">
            เปิดสิทธิ์แก้ไขย้อนหลังถึง
            <input className="input w-auto" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
        )}
      </div>
      <table className="table-std">
        <thead>
          <tr>
            <th>ภาค</th>
            <th>โรงงาน</th>
            <th>สถานะ</th>
            <th>Version</th>
            <th>แก้ไขล่าสุด</th>
            <th>สิทธิ์แก้ไขย้อนหลัง</th>
            {canReopen && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.factory_id}>
              <td>{r.region_code}</td>
              <td>{r.factory_name}</td>
              <td>
                <StatusBadge status={displayStatus(r.status, r.validation_status, r.error_count)} />
              </td>
              <td>{r.version ?? '-'}</td>
              <td>
                {formatDateTime(r.updated_at)} {r.updated_by_name && <span className="text-slate-500">· {r.updated_by_name}</span>}
              </td>
              <td>{r.reopened_until && new Date(r.reopened_until) > new Date() ? `ถึง ${formatDateTime(r.reopened_until)}` : '-'}</td>
              {canReopen && (
                <td className="space-x-2 text-right whitespace-nowrap">
                  <button className="btn-secondary px-2 py-1 text-xs" onClick={() => void reopen(r.weekly_input_id)}>
                    เปิดสิทธิ์
                  </button>
                  {r.reopened_until && (
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => void reopen(r.weekly_input_id, true)}>
                      ยกเลิก
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
