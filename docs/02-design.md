# 02 · System Design & Database Schema

## สถาปัตยกรรม

```
Browser (React SPA บน Vercel)
  ├─ Calculation Engine (TypeScript, ทำงานในเบราว์เซอร์ — ผลทันทีระหว่างพิมพ์)
  ├─ Spreadsheet Grid (Copy/Paste Excel, Fill handle, Undo/Redo, Freeze, Sort/Filter, Search)
  ├─ Excel Import (SheetJS) / Export (ExcelJS: สูตร สี Merge Freeze Data Validation)
  └─ supabase-js ──► Supabase
                       ├─ Auth (username → อีเมลภายใน @input-balance-supply.local)
                       ├─ Postgres + Row Level Security (สิทธิ์รายโรงงาน)
                       ├─ RPC security definer (บันทึกแบบ transaction + version + audit)
                       └─ Edge Function manage-users (จัดการผู้ใช้ด้วย service role)
```

ข้อมูลหลักอยู่ใน Postgres เท่านั้น — เบราว์เซอร์เก็บเฉพาะ session, ขอบเขตภาค/โรงงานที่เลือกตอน login (sessionStorage) และความกว้างคอลัมน์ (localStorage)

## Database Schema (supabase/migrations)

### Governance (ทุก Master)
`code`, `name`, `description`, `status (active|inactive)`, `effective_date`, `created_by/at`, `updated_by/at` (trigger ใส่ให้อัตโนมัติ) + trigger `audit_row` บันทึก insert/update/delete พร้อม diff ลง `audit_log`

### Master
| ตาราง | คีย์ธุรกิจ | ฟิลด์หลัก |
|---|---|---|
| regions | code | name, sort_order |
| factories | warehouse_name (unique), code, plant_code, nickname | name, region_code → regions, in_scope |
| product_groups | code (= ProductForPlan10) | name, product_for_plan8 |
| products | code (= Plan 10 Custom) | product_for_plan8, product_for_plan10 → product_groups, sort_order, is_template_row, is_group_head, head_code → products, default_trim_yield, yield_fg_adj_override, product_group_id |
| warehouse_yields | (warehouse_name, product_for_plan10), code = Keys | yield_pct |
| factory_product_settings | (factory_id, product_code) | yield_override, trim_yield |
| transform_rules | (target_code, source_code) | factor |
| calc_parameters | code | value |
| reference_values | (category, code) | name |

### ผู้ใช้และสิทธิ์
`profiles (id → auth.users, username, display_name, role admin|central|factory, status)`, `user_factories (user_id, factory_id)`

### ข้อมูลรายสัปดาห์
| ตาราง | หน้าที่ |
|---|---|
| weeks | iso_year, week_no, start/end, status open/closed, deadline, closed_at |
| weekly_inputs | 1 แถว / Week × โรงงาน: status not_started/in_progress/submitted, **version** (optimistic lock), validation_status, error/warning count, reopened_until, submitted_at/by |
| weekly_input_days | carcass_weight, pigs_used ต่อวัน |
| weekly_input_cells | ช่องกรอก 7 ช่อง ต่อ สินค้า × วัน (เก็บเฉพาะช่องที่มีค่า) |
| weekly_input_versions | snapshot ทุกครั้งที่ Submit (inputs + Final Supply + issues) |
| bsm020_uploads / bsm020_rows | ไฟล์ BSM020 ที่นำเข้า (21 ฟิลด์ + row_no) |
| audit_log | ทุกการเปลี่ยนแปลง: ใคร เมื่อไร ตาราง/Week/โรงงาน/สินค้า/วัน/ช่อง ค่าเดิม → ค่าใหม่ |

### RPC
`create_week`, `set_week_status` (Admin), `reopen_weekly_input` (Admin: เปิดแก้ไขย้อนหลังถึงเวลาที่กำหนด), `ensure_weekly_input`,
`save_weekly_input(p_id, p_expected_version, days, cells, counts)` → ล็อกแถว, ตรวจ version (ชนกัน = CONFLICT), บันทึก audit รายช่อง,
`submit_weekly_input` (ไม่ให้ส่งถ้ามี Error, สร้าง version), `import_bsm020` (ตรวจวันที่อยู่ในสัปดาห์ + PLANT_CODE), `login_factory_list`, `login_region_list`, `has_any_admin` (anon)

### Row Level Security
- Master: ผู้ใช้ที่ active อ่านได้ · Admin / Central Planning แก้ไขได้
- ข้อมูลรายสัปดาห์ / BSM020 / audit: อ่านได้เฉพาะโรงงานที่มีสิทธิ์ (`can_view_factory`) · เขียนผ่าน RPC เท่านั้น
- แก้ไขได้เมื่อ: Admin เสมอ · ผู้ใช้อื่นเมื่อรอบเปิด หรือได้รับสิทธิ์แก้ไขย้อนหลังที่ยังไม่หมดเวลา

## Workflow
1. Central สร้าง Week (สร้างรายการกรอกให้ทุกโรงงานในรอบ) → 2. นำเข้า BSM020 → 3. โรงงานกรอก/วางข้อมูล (บันทึกอัตโนมัติ)
→ 4. ระบบคำนวณ + ตรวจสอบ ทันที → 5. Submit (บล็อกถ้ามี Error) → 6. Central ตรวจภาพรวม (Dashboard / Factory Overview)
→ 7. Export BSM020 / Template → อัปโหลด SMART SALES → 8. Admin ปิดรอบ (Lock); แก้ไขย้อนหลังด้วยการเปิดสิทธิ์รายโรงงาน

## โครงสร้างโค้ด
```
frontend/src/engine     calc.ts, bsm020.ts, validate.ts, excelFormulas.ts, build.ts (+ tests, fixtures)
frontend/src/lib/excel  exporter.ts, importer.ts (+ round-trip test)
frontend/src/components grid/SpreadsheetGrid.tsx, Layout, ui
frontend/src/pages      Login, Dashboard, InputSupply, FactoryOverview, MasterManagement, ImportExport, DataHistory, UserManagement, Settings
supabase/migrations     0001 schema · 0002 security & RPC · 0003 seed (generated) · 0004 login lists & master policies
supabase/functions      manage-users
scripts                 extract_from_excel.py
```
