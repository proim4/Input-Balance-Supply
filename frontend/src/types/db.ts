export type Role = 'admin' | 'central' | 'factory';
export type InputStatus = 'not_started' | 'in_progress' | 'submitted';
export type ValidationStatus = 'pass' | 'warning' | 'error' | null;

export interface Profile {
  id: string;
  username: string;
  display_name: string | null;
  role: Role;
  status: 'active' | 'inactive';
}

export interface Region {
  id: number;
  code: string;
  name: string;
  sort_order: number;
  status: string;
}

export interface Factory {
  id: number;
  code: string | null;
  plant_code: string | null;
  name: string;
  warehouse_name: string;
  nickname: string | null;
  region_code: string | null;
  in_scope: boolean;
  status: 'active' | 'inactive';
}

export interface Product {
  id: number;
  code: string;
  product_for_plan8: string | null;
  product_for_plan10: string;
  product_group_id: string | null;
  sort_order: number;
  is_template_row: boolean;
  is_group_head: boolean;
  head_code: string | null;
  default_trim_yield: number | null;
  yield_fg_adj_override: number | null;
  status: 'active' | 'inactive';
}

export interface WarehouseYield {
  warehouse_name: string;
  product_for_plan10: string;
  yield_pct: number;
  status: string;
}

export interface FactoryProductSetting {
  factory_id: number;
  product_code: string;
  yield_override: number | null;
  trim_yield: number | null;
  status: string;
}

export interface TransformRuleRow {
  target_code: string;
  source_code: string;
  factor: number;
  status: string;
}

export interface CalcParameterRow {
  code: string;
  value: string;
  status: string;
}

export interface Week {
  id: number;
  iso_year: number;
  week_no: number;
  start_date: string;
  end_date: string;
  status: 'open' | 'closed';
  deadline: string | null;
  note: string | null;
  closed_at: string | null;
}

export interface WeeklyInput {
  id: number;
  week_id: number;
  factory_id: number;
  status: InputStatus;
  version: number;
  validation_status: ValidationStatus;
  error_count: number;
  warning_count: number;
  reopened_until: string | null;
  submitted_at: string | null;
  updated_at: string | null;
}

export interface WeeklyInputDay {
  day_idx: number;
  carcass_weight: number | null;
  pigs_used: number | null;
}

export interface WeeklyInputCell {
  product_code: string;
  day_idx: number;
  change_amount: number | null;
  supply_add: number | null;
  demand_add: number | null;
  remark_demand: string | null;
  transform: number | null;
  buffer: number | null;
  remark: string | null;
}

export interface WeekFactoryStatus {
  week_id: number;
  factory_id: number;
  factory_code: string | null;
  plant_code: string | null;
  factory_name: string;
  region_code: string | null;
  region_sort: number | null;
  weekly_input_id: number | null;
  status: InputStatus;
  validation_status: ValidationStatus;
  error_count: number;
  warning_count: number;
  version: number | null;
  updated_at: string | null;
  updated_by_name: string | null;
  submitted_at: string | null;
  submitted_by_name: string | null;
  reopened_until: string | null;
  bsm020_uploaded_at: string | null;
}

export interface AuditEntry {
  id: number;
  at: string;
  user_name: string | null;
  action: string;
  table_name: string | null;
  record_id: string | null;
  week_id: number | null;
  factory_id: number | null;
  product_code: string | null;
  day_idx: number | null;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  details: Record<string, unknown> | null;
}
