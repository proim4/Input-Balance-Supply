import type { Bsm020Row } from '../engine/bsm020';
import { fetchAll, supabase } from '../lib/supabase';
import type {
  AuditEntry,
  CalcParameterRow,
  Factory,
  FactoryProductSetting,
  Product,
  Region,
  TransformRuleRow,
  Week,
  WeekFactoryStatus,
  WeeklyInput,
  WeeklyInputCell,
  WeeklyInputDay,
  WarehouseYield,
} from '../types/db';

async function q<T>(p: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw error;
  return data as T;
}

// ------------------------------------------------------------------ masters
export interface Masters {
  regions: Region[];
  factories: Factory[];
  products: Product[];
  rules: TransformRuleRow[];
  params: CalcParameterRow[];
}

export async function loadMasters(): Promise<Masters> {
  const [regions, factories, products, rules, params] = await Promise.all([
    q<Region[]>(supabase.from('regions').select('*').order('sort_order')),
    q<Factory[]>(supabase.from('factories').select('*').order('id')),
    q<Product[]>(supabase.from('products').select('*').order('sort_order')),
    q<TransformRuleRow[]>(supabase.from('transform_rules').select('*').order('id')),
    q<CalcParameterRow[]>(supabase.from('calc_parameters').select('*')),
  ]);
  return { regions, factories, products, rules, params };
}

export async function loadYieldsFor(warehouseNames: string[]): Promise<WarehouseYield[]> {
  if (!warehouseNames.length) return [];
  return fetchAll<WarehouseYield>((from, to) =>
    supabase
      .from('warehouse_yields')
      .select('warehouse_name,product_for_plan10,yield_pct,status')
      .in('warehouse_name', warehouseNames)
      .order('id')
      .range(from, to),
  );
}

export async function loadSettingsFor(factoryIds: number[]): Promise<FactoryProductSetting[]> {
  if (!factoryIds.length) return [];
  return q(supabase.from('factory_product_settings').select('factory_id,product_code,yield_override,trim_yield,status').in('factory_id', factoryIds));
}

// ------------------------------------------------------------------ weeks
export const loadWeeks = () =>
  q<Week[]>(supabase.from('weeks').select('*').order('iso_year', { ascending: false }).order('week_no', { ascending: false }));

export const createWeek = (year: number, week: number, deadline: string | null, note: string | null) =>
  q<number>(supabase.rpc('create_week', { p_year: year, p_week: week, p_deadline: deadline, p_note: note }));

export const setWeekStatus = (weekId: number, status: 'open' | 'closed') =>
  q(supabase.rpc('set_week_status', { p_week_id: weekId, p_status: status }));

export const reopenWeeklyInput = (id: number, until: string | null) =>
  q(supabase.rpc('reopen_weekly_input', { p_id: id, p_until: until }));

export const loadWeekStatus = (weekId: number) =>
  q<WeekFactoryStatus[]>(supabase.from('v_week_factory_status').select('*').eq('week_id', weekId).order('region_sort').order('factory_id'));

// ------------------------------------------------------------------ weekly input
export interface WeeklyBundle {
  input: WeeklyInput;
  days: WeeklyInputDay[];
  cells: WeeklyInputCell[];
  bsm020: Bsm020DbRow[];
  canEdit: boolean;
}
export type Bsm020DbRow = Bsm020Row & { id?: number; row_no: number };

export async function loadWeeklyBundle(weekId: number, factoryId: number): Promise<WeeklyBundle> {
  const id = await q<number>(supabase.rpc('ensure_weekly_input', { p_week_id: weekId, p_factory_id: factoryId }));
  const [input, days, cells, bsm020, canEdit] = await Promise.all([
    q<WeeklyInput>(supabase.from('weekly_inputs').select('*').eq('id', id).single()),
    q<WeeklyInputDay[]>(supabase.from('weekly_input_days').select('day_idx,carcass_weight,pigs_used').eq('weekly_input_id', id)),
    fetchAll<WeeklyInputCell>((from, to) =>
      supabase
        .from('weekly_input_cells')
        .select('product_code,day_idx,change_amount,supply_add,demand_add,remark_demand,transform,buffer,remark')
        .eq('weekly_input_id', id)
        .range(from, to),
    ),
    loadBsm020(weekId, [factoryId]),
    q<boolean>(supabase.rpc('can_edit_weekly_input', { p_id: id })),
  ]);
  return { input, days, cells, bsm020, canEdit };
}

export const loadBsm020 = (weekId: number, factoryIds: number[]) =>
  fetchAll<Bsm020DbRow & { factory_id: number }>((from, to) =>
    supabase.from('bsm020_rows').select('*').eq('week_id', weekId).in('factory_id', factoryIds).order('factory_id').order('row_no').range(from, to),
  );

export interface SaveResult {
  version: number;
  status: string;
  updated_at: string;
  changes: number;
}

export const saveWeeklyInput = (
  id: number,
  expectedVersion: number,
  days: WeeklyInputDay[],
  cells: WeeklyInputCell[],
  errorCount: number | null,
  warningCount: number | null,
) =>
  q<SaveResult>(
    supabase.rpc('save_weekly_input', {
      p_id: id,
      p_expected_version: expectedVersion,
      p_days: days,
      p_cells: cells,
      p_error_count: errorCount,
      p_warning_count: warningCount,
    }),
  );

export const submitWeeklyInput = (id: number, expectedVersion: number, results: unknown, issues: unknown, errorCount: number, warningCount: number) =>
  q<SaveResult>(
    supabase.rpc('submit_weekly_input', {
      p_id: id,
      p_expected_version: expectedVersion,
      p_results: results,
      p_issues: issues,
      p_error_count: errorCount,
      p_warning_count: warningCount,
    }),
  );

export const importBsm020 = (weekId: number, factoryId: number, fileName: string, rows: Bsm020DbRow[]) =>
  q<number>(supabase.rpc('import_bsm020', { p_week_id: weekId, p_factory_id: factoryId, p_file_name: fileName, p_rows: rows }));

/** All weekly inputs (+days/cells) of a week for the given factories — Factory Overview / combined export. */
export async function loadWeekAll(weekId: number, factoryIds: number[]) {
  const inputs = await q<WeeklyInput[]>(supabase.from('weekly_inputs').select('*').eq('week_id', weekId).in('factory_id', factoryIds));
  const ids = inputs.map((i) => i.id);
  const [days, cells, bsm020] = await Promise.all([
    ids.length
      ? fetchAll<WeeklyInputDay & { weekly_input_id: number }>((from, to) =>
          supabase.from('weekly_input_days').select('*').in('weekly_input_id', ids).range(from, to),
        )
      : Promise.resolve([]),
    ids.length
      ? fetchAll<WeeklyInputCell & { weekly_input_id: number }>((from, to) =>
          supabase.from('weekly_input_cells').select('*').in('weekly_input_id', ids).order('weekly_input_id').range(from, to),
        )
      : Promise.resolve([]),
    loadBsm020(weekId, factoryIds),
  ]);
  return { inputs, days, cells, bsm020 };
}

// ------------------------------------------------------------------ history
export interface AuditFilter {
  weekId?: number | null;
  factoryId?: number | null;
  action?: string | null;
  user?: string | null;
  product?: string | null;
  from?: string | null;
  to?: string | null;
  tableName?: string | null;
  recordId?: string | null;
}
export async function loadAudit(f: AuditFilter, page: number, pageSize = 100) {
  let query = supabase.from('audit_log').select('*', { count: 'exact' }).order('at', { ascending: false });
  if (f.weekId) query = query.eq('week_id', f.weekId);
  if (f.factoryId) query = query.eq('factory_id', f.factoryId);
  if (f.action) query = query.eq('action', f.action);
  if (f.user) query = query.ilike('user_name', `%${f.user}%`);
  if (f.product) query = query.ilike('product_code', `%${f.product}%`);
  if (f.tableName) query = query.eq('table_name', f.tableName);
  if (f.recordId) query = query.eq('record_id', f.recordId);
  if (f.from) query = query.gte('at', f.from);
  if (f.to) query = query.lte('at', `${f.to}T23:59:59`);
  const { data, error, count } = await query.range(page * pageSize, page * pageSize + pageSize - 1);
  if (error) throw error;
  return { rows: (data ?? []) as AuditEntry[], count: count ?? 0 };
}

export interface VersionRow {
  id: number;
  version: number;
  action: string;
  inputs: { days: WeeklyInputDay[]; cells: WeeklyInputCell[] };
  results: unknown;
  issues: unknown;
  created_by_name: string | null;
  created_at: string;
}
export const loadVersions = (weeklyInputId: number) =>
  q<VersionRow[]>(supabase.from('weekly_input_versions').select('*').eq('weekly_input_id', weeklyInputId).order('created_at', { ascending: false }));

// ------------------------------------------------------------------ users (Edge Function)
export async function manageUsers<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('manage-users', { body });
  if (error) {
    // surface the function's own error message
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      const j = await ctx.json().catch(() => null);
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}
