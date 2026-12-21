import { useQuery } from '@tanstack/react-query';
import { buildEngineInput, cellsFromDb, daysFromDb, demandFromBsm, factoryContext, type FactoryCalcContext } from '../engine/build';
import { calculate } from '../engine/calc';
import type { EngineInput, EngineResult } from '../engine/types';
import { countBySeverity, type Issue, validateWeek } from '../engine/validate';
import { weekDates } from '../lib/week';
import type { Factory, WarehouseYield, Week, WeeklyInput } from '../types/db';
import { type Bsm020DbRow, loadSettingsFor, loadWeekAll, loadYieldsFor, type Masters } from './api';

export interface FactoryWeekCalc {
  factory: Factory;
  weeklyInput: WeeklyInput | undefined;
  ctx: FactoryCalcContext;
  input: EngineInput;
  result: EngineResult;
  bsm020: Bsm020DbRow[];
  issues: Issue[];
  counts: { error: number; warning: number; info: number };
}

/** Load and calculate a whole week for many factories (same engine as the input page). */
export async function computeWeek(week: Week, factories: Factory[], masters: Masters): Promise<{ list: FactoryWeekCalc[]; yields: WarehouseYield[] }> {
  const ids = factories.map((f) => f.id);
  const [all, yields, settings] = await Promise.all([
    loadWeekAll(week.id, ids),
    loadYieldsFor(masters.factories.map((f) => f.warehouse_name)),
    loadSettingsFor(ids),
  ]);
  const dates = weekDates(week.start_date);
  const list = factories.map((factory) => {
    const wi = all.inputs.find((i) => i.factory_id === factory.id);
    const ctx = factoryContext(factory, masters.products, yields, settings, masters.rules, masters.params);
    const days = all.days.filter((d) => d.weekly_input_id === wi?.id);
    const cells = all.cells.filter((c) => c.weekly_input_id === wi?.id);
    const bsm020 = all.bsm020.filter((b) => b.factory_id === factory.id);
    const input = buildEngineInput(ctx, dates, daysFromDb(days), cellsFromDb(ctx.products, cells), demandFromBsm(bsm020));
    const result = calculate(input);
    const issues = validateWeek(input, result, { hasDemandData: bsm020.length > 0 });
    return { factory, weeklyInput: wi, ctx, input, result, bsm020, issues, counts: countBySeverity(issues) };
  });
  return { list, yields };
}

export function useWeekCompute(week: Week | undefined, factories: Factory[], masters: Masters | undefined, enabled = true) {
  return useQuery({
    queryKey: ['week-compute', week?.id, factories.map((f) => f.id).join(',')],
    queryFn: () => computeWeek(week!, factories, masters!),
    enabled: enabled && !!week && !!masters && factories.length > 0,
    staleTime: 30_000,
  });
}
