-- Roles, Row Level Security and transactional RPCs.
-- Weekly data and BSM020 rows are never written directly by the browser: only through the
-- security-definer functions below, which check permission, week lock, optimistic version and
-- write a cell-level audit trail inside one transaction.

-- ------------------------------------------------------------------ role helpers
create or replace function app_role() returns text
language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid() and status = 'active';
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(app_role() = 'admin', false);
$$;

create or replace function is_central() returns boolean   -- admin or central planning
language sql stable security definer set search_path = public as $$
  select coalesce(app_role() in ('admin', 'central'), false);
$$;

create or replace function can_view_factory(p_factory_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when app_role() in ('admin', 'central') then true
    when app_role() = 'factory' then exists (select 1 from user_factories where user_id = auth.uid() and factory_id = p_factory_id)
    else false end;
$$;

create or replace function can_edit_weekly_input(p_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from weekly_inputs wi join weeks w on w.id = wi.week_id
     where wi.id = p_id
       and (app_role() = 'admin'
            or (can_view_factory(wi.factory_id) and (w.status = 'open' or wi.reopened_until > now()))));
$$;

create or replace function username_of(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(display_name, username) from profiles where id = p_user;
$$;

-- Login screen: reveals only whether the first admin still has to be registered.
create or replace function has_any_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where role = 'admin');
$$;
grant execute on function has_any_admin() to anon, authenticated;

-- ------------------------------------------------------------------ RLS
do $$
declare t text;
begin
  foreach t in array array['profiles','audit_log','regions','factories','product_groups','products','warehouse_yields',
                           'factory_product_settings','transform_rules','calc_parameters','reference_values','user_factories',
                           'weeks','weekly_inputs','weekly_input_days','weekly_input_cells','weekly_input_versions',
                           'bsm020_uploads','bsm020_rows']
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
  -- masters: every active user reads, only admin writes
  foreach t in array array['regions','factories','product_groups','products','warehouse_yields',
                           'factory_product_settings','transform_rules','calc_parameters','reference_values']
  loop
    execute format('create policy %I on %I for select to authenticated using (app_role() is not null)', t || '_read', t);
    execute format('create policy %I on %I for insert to authenticated with check (is_admin())', t || '_admin_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_admin()) with check (is_admin())', t || '_admin_upd', t);
    execute format('create policy %I on %I for delete to authenticated using (is_admin())', t || '_admin_del', t);
  end loop;
end $$;

create policy profiles_read on profiles for select to authenticated using (id = auth.uid() or is_admin());
create policy user_factories_read on user_factories for select to authenticated using (user_id = auth.uid() or is_admin());
create policy weeks_read on weeks for select to authenticated using (app_role() is not null);
create policy weekly_inputs_read on weekly_inputs for select to authenticated using (can_view_factory(factory_id));
create policy weekly_input_days_read on weekly_input_days for select to authenticated
  using (exists (select 1 from weekly_inputs wi where wi.id = weekly_input_id and can_view_factory(wi.factory_id)));
create policy weekly_input_cells_read on weekly_input_cells for select to authenticated
  using (exists (select 1 from weekly_inputs wi where wi.id = weekly_input_id and can_view_factory(wi.factory_id)));
create policy weekly_input_versions_read on weekly_input_versions for select to authenticated
  using (exists (select 1 from weekly_inputs wi where wi.id = weekly_input_id and can_view_factory(wi.factory_id)));
create policy bsm020_uploads_read on bsm020_uploads for select to authenticated using (can_view_factory(factory_id));
create policy bsm020_rows_read on bsm020_rows for select to authenticated using (can_view_factory(factory_id));
-- Admin sees the whole audit log; everyone else sees the history of weekly data they can view.
create policy audit_log_read on audit_log for select to authenticated
  using (is_admin() or (factory_id is not null and can_view_factory(factory_id)));

revoke all on all tables in schema public from anon;

-- ------------------------------------------------------------------ status view
create or replace view v_week_factory_status with (security_invoker = true) as
select w.id as week_id, f.id as factory_id, f.code as factory_code, f.plant_code, f.name as factory_name,
       f.region_code, r.sort_order as region_sort,
       wi.id as weekly_input_id, coalesce(wi.status, 'not_started') as status, wi.validation_status,
       coalesce(wi.error_count, 0) as error_count, coalesce(wi.warning_count, 0) as warning_count,
       wi.version, wi.updated_at, username_of(wi.updated_by) as updated_by_name,
       wi.submitted_at, username_of(wi.submitted_by) as submitted_by_name, wi.reopened_until,
       (select max(u.uploaded_at) from bsm020_uploads u where u.week_id = w.id and u.factory_id = f.id) as bsm020_uploaded_at
  from weeks w
  cross join factories f
  left join weekly_inputs wi on wi.week_id = w.id and wi.factory_id = f.id
  left join regions r on r.code = f.region_code
 where can_view_factory(f.id) and ((f.in_scope and f.status = 'active') or wi.id is not null);
grant select on v_week_factory_status to authenticated;

-- ------------------------------------------------------------------ week management
create or replace function create_week(p_year int, p_week int, p_deadline timestamptz default null, p_note text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_start date := (date_trunc('week', make_date(p_year, 1, 4)) + (p_week - 1) * interval '1 week')::date;
  v_id bigint;
begin
  if not is_central() then raise exception 'เฉพาะ Admin / Central Planning เท่านั้นที่สร้างรอบการกรอกได้' using errcode = '42501'; end if;
  if extract(isoyear from v_start) <> p_year then raise exception 'ปี % ไม่มีสัปดาห์ที่ %', p_year, p_week; end if;
  insert into weeks (iso_year, week_no, start_date, end_date, deadline, note)
  values (p_year, p_week, v_start, v_start + 6, p_deadline, p_note)
  on conflict (iso_year, week_no) do update set deadline = coalesce(excluded.deadline, weeks.deadline)
  returning id into v_id;
  insert into weekly_inputs (week_id, factory_id)
  select v_id, f.id from factories f where f.in_scope and f.status = 'active'
  on conflict (week_id, factory_id) do nothing;
  insert into audit_log (action, table_name, record_id, week_id, details)
  values ('create_week', 'weeks', v_id::text, v_id, jsonb_build_object('year', p_year, 'week', p_week));
  return v_id;
end $$;

create or replace function set_week_status(p_week_id bigint, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'เฉพาะ Admin เท่านั้นที่เปิด/ปิดรอบการกรอกได้' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed') then raise exception 'สถานะไม่ถูกต้อง'; end if;
  update weeks set status = p_status,
         closed_by = case when p_status = 'closed' then auth.uid() end,
         closed_at = case when p_status = 'closed' then now() end
   where id = p_week_id;
  insert into audit_log (action, table_name, record_id, week_id, new_value)
  values (case p_status when 'closed' then 'lock' else 'unlock' end, 'weeks', p_week_id::text, p_week_id, p_status);
end $$;

-- Retro-edit permission for one factory after the week is closed (authorised person = Admin).
create or replace function reopen_weekly_input(p_id bigint, p_until timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare wi weekly_inputs%rowtype;
begin
  if not is_admin() then raise exception 'เฉพาะ Admin เท่านั้นที่เปิดสิทธิ์แก้ไขย้อนหลังได้' using errcode = '42501'; end if;
  update weekly_inputs set reopened_until = p_until where id = p_id returning * into wi;
  insert into audit_log (action, table_name, record_id, week_id, factory_id, new_value)
  values ('reopen', 'weekly_inputs', p_id::text, wi.week_id, wi.factory_id, coalesce(p_until::text, 'revoked'));
end $$;

create or replace function ensure_weekly_input(p_week_id bigint, p_factory_id bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not can_view_factory(p_factory_id) then raise exception 'ไม่มีสิทธิ์เข้าถึงโรงงานนี้' using errcode = '42501'; end if;
  insert into weekly_inputs (week_id, factory_id) values (p_week_id, p_factory_id)
  on conflict (week_id, factory_id) do nothing;
  select id into v_id from weekly_inputs where week_id = p_week_id and factory_id = p_factory_id;
  return v_id;
end $$;

-- ------------------------------------------------------------------ save (draft / autosave)
create or replace function save_weekly_input(
  p_id bigint, p_expected_version int, p_days jsonb, p_cells jsonb,
  p_error_count int default null, p_warning_count int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  wi weekly_inputs%rowtype;
  d jsonb; c jsonb; oldrow jsonb; f text; oldv text; newv text;
  num_fields text[] := array['change_amount', 'supply_add', 'demand_add', 'transform', 'buffer'];
  txt_fields text[] := array['remark_demand', 'remark'];
  n_changes int := 0;
begin
  select * into wi from weekly_inputs where id = p_id for update;
  if not found then raise exception 'ไม่พบข้อมูลการกรอก' using errcode = 'P0002'; end if;
  if not can_edit_weekly_input(p_id) then
    raise exception 'ไม่มีสิทธิ์แก้ไข หรือรอบการกรอกปิดแล้ว' using errcode = '42501';
  end if;
  if wi.version <> p_expected_version then
    raise exception 'CONFLICT: ข้อมูลถูกบันทึกโดยผู้ใช้อื่นแล้ว (version %) กรุณาโหลดข้อมูลล่าสุด', wi.version using errcode = '40001';
  end if;

  for d in select * from jsonb_array_elements(coalesce(p_days, '[]'::jsonb)) loop
    select to_jsonb(x) into oldrow from weekly_input_days x where weekly_input_id = p_id and day_idx = (d ->> 'day_idx')::int;
    foreach f in array array['carcass_weight', 'pigs_used'] loop
      oldv := oldrow ->> f; newv := d ->> f;
      if oldv::numeric is distinct from newv::numeric then
        n_changes := n_changes + 1;
        insert into audit_log (action, table_name, record_id, week_id, factory_id, day_idx, field, old_value, new_value)
        values ('cell', 'weekly_input_days', p_id::text, wi.week_id, wi.factory_id, (d ->> 'day_idx')::int, f, oldv, newv);
      end if;
    end loop;
    insert into weekly_input_days (weekly_input_id, day_idx, carcass_weight, pigs_used)
    values (p_id, (d ->> 'day_idx')::int, (d ->> 'carcass_weight')::numeric, (d ->> 'pigs_used')::numeric)
    on conflict (weekly_input_id, day_idx) do update
      set carcass_weight = excluded.carcass_weight, pigs_used = excluded.pigs_used;
  end loop;

  for c in select * from jsonb_array_elements(coalesce(p_cells, '[]'::jsonb)) loop
    if not exists (select 1 from products where code = c ->> 'product_code') then
      raise exception 'ไม่พบสินค้า "%" ใน Product Master', c ->> 'product_code' using errcode = '23503';
    end if;
    select to_jsonb(x) into oldrow from weekly_input_cells x
     where weekly_input_id = p_id and product_code = c ->> 'product_code' and day_idx = (c ->> 'day_idx')::int;
    foreach f in array num_fields || txt_fields loop
      oldv := oldrow ->> f; newv := nullif(c ->> f, '');
      if (f = any (num_fields) and oldv::numeric is distinct from newv::numeric)
         or (f = any (txt_fields) and oldv is distinct from newv) then
        n_changes := n_changes + 1;
        insert into audit_log (action, table_name, record_id, week_id, factory_id, product_code, day_idx, field, old_value, new_value)
        values ('cell', 'weekly_input_cells', p_id::text, wi.week_id, wi.factory_id, c ->> 'product_code',
                (c ->> 'day_idx')::int, f, oldv, newv);
      end if;
    end loop;
    insert into weekly_input_cells (weekly_input_id, product_code, day_idx, change_amount, supply_add, demand_add,
                                    remark_demand, transform, buffer, remark)
    values (p_id, c ->> 'product_code', (c ->> 'day_idx')::int, (c ->> 'change_amount')::numeric,
            (c ->> 'supply_add')::numeric, (c ->> 'demand_add')::numeric, nullif(c ->> 'remark_demand', ''),
            (c ->> 'transform')::numeric, (c ->> 'buffer')::numeric, nullif(c ->> 'remark', ''))
    on conflict (weekly_input_id, product_code, day_idx) do update
      set change_amount = excluded.change_amount, supply_add = excluded.supply_add, demand_add = excluded.demand_add,
          remark_demand = excluded.remark_demand, transform = excluded.transform, buffer = excluded.buffer,
          remark = excluded.remark;
  end loop;
  delete from weekly_input_cells
   where weekly_input_id = p_id and change_amount is null and supply_add is null and demand_add is null
     and remark_demand is null and transform is null and buffer is null and remark is null;

  update weekly_inputs
     set version = version + 1,
         status = case when n_changes > 0 or status = 'not_started' then 'in_progress' else status end,
         error_count = coalesce(p_error_count, error_count),
         warning_count = coalesce(p_warning_count, warning_count),
         validation_status = case when p_error_count is null then validation_status
                                  when p_error_count > 0 then 'error' when p_warning_count > 0 then 'warning' else 'pass' end,
         updated_by = auth.uid(), updated_at = now()
   where id = p_id
  returning * into wi;
  return jsonb_build_object('version', wi.version, 'status', wi.status, 'updated_at', wi.updated_at, 'changes', n_changes);
end $$;

-- ------------------------------------------------------------------ submit
create or replace function submit_weekly_input(
  p_id bigint, p_expected_version int, p_results jsonb, p_issues jsonb, p_error_count int, p_warning_count int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare wi weekly_inputs%rowtype; v_inputs jsonb;
begin
  select * into wi from weekly_inputs where id = p_id for update;
  if not found then raise exception 'ไม่พบข้อมูลการกรอก' using errcode = 'P0002'; end if;
  if not can_edit_weekly_input(p_id) then raise exception 'ไม่มีสิทธิ์ส่งข้อมูล หรือรอบการกรอกปิดแล้ว' using errcode = '42501'; end if;
  if wi.version <> p_expected_version then
    raise exception 'CONFLICT: ข้อมูลถูกบันทึกโดยผู้ใช้อื่นแล้ว (version %) กรุณาโหลดข้อมูลล่าสุด', wi.version using errcode = '40001';
  end if;
  if p_error_count > 0 then raise exception 'ยังมี Error % รายการ — แก้ไขก่อนส่งข้อมูล', p_error_count using errcode = '22023'; end if;

  select jsonb_build_object(
           'days', coalesce((select jsonb_agg(to_jsonb(x) - 'weekly_input_id' order by day_idx) from weekly_input_days x where weekly_input_id = p_id), '[]'),
           'cells', coalesce((select jsonb_agg(to_jsonb(x) - 'weekly_input_id' order by product_code, day_idx) from weekly_input_cells x where weekly_input_id = p_id), '[]'))
    into v_inputs;

  update weekly_inputs
     set status = 'submitted', version = version + 1,
         validation_status = case when p_warning_count > 0 then 'warning' else 'pass' end,
         error_count = 0, warning_count = p_warning_count,
         submitted_by = auth.uid(), submitted_at = now(), updated_by = auth.uid(), updated_at = now()
   where id = p_id returning * into wi;
  insert into weekly_input_versions (weekly_input_id, version, action, inputs, results, issues)
  values (p_id, wi.version, 'submit', v_inputs, p_results, p_issues);
  insert into audit_log (action, table_name, record_id, week_id, factory_id, new_value, details)
  values ('submit', 'weekly_inputs', p_id::text, wi.week_id, wi.factory_id, 'submitted',
          jsonb_build_object('version', wi.version, 'warnings', p_warning_count));
  return jsonb_build_object('version', wi.version, 'status', wi.status, 'updated_at', wi.updated_at);
end $$;

-- ------------------------------------------------------------------ BSM020 import (replace for factory-week)
create or replace function import_bsm020(p_week_id bigint, p_factory_id bigint, p_file_name text, p_rows jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_wi bigint; v_upload bigint; w weeks%rowtype; f factories%rowtype; bad int; v_count int;
begin
  v_wi := ensure_weekly_input(p_week_id, p_factory_id);
  if not can_edit_weekly_input(v_wi) then raise exception 'ไม่มีสิทธิ์นำเข้า หรือรอบการกรอกปิดแล้ว' using errcode = '42501'; end if;
  select * into w from weeks where id = p_week_id;
  select * into f from factories where id = p_factory_id;

  select count(*) into bad from jsonb_to_recordset(p_rows) as r(production_date date)
   where r.production_date is null or r.production_date not between w.start_date and w.end_date;
  if bad > 0 then raise exception 'มี % แถวที่ PRODUCTION_DATE ไม่อยู่ในสัปดาห์ที่เลือก (% – %)', bad, w.start_date, w.end_date using errcode = '22023'; end if;
  if f.plant_code is not null then
    select count(*) into bad from jsonb_to_recordset(p_rows) as r(plant_code text)
     where r.plant_code is distinct from f.plant_code;
    if bad > 0 then raise exception 'มี % แถวที่ PLANT_CODE ไม่ใช่ % (%)', bad, f.plant_code, f.name using errcode = '22023'; end if;
  end if;

  delete from bsm020_rows where week_id = p_week_id and factory_id = p_factory_id;
  insert into bsm020_uploads (week_id, factory_id, file_name, row_count)
  values (p_week_id, p_factory_id, p_file_name, jsonb_array_length(p_rows)) returning id into v_upload;
  insert into bsm020_rows (upload_id, week_id, factory_id, row_no, production_date, plant_code, product_for_plan1,
         product_group_id, product_for_plan19, product_custom, demand_fpp, demand_export, demand_in_group, demand_kfc,
         supply_for_export, fc_domestic, sku_sp_adj_demand, sku_sp_adj_supply, supply_for_domestic, order_baseline,
         transform, buffer, min_req, supply_add, total_supply)
  select v_upload, p_week_id, p_factory_id, r.row_no, r.production_date, r.plant_code, r.product_for_plan1,
         r.product_group_id, r.product_for_plan19, r.product_custom, r.demand_fpp, r.demand_export, r.demand_in_group,
         r.demand_kfc, r.supply_for_export, r.fc_domestic, r.sku_sp_adj_demand, r.sku_sp_adj_supply,
         r.supply_for_domestic, r.order_baseline, r.transform, r.buffer, r.min_req, r.supply_add, r.total_supply
    from jsonb_populate_recordset(null::bsm020_rows, p_rows) r;
  get diagnostics v_count = row_count;
  insert into audit_log (action, table_name, record_id, week_id, factory_id, new_value, details)
  values ('import', 'bsm020_rows', v_upload::text, p_week_id, p_factory_id, p_file_name, jsonb_build_object('rows', v_count));
  return v_upload;
end $$;

grant execute on function create_week(int, int, timestamptz, text), set_week_status(bigint, text),
  reopen_weekly_input(bigint, timestamptz), ensure_weekly_input(bigint, bigint),
  save_weekly_input(bigint, int, jsonb, jsonb, int, int),
  submit_weekly_input(bigint, int, jsonb, jsonb, int, int), import_bsm020(bigint, bigint, text, jsonb),
  app_role(), is_admin(), is_central(), can_view_factory(bigint), can_edit_weekly_input(bigint), username_of(uuid)
  to authenticated;
revoke execute on function create_week(int, int, timestamptz, text), set_week_status(bigint, text),
  reopen_weekly_input(bigint, timestamptz), ensure_weekly_input(bigint, bigint),
  save_weekly_input(bigint, int, jsonb, jsonb, int, int),
  submit_weekly_input(bigint, int, jsonb, jsonb, int, int), import_bsm020(bigint, bigint, text, jsonb) from anon, public;
