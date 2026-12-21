import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { displayStatus, KpiCard, PageHeader, Spinner, STATUS_META, StatusBadge, ValidationBadge } from '../components/ui';
import { useWeekFactoryParams, WeekSelect } from '../components/WeekFactoryBar';
import { loadWeekStatus } from '../data/api';
import { useAuth } from '../hooks/useAuth';
import { useMasters } from '../hooks/useData';
import { formatDateTime, formatThaiDate, weekLabel } from '../lib/week';

export default function Dashboard() {
  const { week, factories } = useWeekFactoryParams();
  const { isCentral } = useAuth();
  const { data: masters } = useMasters();
  const [statusFilter, setStatusFilter] = useState('');
  const [regionFilter, setRegionFilter] = useState('');
  const [search, setSearch] = useState('');

  const { data: rows = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ['week-status', week?.id],
    queryFn: () => loadWeekStatus(week!.id),
    enabled: !!week,
    refetchInterval: 60_000,
  });

  const scoped = useMemo(() => {
    const ids = new Set(factories.map((f) => f.id));
    return rows.filter((r) => ids.has(r.factory_id)).map((r) => ({ ...r, display: displayStatus(r.status, r.validation_status, r.error_count) }));
  }, [rows, factories]);

  const kpi = useMemo(() => {
    const c = (k: string) => scoped.filter((r) => r.display === k).length;
    return {
      total: scoped.length,
      completed: c('submitted'),
      inProgress: c('in_progress'),
      error: c('error'),
      notStarted: c('not_started'),
      passed: scoped.filter((r) => r.status === 'submitted' && (r.validation_status === 'pass' || r.validation_status === 'warning')).length,
      bsm: scoped.filter((r) => r.bsm020_uploaded_at).length,
    };
  }, [scoped]);

  const filtered = scoped.filter(
    (r) =>
      (!statusFilter || r.display === statusFilter) &&
      (!regionFilter || r.region_code === regionFilter) &&
      (!search || `${r.factory_name} ${r.factory_code ?? ''}`.toLowerCase().includes(search.toLowerCase())),
  );
  const pct = kpi.total ? Math.round((kpi.completed / kpi.total) * 100) : 0;

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle={
          week
            ? `${weekLabel(week)} · ${formatThaiDate(week.start_date)} – ${formatThaiDate(week.end_date)} · รอบการกรอก${week.status === 'open' ? 'เปิดอยู่' : 'ปิดแล้ว 🔒'}${week.deadline ? ` · กำหนดส่ง ${formatDateTime(week.deadline)}` : ''}`
            : 'ยังไม่มีรอบการกรอก'
        }
        actions={
          <>
            <WeekSelect />
            <button className="btn-secondary" onClick={() => void refetch()} disabled={isFetching}>
              ⟳ รีเฟรช
            </button>
          </>
        }
      />
      {!week ? (
        <div className="card p-8 text-center text-slate-600">
          ยังไม่มีรอบการกรอก Supply {isCentral ? <Link className="text-brand-600 underline" to="/settings">สร้างรอบการกรอก (System Settings)</Link> : 'กรุณารอทีมวางแผนกลางสร้างรอบการกรอก'}
        </div>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            <KpiCard label="โรงงานทั้งหมด" value={kpi.total} sub={`นำเข้า BSM020 แล้ว ${kpi.bsm}`} />
            <KpiCard label="กรอกแล้ว (Completed)" value={kpi.completed} tone="text-emerald-600" sub={`${pct}% ของทั้งหมด`} />
            <KpiCard label="กำลังกรอก (In Progress)" value={kpi.inProgress} tone="text-amber-500" />
            <KpiCard label="กรอกไม่ครบ / Error" value={kpi.error} tone="text-red-600" />
            <KpiCard label="ยังไม่กรอก" value={kpi.notStarted} tone="text-slate-500" />
            <KpiCard label="ผ่าน Validation" value={kpi.passed} tone="text-emerald-700" sub="ส่งแล้วและไม่มี Error" />
            <div className="card flex flex-col justify-center px-4 py-3">
              <div className="mb-1 text-xs font-medium text-slate-500">ความคืบหน้า</div>
              <div className="flex h-3 overflow-hidden rounded-full bg-slate-200">
                <div className="bg-emerald-500" style={{ width: `${(kpi.completed / (kpi.total || 1)) * 100}%` }} />
                <div className="bg-amber-400" style={{ width: `${(kpi.inProgress / (kpi.total || 1)) * 100}%` }} />
                <div className="bg-red-500" style={{ width: `${(kpi.error / (kpi.total || 1)) * 100}%` }} />
              </div>
            </div>
          </div>

          <div className="card">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">
              <input className="input w-60" placeholder="ค้นหาโรงงาน..." value={search} onChange={(e) => setSearch(e.target.value)} />
              <select className="input w-auto" value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
                <option value="">ทุกภาค</option>
                {masters?.regions.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.name}
                  </option>
                ))}
              </select>
              <select className="input w-auto" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">ทุกสถานะ</option>
                {Object.entries(STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
              <span className="ml-auto text-xs text-slate-500">{filtered.length} โรงงาน</span>
            </div>
            {isLoading ? (
              <Spinner />
            ) : (
              <div className="overflow-auto">
                <table className="table-std">
                  <thead>
                    <tr>
                      <th>Factory</th>
                      <th>Factory Name</th>
                      <th>ภาค</th>
                      <th>Input Status</th>
                      <th>BSM020 (FC)</th>
                      <th>Last Updated</th>
                      <th>Validation</th>
                      <th>ส่งข้อมูลเมื่อ</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => (
                      <tr key={r.factory_id} className="hover:bg-slate-50">
                        <td className="font-mono text-xs text-slate-600">{r.plant_code ?? r.factory_code}</td>
                        <td className="font-medium">{r.factory_name}</td>
                        <td>{r.region_code}</td>
                        <td>
                          <StatusBadge status={r.display} />
                          {r.reopened_until && new Date(r.reopened_until) > new Date() && (
                            <span className="ml-1 text-xs text-brand-600">เปิดแก้ไขย้อนหลัง</span>
                          )}
                        </td>
                        <td className="text-xs">{r.bsm020_uploaded_at ? formatDateTime(r.bsm020_uploaded_at) : <span className="text-red-600">ยังไม่นำเข้า</span>}</td>
                        <td className="text-xs">
                          {formatDateTime(r.updated_at)}
                          {r.updated_by_name && <div className="text-slate-400">{r.updated_by_name}</div>}
                        </td>
                        <td>
                          <ValidationBadge v={r.validation_status} errors={r.error_count} warnings={r.warning_count} />
                        </td>
                        <td className="text-xs">
                          {formatDateTime(r.submitted_at)}
                          {r.submitted_by_name && <div className="text-slate-400">{r.submitted_by_name}</div>}
                        </td>
                        <td>
                          <Link className="btn-secondary px-2 py-1 text-xs" to={`/input?week=${week.id}&factory=${r.factory_id}`}>
                            เปิด
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
