import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { displayStatus, PageHeader, Spinner, StatusBadge, useToast, ValidationBadge } from '../components/ui';
import { useWeekFactoryParams, WeekSelect } from '../components/WeekFactoryBar';
import { useWeekCompute } from '../data/weekCompute';
import { DAY_NAMES_EN } from '../engine/types';
import { formatXl, isXlError } from '../engine/xl';
import { useMasters } from '../hooks/useData';
import { exportAllFactories } from '../lib/excel/exporter';
import { errorMessage } from '../lib/supabase';
import { formatDdMm, weekDates } from '../lib/week';

type Metric = 'finalSupply' | 'fc' | 'supplyMinusFc' | 'supplyDefault';
const METRICS: { key: Metric; label: string }[] = [
  { key: 'finalSupply', label: 'Final Supply' },
  { key: 'supplyDefault', label: 'Supply Default' },
  { key: 'fc', label: 'FC' },
  { key: 'supplyMinusFc', label: 'Supply-FC' },
];

export default function FactoryOverview() {
  const { week, factories } = useWeekFactoryParams();
  const { data: masters } = useMasters();
  const toast = useToast();
  const { data, isLoading, error, refetch, isFetching } = useWeekCompute(week, factories, masters);
  const [metric, setMetric] = useState<Metric>('finalSupply');
  const [product, setProduct] = useState('');
  const [exporting, setExporting] = useState('');

  const dates = week ? weekDates(week.start_date) : [];
  const products = data?.list[0]?.input.products ?? [];

  const rows = useMemo(
    () =>
      (data?.list ?? []).map((c) => {
        const perDay = Array.from({ length: 7 }, (_, d) => {
          let s = 0;
          let err = false;
          for (const p of c.input.products) {
            if (product && p.code !== product) continue;
            const v = (c.result.cells[p.code][d] as unknown as Record<string, unknown>)[metric];
            if (isXlError(v as never)) err = true;
            else if (typeof v === 'number') s += v;
          }
          return err ? null : s;
        });
        return { c, perDay, total: perDay.reduce<number>((a, b) => a + (b ?? 0), 0) };
      }),
    [data, metric, product],
  );
  const dayTotals = Array.from({ length: 7 }, (_, d) => rows.reduce((s, r) => s + (r.perDay[d] ?? 0), 0));

  const exportAll = async () => {
    if (!data || !week || !masters) return;
    try {
      setExporting('0');
      await exportAllFactories(
        data.list.map((c) => ({ week, factory: c.factory, factories: masters.factories, ctx: c.ctx, input: c.input, result: c.result, bsm020: c.bsm020, yields: data.yields })),
        week,
        (n, t) => setExporting(`${n}/${t}`),
      );
    } catch (e) {
      toast('error', errorMessage(e));
    } finally {
      setExporting('');
    }
  };

  return (
    <div>
      <PageHeader
        title="Factory Overview"
        subtitle="ภาพรวมผลคำนวณของทุกโรงงานในสัปดาห์ (คำนวณด้วย Engine เดียวกับหน้ากรอกข้อมูล)"
        actions={
          <>
            <button className="btn-secondary" onClick={() => void refetch()} disabled={isFetching}>
              {isFetching ? 'กำลังโหลด...' : 'รีเฟรช'}
            </button>
            <button className="btn-primary" onClick={() => void exportAll()} disabled={!data || !!exporting}>
              {exporting ? `กำลังสร้างไฟล์ ${exporting}` : `Export ทุกโรงงาน (${factories.length}) .zip`}
            </button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <WeekSelect />
        <select className="input w-auto" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
          {METRICS.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
        <select className="input w-auto max-w-[24rem]" value={product} onChange={(e) => setProduct(e.target.value)}>
          <option value="">ทุกสินค้า (รวม)</option>
          {products.map((p) => (
            <option key={p.code} value={p.code}>
              {p.code}
            </option>
          ))}
        </select>
      </div>
      {isLoading ? (
        <Spinner label="กำลังคำนวณทุกโรงงาน..." />
      ) : error ? (
        <div className="text-red-600">{errorMessage(error)}</div>
      ) : (
        <div className="card overflow-auto">
          <table className="table-std">
            <thead>
              <tr>
                <th>ภาค</th>
                <th>โรงงาน</th>
                <th>สถานะ</th>
                <th>Validation</th>
                <th>BSM020</th>
                {dates.map((d, i) => (
                  <th key={d} className="text-right">
                    {DAY_NAMES_EN[i].slice(0, 3)} {formatDdMm(d)}
                  </th>
                ))}
                <th className="text-right">รวม</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ c, perDay, total }) => (
                <tr key={c.factory.id}>
                  <td>{c.factory.region_code}</td>
                  <td>
                    <Link className="text-brand-600 hover:underline" to={`/input?week=${week?.id}&factory=${c.factory.id}`}>
                      {c.factory.name}
                    </Link>
                  </td>
                  <td>
                    <StatusBadge status={displayStatus(c.weeklyInput?.status ?? 'not_started', c.counts.error ? 'error' : null, c.counts.error)} />
                  </td>
                  <td>
                    <ValidationBadge v={c.counts.error ? 'error' : c.counts.warning ? 'warning' : 'pass'} errors={c.counts.error} warnings={c.counts.warning} />
                  </td>
                  <td>{c.bsm020.length ? `${c.bsm020.length} แถว` : <span className="text-red-600">ไม่มี</span>}</td>
                  {perDay.map((v, d) => (
                    <td key={d} className={`text-right tabular-nums ${v !== null && v < -0.5 ? 'text-red-600' : ''}`}>
                      {v === null ? <span className="text-red-600">#ERR</span> : formatXl(v)}
                    </td>
                  ))}
                  <td className="text-right font-semibold tabular-nums">{formatXl(total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-slate-50 font-semibold">
                <td colSpan={5}>รวม {rows.length} โรงงาน</td>
                {dayTotals.map((v, d) => (
                  <td key={d} className="text-right tabular-nums">
                    {formatXl(v)}
                  </td>
                ))}
                <td className="text-right tabular-nums">{formatXl(dayTotals.reduce((a, b) => a + b, 0))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
