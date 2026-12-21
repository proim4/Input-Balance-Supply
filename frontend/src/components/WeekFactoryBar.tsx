import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { defaultWeek, useScopedFactories, useWeeks } from '../hooks/useData';
import { formatThaiDate, weekLabel } from '../lib/week';
import type { Factory, Week } from '../types/db';

/** Week (and optionally factory) selection kept in the URL (?week=&factory=) so it is shared across pages. */
export function useWeekFactoryParams(): { week: Week | undefined; factory: Factory | undefined; weeks: Week[]; factories: Factory[] } {
  const [params, setParams] = useSearchParams();
  const { data: weeks = [] } = useWeeks();
  const factories = useScopedFactories();
  const weekId = Number(params.get('week')) || undefined;
  const factoryId = Number(params.get('factory')) || undefined;
  const week = weeks.find((w) => w.id === weekId) ?? defaultWeek(weeks);
  const factory = factories.find((f) => f.id === factoryId);
  useEffect(() => {
    if (week && week.id !== weekId) {
      const p = new URLSearchParams(params);
      p.set('week', String(week.id));
      setParams(p, { replace: true });
    }
  }, [week, weekId, params, setParams]);
  return { week, factory, weeks, factories };
}

export function WeekSelect({ withFactory = false, allowAllFactories = false }: { withFactory?: boolean; allowAllFactories?: boolean }) {
  const [params, setParams] = useSearchParams();
  const { week, factory, weeks, factories } = useWeekFactoryParams();
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className="input w-auto" value={week?.id ?? ''} onChange={(e) => set('week', e.target.value)}>
        {!weeks.length && <option value="">ยังไม่มีรอบการกรอก</option>}
        {weeks.map((w) => (
          <option key={w.id} value={w.id}>
            {weekLabel(w)} ({formatThaiDate(w.start_date)} – {formatThaiDate(w.end_date)}) {w.status === 'closed' ? '🔒' : ''}
          </option>
        ))}
      </select>
      {withFactory && (
        <select className="input w-auto max-w-[22rem]" value={factory?.id ?? ''} onChange={(e) => set('factory', e.target.value)}>
          <option value="">{allowAllFactories ? 'ทุกโรงงาน' : '— เลือกโรงงาน —'}</option>
          {factories.map((f) => (
            <option key={f.id} value={f.id}>
              {f.region_code} · {f.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
