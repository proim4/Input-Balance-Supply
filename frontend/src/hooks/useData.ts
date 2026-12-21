import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { loadMasters, loadWeeks } from '../data/api';
import type { Factory, Week } from '../types/db';
import { isoWeekOf } from '../lib/week';
import { useAuth } from './useAuth';

export function useMasters() {
  return useQuery({ queryKey: ['masters'], queryFn: loadMasters, staleTime: 5 * 60_000 });
}

export function useWeeks() {
  return useQuery({ queryKey: ['weeks'], queryFn: loadWeeks, staleTime: 30_000 });
}

/** Factories the user works with in this session: permission ∩ login scope, in-scope + active. */
export function useScopedFactories(): Factory[] {
  const { data } = useMasters();
  const { permittedFactoryIds, scope } = useAuth();
  return useMemo(() => {
    let list = (data?.factories ?? []).filter((f) => f.in_scope && f.status === 'active');
    if (permittedFactoryIds) list = list.filter((f) => permittedFactoryIds.includes(f.id));
    if (scope.regions.length) list = list.filter((f) => f.region_code && scope.regions.includes(f.region_code));
    if (scope.factoryIds.length) {
      const picked = list.filter((f) => scope.factoryIds.includes(f.id));
      if (picked.length) list = picked;
    }
    const order = new Map((data?.regions ?? []).map((r) => [r.code, r.sort_order]));
    return [...list].sort((a, b) => (order.get(a.region_code ?? '') ?? 99) - (order.get(b.region_code ?? '') ?? 99) || a.id - b.id);
  }, [data, permittedFactoryIds, scope]);
}

/** Default week: the current ISO week if it exists, else the latest open, else the latest. */
export function defaultWeek(weeks: Week[] | undefined): Week | undefined {
  if (!weeks?.length) return undefined;
  const now = isoWeekOf(new Date());
  return (
    weeks.find((w) => w.iso_year === now.year && w.week_no === now.week) ??
    weeks.find((w) => w.status === 'open') ??
    weeks[0]
  );
}
