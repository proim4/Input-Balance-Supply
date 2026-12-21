-- Input Balance Supply — core schema
-- Masters follow the governance standard: code, name, description, status, effective_date,
-- created_by/at, updated_by/at, and every change lands in audit_log (trigger audit_row()).

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ users & roles
create table profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  display_name text,
  role text not null default 'factory' check (role in ('admin', 'central', 'factory')),
  status text not null default 'active' check (status in ('active', 'inactive')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table profiles is 'Application user (role/status) on top of Supabase Auth. Written only by the manage-users Edge Function.';

-- ------------------------------------------------------------------ generic helpers
create or replace function current_username() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select username from profiles where id = auth.uid()), 'system');
$$;

create or replace function set_governance_fields() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.created_by := coalesce(new.created_by, auth.uid());
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

-- ------------------------------------------------------------------ audit log
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  user_name text default current_username(),
  action text not null,               -- insert / update / delete / cell / submit / lock / unlock / import / ...
  table_name text,
  record_id text,
  week_id bigint,
  factory_id bigint,
  product_code text,
  day_idx smallint,
  field text,
  old_value text,
  new_value text,
  details jsonb
);
create index audit_log_at_idx on audit_log (at desc);
create index audit_log_week_factory_idx on audit_log (week_id, factory_id, at desc);
create index audit_log_table_idx on audit_log (table_name, record_id);

create or replace function audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  changed jsonb;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, jsonb_build_object('old', o.value, 'new', n.value)) into changed
      from jsonb_each(to_jsonb(new)) n join jsonb_each(to_jsonb(old)) o using (key)
     where n.value is distinct from o.value and n.key not in ('updated_at', 'updated_by');
    if changed is null then return new; end if;
  end if;
  insert into audit_log (action, table_name, record_id, details)
  values (lower(tg_op), tg_table_name, rec ->> 'id',
          case tg_op when 'UPDATE' then jsonb_build_object('changes', changed, 'code', rec ->> 'code')
                     when 'INSERT' then jsonb_build_object('new', rec)
                     else jsonb_build_object('old', rec) end);
  return case when tg_op = 'DELETE' then old else new end;
end $$;

-- governance columns, added to every master table via this macro-like block
-- (Postgres has no table inheritance for constraints we want, so columns are spelled out.)

-- ------------------------------------------------------------------ masters
create table regions (
  id bigint generated always as identity primary key,
  code text not null unique,
  name text not null,
  description text,
  sort_order int not null default 0,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
comment on table regions is 'ภาค (WarehouseForPlan3 ใน Master_Warehouse_Yield)';

create table factories (
  id bigint generated always as identity primary key,
  code text unique,                       -- Master Code = Plant code when known (OPRCDxxxx), else F###
  plant_code text unique,                 -- PLANT_CODE in BSM020 / Master Yield ตัดแต่ง
  name text not null,                     -- display name
  warehouse_name text not null unique,    -- WarehouseForPlan1: key into Master_Warehouse_Yield
  nickname text unique,                   -- Master_Nickname (Supply!E2 dropdown)
  region_code text references regions (code) on update cascade,
  in_scope boolean not null default false,-- part of the weekly Supply round (the 25 factories)
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
comment on table factories is 'Factory Master: Master_Nickname + Master Yield ตัดแต่ง (plant code) + region from Master_Warehouse_Yield';

create or replace function factories_default_code() returns trigger language plpgsql as $$
begin
  if new.code is null or new.code = '' then
    new.code := coalesce(new.plant_code, 'F' || lpad(new.id::text, 3, '0'));
  end if;
  return new;
end $$;
create trigger factories_code before insert or update on factories for each row execute function factories_default_code();

create table product_groups (
  id bigint generated always as identity primary key,
  code text not null unique,              -- ProductForPlan10 (Supply column C), e.g. กลุ่มเนื้อสะโพก
  name text not null,
  product_for_plan8 text,                 -- Main Product / By Product
  sort_order int not null default 0,
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);

create table products (
  id bigint generated always as identity primary key,
  code text not null unique,              -- Product For Plan 10 Custom (Supply column D) = BSM020 PRODUCT_FOR_PLAN19Custom
  name text generated always as (code) stored,
  product_for_plan8 text,
  product_for_plan10 text not null references product_groups (code) on update cascade,
  product_group_id text,                  -- BSM020 PRODUCT_GROUP_ID (PKxxxxxxxx)
  sort_order int not null default 0,      -- row order on the Supply sheet
  is_template_row boolean not null default true,  -- appears as a row of the Supply sheet
  is_group_head boolean not null default false,   -- carries theoretical Supply (column H)
  head_code text references products (code) on update cascade,
  default_trim_yield numeric,             -- column G %yield ตัดแต่ง (head rows)
  yield_fg_adj_override numeric,          -- column F constant (display only)
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
comment on table products is 'Product / SKU Master — rows of the Supply sheet plus BSM020-only products';

create table warehouse_yields (
  id bigint generated always as identity primary key,
  code text generated always as (warehouse_name || product_for_plan10) stored unique,  -- = Excel "Keys" column
  warehouse_name text not null references factories (warehouse_name) on update cascade,
  product_for_plan10 text not null references product_groups (code) on update cascade,
  yield_pct numeric not null default 0,   -- percent (Supply E = yield_pct / 100)
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  unique (warehouse_name, product_for_plan10)
);
comment on table warehouse_yields is 'Master_Warehouse_Yield: %Yield FG per factory × product group';

create table factory_product_settings (
  id bigint generated always as identity primary key,
  factory_id bigint not null references factories (id) on delete cascade,
  product_code text not null references products (code) on update cascade,
  code text generated always as (factory_id::text || ':' || product_code) stored unique,
  yield_override numeric,                 -- constant typed into Supply!E instead of the lookup
  trim_yield numeric,                     -- Supply!G %yield ตัดแต่ง for this factory
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  unique (factory_id, product_code)
);
comment on table factory_product_settings is 'Per-factory overrides found in factory copies of the Template (E constant / G <> 1)';

create table transform_rules (
  id bigint generated always as identity primary key,
  code text generated always as (target_code || ' <- ' || source_code) stored unique,
  target_code text not null references products (code) on update cascade,
  source_code text not null references products (code) on update cascade,
  factor numeric not null default 1,
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  unique (target_code, source_code)
);
comment on table transform_rules is 'Supply column S หลังแปรสภาพ: S[target] = Σ R[source] × factor (Template S28, S29, S38, S49)';

create table calc_parameters (
  id bigint generated always as identity primary key,
  code text not null unique,
  name text generated always as (code) stored,
  value text not null,
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);

create table reference_values (
  id bigint generated always as identity primary key,
  category text not null,
  code text not null,
  name text not null,
  sort_order int not null default 0,
  description text,
  status text not null default 'active' check (status in ('active', 'inactive')),
  effective_date date not null default current_date,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  unique (category, code)
);
comment on table reference_values is 'Dropdown / Reference Master (any extra list found in the Template)';

insert into reference_values (category, code, name, sort_order) values
  ('product_for_plan8', 'Main Product', 'Main Product', 1),
  ('product_for_plan8', 'By Product', 'By Product', 2);

create table user_factories (
  user_id uuid not null references profiles (id) on delete cascade,
  factory_id bigint not null references factories (id) on delete cascade,
  primary key (user_id, factory_id)
);

-- ------------------------------------------------------------------ weekly round
create table weeks (
  id bigint generated always as identity primary key,
  iso_year int not null,
  week_no int not null check (week_no between 1 and 53),
  start_date date not null,
  end_date date not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  deadline timestamptz,
  note text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  closed_by uuid, closed_at timestamptz,
  unique (iso_year, week_no)
);

create table weekly_inputs (
  id bigint generated always as identity primary key,
  week_id bigint not null references weeks (id) on delete cascade,
  factory_id bigint not null references factories (id),
  status text not null default 'not_started' check (status in ('not_started', 'in_progress', 'submitted')),
  version int not null default 0,                   -- optimistic concurrency token, +1 on every save
  validation_status text check (validation_status in ('pass', 'warning', 'error')),
  error_count int not null default 0,
  warning_count int not null default 0,
  reopened_until timestamptz,                       -- edit permission granted after the week closed
  submitted_by uuid, submitted_at timestamptz,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz,
  unique (week_id, factory_id)
);

create table weekly_input_days (
  weekly_input_id bigint not null references weekly_inputs (id) on delete cascade,
  day_idx smallint not null check (day_idx between 0 and 6),
  carcass_weight numeric,     -- น้ำหนักซากหมู (J2)
  pigs_used numeric,          -- ปริมาณหมูที่ใช้ (J4)
  primary key (weekly_input_id, day_idx)
);

create table weekly_input_cells (
  weekly_input_id bigint not null references weekly_inputs (id) on delete cascade,
  product_code text not null references products (code) on update cascade,
  day_idx smallint not null check (day_idx between 0 and 6),
  change_amount numeric,      -- K (blank ≠ 0)
  supply_add numeric,         -- L
  demand_add numeric,         -- O
  remark_demand text,         -- P
  transform numeric,          -- R เก็บแปรสภาพ
  buffer numeric,             -- T
  remark text,                -- U
  primary key (weekly_input_id, product_code, day_idx)
);

create table weekly_input_versions (
  id bigint generated always as identity primary key,
  weekly_input_id bigint not null references weekly_inputs (id) on delete cascade,
  version int not null,
  action text not null,       -- submit / import / restore
  inputs jsonb not null,
  results jsonb,
  issues jsonb,
  created_by uuid default auth.uid(),
  created_by_name text default current_username(),
  created_at timestamptz not null default now()
);
create index weekly_input_versions_idx on weekly_input_versions (weekly_input_id, created_at desc);

-- ------------------------------------------------------------------ BSM020 (FC) imports
create table bsm020_uploads (
  id bigint generated always as identity primary key,
  week_id bigint not null references weeks (id) on delete cascade,
  factory_id bigint not null references factories (id),
  file_name text,
  row_count int not null default 0,
  uploaded_by uuid default auth.uid(),
  uploaded_by_name text default current_username(),
  uploaded_at timestamptz not null default now()
);

create table bsm020_rows (
  id bigint generated always as identity primary key,
  upload_id bigint not null references bsm020_uploads (id) on delete cascade,
  week_id bigint not null references weeks (id) on delete cascade,
  factory_id bigint not null references factories (id),
  row_no int not null,
  production_date date not null,
  plant_code text,
  product_for_plan1 text,
  product_group_id text,
  product_for_plan19 text,
  product_custom text not null,
  demand_fpp numeric, demand_export numeric, demand_in_group numeric, demand_kfc numeric,
  supply_for_export numeric, fc_domestic numeric, sku_sp_adj_demand numeric, sku_sp_adj_supply numeric,
  supply_for_domestic numeric, order_baseline numeric, transform numeric, buffer numeric,
  min_req numeric, supply_add numeric, total_supply numeric
);
create index bsm020_rows_wf_idx on bsm020_rows (week_id, factory_id, row_no);

-- ------------------------------------------------------------------ triggers
do $$
declare t text;
begin
  foreach t in array array['regions','factories','product_groups','products','warehouse_yields',
                           'factory_product_settings','transform_rules','calc_parameters','reference_values']
  loop
    execute format('create trigger %I_gov before insert or update on %I for each row execute function set_governance_fields()', t, t);
    execute format('create trigger %I_audit after insert or update or delete on %I for each row execute function audit_row()', t, t);
  end loop;
end $$;
create trigger weeks_audit after insert or update or delete on weeks for each row execute function audit_row();
create trigger profiles_audit after insert or update or delete on profiles for each row execute function audit_row();
create trigger user_factories_audit after insert or delete on user_factories for each row execute function audit_row();
