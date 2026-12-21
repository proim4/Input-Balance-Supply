-- The login screen lets the user pick ภาค / โรงงาน before signing in (session scope).
-- Expose only the in-scope factory names + regions to anon; everything else stays behind RLS.
create or replace function login_factory_list()
returns table (id bigint, name text, region_code text, region_sort int, factory_sort text)
language sql stable security definer set search_path = public as $$
  select f.id, f.name, f.region_code, coalesce(r.sort_order, 99), f.name
    from factories f left join regions r on r.code = f.region_code
   where f.in_scope and f.status = 'active'
   order by coalesce(r.sort_order, 99), f.id;
$$;
grant execute on function login_factory_list() to anon, authenticated;

create or replace function login_region_list()
returns table (code text, name text, sort_order int)
language sql stable security definer set search_path = public as $$
  select code, name, sort_order from regions
   where status = 'active' and exists (select 1 from factories f where f.region_code = regions.code and f.in_scope and f.status = 'active')
   order by sort_order;
$$;
grant execute on function login_region_list() to anon, authenticated;

-- Master Data Management is open to Central Planning as well as Admin (menu "Master Management").
do $$
declare t text;
begin
  foreach t in array array['regions','factories','product_groups','products','warehouse_yields',
                           'factory_product_settings','transform_rules','calc_parameters','reference_values']
  loop
    execute format('drop policy if exists %I on %I', t || '_admin_ins', t);
    execute format('drop policy if exists %I on %I', t || '_admin_upd', t);
    execute format('drop policy if exists %I on %I', t || '_admin_del', t);
    execute format('create policy %I on %I for insert to authenticated with check (is_central())', t || '_central_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_central()) with check (is_central())', t || '_central_upd', t);
    execute format('create policy %I on %I for delete to authenticated using (is_central())', t || '_central_del', t);
  end loop;
end $$;
