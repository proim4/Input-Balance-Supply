# 01 · วิเคราะห์ไฟล์ Excel ต้นฉบับ (Phase 1)

แหล่งข้อมูล: โฟลเดอร์ `1. INput to Create` (ไม่ commit ขึ้น Git) — คู่มือ `วิธีใช้ Template Supply Week (1).pdf`,
Template ว่าง `Template_Supply_Wk_โรงงาน.xlsm`, ไฟล์ตัวอย่าง WK52 ของ คลองหลวง / นายายอาม / ลาดหลุมแก้ว / แปดริ้ว
และไฟล์ `BSM020_BalanceSupply (20).xls` จาก SMART SALES

สคริปต์ `scripts/extract_from_excel.py` อ่านไฟล์เหล่านี้แล้วสร้าง seed ของ Master (`supabase/migrations/0003_seed_masters.sql`)
และ fixture สำหรับทดสอบ (`frontend/src/engine/__fixtures__/`) — ไม่มีค่าใดพิมพ์เองจากการคาดเดา

## 1. ชีทในไฟล์ Template

| ชีท | สถานะ | หน้าที่ | ในระบบเว็บ |
|---|---|---|---|
| Master_Nickname | ซ่อน | A = WarehouseForPlan1, B = Nickname (dropdown ช่อง E2), D = week 1–53 | `factories.warehouse_name / nickname` |
| Master_Warehouse_Yield | ซ่อน | A ภาค, B Warehouse, C ProductForPlan10, D Yield %, E Keys = B&C (2,352 แถว = 48 โรงงาน × 49 กลุ่ม) | `warehouse_yields` |
| การทำข้อมูล | แสดง | ขั้นตอน 4 ข้อ | คู่มือผู้ใช้ + ชีทในไฟล์ Export |
| กรอก Supply | ซ่อน | ตัวกลาง: SUMIFS Final Supply / แปรสภาพ / Buffer รายวันต่อสินค้า | คำนวณใน `engine/bsm020.ts` |
| Template_Program, CT01 | ซ่อน | ข้อมูลเก่าเมษายน 2025 ไม่มีสูตรใดอ้างถึง | **ไม่นำมา** (เหตุผล: ไม่ถูกใช้) |
| Supply | แสดง | ชีทหลัก B1:DH84 · Freeze E9 · AutoFilter B8:E8 | หน้า Input Balance Supply |
| Master Yield ตัดแต่ง | ซ่อน | Plantcode / Plantname / %ตัดแต่ง (=1 ทุกแถว) | `factories.plant_code`, `products.default_trim_yield` |
| BSM_020 | แสดง | ข้อมูล BSM020 (Power Query) + สูตร O/Q/R | `bsm020_rows` + Export BSM020 |

VBA `Module1.ChangePowerQuerySourceAndRefreshBSM_020_KeepFormulasInColumnsO_Q_R`: เลือกไฟล์ → เปลี่ยน path ของ Power Query → Refresh → ใส่สูตร O/Q/R กลับ
→ ในระบบเว็บแทนด้วย **Import BSM020** (ตรวจสอบไฟล์ก่อนนำเข้า)

## 2. Data Dictionary — ชีท Supply

ส่วนหัว: `D2` "โรงงาน", `E2` Nickname (Data Validation = Master_Nickname!B2:B37)
ต่อวัน (บล็อกละ 15 คอลัมน์ เริ่ม H; จันทร์ H–V … อาทิตย์ CT–DH):

| แถว | ช่อง (จันทร์) | ความหมาย | ชนิด |
|---|---|---|---|
| 2 | J2 | น้ำหนักซากหมู | Input (เหลือง) |
| 3 | J3 | ปริมาณหมูแนะนำ `=(M9-L9+0.65*(M28-H28))/$E$9/J2` | สูตร |
| 4 | J4 | ปริมาณหมูที่ใช้ | Input (เหลือง) |
| 5 | H5 | วันที่ `=TODAY()+7-WEEKDAY(TODAY(),2)+1` (วันจันทร์ถัดไป) | สูตร → ระบบใช้วันจันทร์ของ Week ที่เลือก |

แถวสินค้า 9–81 (73 แถว): B Product For Plan 8, C Product For Plan10 (กลุ่ม), D Product For Plan 10 Custom (คีย์ที่ตรงกับ BSM020),
E %Yield FG, F Yield FG Adj (แสดงผล), G %yield ตัดแต่ง

| คอลัมน์ (จันทร์) | ชื่อ | ชนิด | สูตร Template |
|---|---|---|---|
| H | Supply | สูตร (แถวหัวกลุ่ม) | `=$E9*J4*J2*$G9` |
| I | ทดเลข | สูตร (แถวลูก) | `=IF(M10=0,0,MIN(M10,H$head*M10/SUM(M$head:M$last)))` |
| J | Supply Default | สูตร | หัว: `=IF(ISBLANK(K),H−J(ลูก1)−J(ลูก2)…,K)` · ลูก: `=IF(ISBLANK(K),I,K)` |
| K | Change Amount | Input (เหลือง) | ว่าง ≠ 0 (ว่าง = ใช้ค่าคำนวณ) |
| L | Supply Add | Input (ฟ้า) | |
| M | FC | สูตร | `=SUMIFS(BSM_020!L:L,BSM_020!F:F,D9,BSM_020!A:A,$H$5)` |
| N | Order Baseline | สูตร | `=SUMIFS(BSM_020!P:P, … )` |
| O | Demand Add | Input (เขียว) | |
| P | หมายเหตุ | Input (ข้อความ) | |
| Q | Supply-FC | สูตร | `=J-M+L-O-R-T+S` |
| R | เก็บแปรสภาพ | Input | "เก็บทำเป็นหมูบด, ขาหน้า, มันแข็ง" |
| S | หลังแปรสภาพ | สูตร (บางแถว) | S28 `=R9+R11+R44+R61`, S29 `=R32`, S38 `=R39*0.6`, S49 `=R39*0.4` → `transform_rules` |
| T | Buffer | Input (เหลือง) | "เก็บจ่ายวันต่อไป, ทำ FZ" |
| U | หมายเหตุ | Input (ข้อความ) | |
| V | Final Supply | สูตร | `=J-R+S+L-T-O` |

%Yield FG (E): `=INDEX(Master_Warehouse_Yield!D, MATCH(CONCAT(Warehouse ของ Nickname E2, C9), Keys, 0))/100`
→ `lookupYield()` ไม่พบ = `#N/A` เหมือน Excel

## 3. BSM020 และสูตรส่งกลับ

ไฟล์ BSM020: ชีท `Export`, 21 คอลัมน์ (PRODUCTION_DATE … TOTAL_SUPPLY), วันที่เป็นข้อความ `2026/12/21`, 1 plant ต่อไฟล์
คอลัมน์ที่ Template เขียนกลับ (หัวเหลือง):

- O `SUPPLY_FOR_DOMESTIC = IFERROR(INDEX('กรอก Supply'!$C$4:$J$76, MATCH($F2,C4:C76,0), MATCH($A2,C2:J2,0)),0)` = Final Supply
- Q `TRANSFORM` = เก็บแปรสภาพ (K2:Q2), R `BUFFER` = Buffer (R2:X2)

## 4. Calculation Engine

`frontend/src/engine/calc.ts` คำนวณตามลำดับเดียวกับ Excel (ซ้าย→ขวา) และใช้ความหมายของ error แบบ Excel
(`#N/A`, `#DIV/0!`, `#VALUE!` ส่งต่อในสูตร, `IFERROR` → 0, ช่องว่างใน ISBLANK ≠ 0)

**ผลการทดสอบ** (`npm test`): ทุกช่องที่คำนวณ (> 3,000 ช่องต่อไฟล์) ตรงกับค่าที่ Excel บันทึกไว้ใน 5 ไฟล์
ยกเว้นช่องที่สูตรในไฟล์ของโรงงานถูกแก้/เสีย (ข้อ 6) · ข้อความสูตรที่ส่งออก 1,533 สูตร ตรงกับไฟล์ WK52 ·
Export → Import กลับได้ค่าเดิมทุกช่อง

## 5. Master ที่ไม่ hardcode

ภาค, โรงงาน (48; อยู่ในรอบ 24), กลุ่มสินค้า (49), สินค้า (73 แถว Template + 5 ที่มีเฉพาะใน BSM020), %Yield (2,352),
กฎหลังแปรสภาพ (7), พารามิเตอร์ปริมาณหมูแนะนำ (anchor / grind / 0.65), ค่าเฉพาะโรงงาน (32), Reference (Product For Plan 8)

## 6. ข้อบกพร่องที่พบในไฟล์ของโรงงาน (ระบบใช้สูตร Template)

| ไฟล์ | ช่อง | ปัญหา | ผล |
|---|---|---|---|
| คลองหลวง | วันศุกร์ แถว 67–81 M/N | สูตรชี้คอลัมน์ผิด | FC = 0 ใน Excel; ระบบแสดง FC จริง |
| ลาดหลุมแก้ว | วันอาทิตย์ J30 (ลบสูตร), J31 (แก้สูตร) | สูตรหาย | ระบบใช้สูตร Template |
| ลาดหลุมแก้ว / แปดริ้ว | BSM_020 Q/R | สูตรเวอร์ชันเก่า MATCH คอลัมน์ B → ได้ 0 เสมอ | ระบบใช้เวอร์ชันแก้แล้ว (คลองหลวง / นายายอาม) |
| Template ว่าง, แปดริ้ว | คอลัมน์ D | คีย์แบบเก่า (ไม่มี "(กลุ่ม)") → FC หาไม่เจอกับ BSM020 ปัจจุบัน | ระบบใช้คีย์ใหม่; Import แปลงคีย์เก่าอัตโนมัติ |
| ลาดหลุมแก้ว E66–81 = 0, แปดริ้ว G66–81 = 0 | ค่าคงที่ทับสูตร | | เก็บเป็น `factory_product_settings` |

## 7. คำถามที่รอการยืนยัน

- **Q1 โรงงานที่ 25:** ภาพหน้าจอมี 24 รายการ — "Cc Pork Shop คลองหลวง + รังสิต" รวม 2 plant (OPRCD1183 + รังสิต OPRCD5980) ควรแยกเป็น 2 โรงงานหรือไม่ (เพิ่มได้เองที่ Master Management › Factory ติ๊ก "อยู่ในรอบกรอก")
- **Q2 สูตร Q/R ของ BSM_020:** ยืนยันใช้เวอร์ชันแก้แล้ว (ส่ง TRANSFORM/BUFFER จริง) แทนเวอร์ชันเก่าที่ได้ 0
- **Q3 วันที่ H5:** ระบบใช้วันจันทร์ของ Week ที่เลือกแทน `TODAY()` (สูตรเดิมทำให้ไฟล์เปลี่ยนสัปดาห์ตามวันที่เปิด)
- **Q4 Template_Program / CT01:** ไม่ได้นำมาเพราะไม่มีสูตรอ้างถึง — ยืนยันว่าไม่ต้องใช้
