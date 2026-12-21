"""Extract master data + engine test fixtures from the source Excel files.

Usage (from repo root):
    python scripts/extract_from_excel.py "1. INput to Create"

Writes:
    supabase/migrations/0003_seed_masters.sql      master data seed (factories, products, yields, rules)
    frontend/src/engine/__fixtures__/*.json        per-file inputs + Excel cached results for engine tests

The canonical calculation layout is the blank template "Template_Supply_Wk_โรงงาน.xlsm".
Product keys (column D, "Product For Plan 10 Custom") come from the WK52 factory files,
whose hidden 'กรอก Supply' sheet uses the same keys as BSM020 (the blank template's copy is outdated).
"""
import datetime as dt
import glob
import json
import os
import re
import sys

import openpyxl

sys.stdout.reconfigure(encoding="utf-8")

SRC = sys.argv[1] if len(sys.argv) > 1 else "1. INput to Create"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX_DIR = os.path.join(ROOT, "frontend", "src", "engine", "__fixtures__")
SEED = os.path.join(ROOT, "supabase", "migrations", "0003_seed_masters.sql")

TEMPLATE = os.path.join(SRC, "Template_Supply_Wk_โรงงาน.xlsm")
FIRST_ROW, LAST_ROW = 9, 81
DAY0_COL, DAY_WIDTH = 8, 15  # column H, 15 columns per day
OFF = dict(supply=0, alloc=1, supplyDefault=2, changeAmount=3, supplyAdd=4, fc=5, orderBaseline=6,
           demandAdd=7, remarkDemand=8, supplyMinusFc=9, transform=10, afterTransform=11, buffer=12,
           remark=13, finalSupply=14)

# Factories shown on the requested login screen (region -> display name -> master WarehouseForPlan1).
ACTIVE_FACTORIES = {
    "กทม": [("โรงชำแหละสุกรบางคล้า", None), ("โรงชำแหละสุกรแปดริ้ว", None), ("ศูนย์ตัดแต่ง-บางปลากด", None),
            ("Cc Pork Shop คลองหลวง + รังสิต", "Cc Pork Shop คลองหลวง"), ("FMB-Hub ลาดหลุมแก้ว", None),
            ("FMC-รง.แปรรูปบางน้ำจืด", None)],
    "กลาง": [("โรงชำแหละสุกรพระพุทธบาท", None), ("CPFT-MD-ขาย-HUB-รชล-อ่างทอง", None)],
    "ตะวันตก": [("FMCE-Dummy-รชล-พนมทวน", None)],
    "ตะวันออก": [("CPFT-EA-ขาย-รชล.นายายอาม", None), ("CPFT-EA-ขาย-รชล.ปลวกแดง", None),
                 ("CPFT-EA-ขาย-รชล.สระแก้ว", None)],
    "ใต้": [("DM-SO-สุกร-รชล-กระบี่", None), ("DM-SO-สุกร-รชล-มะกอกเหนือ-พท", None)],
    "เหนือบน": [("CPFT - โรงชำแหละห้วยส้ม", None), ("CPFT-NO-รชล.จิตรุ่งเรือง-เชียงใหม่", None)],
    "เหนือล่าง": [("DM-โรงชำแหละและตัดแต่งกำแพงเพชร", None)],
    "อีสานบน": [("CPFT-NE-ขาย-HUB-ตัดแต่ง-ขอนแก่น", None), ("CPFT-NE-ขาย-HUB-รชล.หนองบัวลำภู", None),
                ("CPFT-NE-ขาย-HUB-รชล.หนองสองห้อง-หนองคาย", None)],
    "อีสานล่าง": [("โรงชำแหละและตัดแต่งสุกร ศรีสะเกษ", None), ("โรงตัดแต่ง-สุกร จอหอ นครราชสีมา", None),
                  ("CPFT-NE-ขาย-HUB-ตัดแต่ง-ยโสธร", None), ("NE-ขาย-HUB-รชล.จอหอ-นครราชสีมา", None)],
}
AUDITED = ["regions", "factories", "product_groups", "products", "warehouse_yields", "factory_product_settings",
           "transform_rules", "calc_parameters"]
REGION_ORDER = ["กทม", "กลาง", "ตะวันตก", "ตะวันออก", "ใต้", "เหนือบน", "เหนือล่าง", "อีสานบน", "อีสานล่าง", "ส่วนกลาง"]


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def raw_input(v):
    """Input cells: keep None (blank) distinct from 0 because ISBLANK() matters for Change Amount."""
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v
    return str(v)


def iso(v):
    if isinstance(v, dt.datetime):
        return v.date().isoformat()
    if isinstance(v, dt.date):
        return v.isoformat()
    if isinstance(v, str):
        return v.replace("/", "-")[:10]
    return None


def col(d, key):
    return DAY0_COL + DAY_WIDTH * d + OFF[key]


def sql(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


# ---------------------------------------------------------------- template structure
tf = openpyxl.load_workbook(TEMPLATE)
tsup = tf["Supply"]
wk52 = sorted(glob.glob(os.path.join(SRC, "*52*.xlsm")))
key_src = openpyxl.load_workbook(wk52[0])["Supply"]

products = []
head = None
for r in range(FIRST_ROW, LAST_ROW + 1):
    h = tsup.cell(r, col(0, "supply")).value
    is_head = isinstance(h, str) and h.startswith("=")
    if is_head:
        head = r
    f_raw = tsup[f"F{r}"].value
    products.append(dict(
        row=r,
        plan8=tsup[f"B{r}"].value,
        plan10=tsup[f"C{r}"].value,
        key=key_src[f"D{r}"].value,
        isHead=is_head,
        headRow=head,
        trimYield=num(tsup[f"G{r}"].value),
        yieldFgAdjOverride=num(f_raw),
    ))
row_to_key = {p["row"]: p["key"] for p in products}

# S (หลังแปรสภาพ) rules, e.g. S28 = R9+R11+R44+R61 ; S38 = R39*0.6
transform_rules = []
for r in range(FIRST_ROW, LAST_ROW + 1):
    f = tsup.cell(r, col(0, "afterTransform")).value
    if not (isinstance(f, str) and f.startswith("=")):
        continue
    for term in f[1:].split("+"):
        m = re.fullmatch(r"\$?R\$?(\d+)(?:\*([\d.]+))?", term.strip())
        if not m:
            raise SystemExit(f"Unrecognised transform formula S{r}: {f}")
        transform_rules.append(dict(target=row_to_key[r], source=row_to_key[int(m.group(1))],
                                    factor=float(m.group(2) or 1)))

j3 = tsup.cell(3, col(0, "supplyDefault")).value  # =(M9-L9+0.65*(M28-H28))/$E$9/J2
m = re.fullmatch(r"=\(M(\d+)-L\d+\+([\d.]+)\*\(M(\d+)-H\d+\)\)/\$E\$\d+/J2", j3)
if not m:
    raise SystemExit("Unrecognised recommended-pigs formula: " + str(j3))
calc_params = {
    "recommend_anchor_product": row_to_key[int(m.group(1))],
    "recommend_grind_factor": float(m.group(2)),
    "recommend_grind_product": row_to_key[int(m.group(3))],
}

# ---------------------------------------------------------------- masters
nick = tf["Master_Nickname"]
nicknames = {nick[f"A{r}"].value: nick[f"B{r}"].value for r in range(2, nick.max_row + 1) if nick[f"A{r}"].value}
ty = tf["Master Yield ตัดแต่ง"]
plant_codes = {}
for r in range(2, ty.max_row + 1):
    code, name = ty[f"A{r}"].value, ty[f"B{r}"].value
    if code and isinstance(name, str) and str(code).startswith("OPRCD"):
        plant_codes[name] = code
wy = tf["Master_Warehouse_Yield"]
yields, factories = [], {}
for r in range(2, wy.max_row + 1):
    reg, wh, p10, y = (wy.cell(r, c).value for c in range(1, 5))
    if not wh:
        continue
    yields.append((wh, p10, num(y) if num(y) is not None else 0))
    factories.setdefault(wh, reg)

active_map = {}
for reg, items in ACTIVE_FACTORIES.items():
    for disp, master in items:
        active_map[master or disp] = (reg, disp)
missing = [k for k in active_map if k not in factories]
if missing:
    raise SystemExit(f"Active factories missing from Master_Warehouse_Yield: {missing}")

# Product group IDs from the BSM020 export sample (PRODUCT_FOR_PLAN19Custom -> PRODUCT_GROUP_ID)
group_ids = {}
extra_products = {}
try:
    import xlrd
    for x in glob.glob(os.path.join(SRC, "BSM020*.xls")):
        sh = xlrd.open_workbook(x).sheet_by_index(0)
        for i in range(1, sh.nrows):
            group_ids[sh.cell_value(i, 5)] = sh.cell_value(i, 3)
except ImportError:
    pass
for fn in wk52:
    b = openpyxl.load_workbook(fn, data_only=True)["BSM_020"]
    for i in range(2, b.max_row + 1):
        k, g = b.cell(i, 6).value, b.cell(i, 4).value
        if k and g:
            group_ids.setdefault(k, g)
keys = {p["key"] for p in products}
for k in group_ids:
    if k not in keys:
        m2 = re.match(r"^(.*)\(([^()]*)\)$", k)
        extra_products[k] = m2.group(2) if m2 else k

# Per-factory overrides found in the WK52 / factory copies (E constant = yield override, G != 1 = trim yield)
overrides = []
for fn in sorted(glob.glob(os.path.join(SRC, "*.xlsm"))):
    s = openpyxl.load_workbook(fn)["Supply"]
    nn = s["E2"].value
    wh = next((w for w, n in nicknames.items() if n == nn), None)
    if not wh or fn == TEMPLATE:
        continue
    for p in products:
        r = p["row"]
        e, g = s[f"E{r}"].value, s[f"G{r}"].value
        ov = {}
        if p["isHead"] and num(e) is not None:
            ov["yield_override"] = e
        if p["isHead"] and num(g) is not None and g != p["trimYield"]:
            ov["trim_yield"] = g
        if ov:
            overrides.append((wh, p["key"], ov.get("yield_override"), ov.get("trim_yield")))

# ---------------------------------------------------------------- seed SQL
out = ["-- GENERATED by scripts/extract_from_excel.py from the source Excel files. Do not edit by hand.",
       "-- Re-run the script to regenerate. Masters are maintained in the app afterwards (Master Management).",
       "begin;", "",
       "-- seed rows are not user changes: keep them out of audit_log",
       *[f"alter table {t} disable trigger {t}_audit;" for t in AUDITED], ""]
for i, reg in enumerate(REGION_ORDER):
    out.append(f"insert into regions (code, name, sort_order) values ({sql(reg)}, {sql(reg)}, {i}) on conflict (code) do nothing;")
out.append("")
for wh, reg in sorted(factories.items(), key=lambda x: (REGION_ORDER.index(x[1]) if x[1] in REGION_ORDER else 99, x[0])):
    act = active_map.get(wh)
    disp = act[1] if act else wh
    code = plant_codes.get(wh)
    out.append(
        "insert into factories (plant_code, name, warehouse_name, nickname, region_code, in_scope, description) values "
        f"({sql(code)}, {sql(disp)}, {sql(wh)}, {sql(nicknames.get(wh))}, {sql(reg)}, {sql(bool(act))}, "
        f"{sql(None if code else 'ยังไม่มีรหัสโรงงาน (Plant code) ใน Master Yield ตัดแต่ง')}) on conflict (warehouse_name) do nothing;")
out.append("")
plan8_of = {}
for p in products:
    plan8_of.setdefault(p["plan10"], p["plan8"])
group_order = []
for p10 in [p["plan10"] for p in products] + sorted(set(extra_products.values()) | {y[1] for y in yields}):
    if p10 not in group_order:
        group_order.append(p10)
for i, p10 in enumerate(group_order):
    out.append(f"insert into product_groups (code, name, product_for_plan8, sort_order) values ({sql(p10)}, {sql(p10)}, {sql(plan8_of.get(p10))}, {i + 1}) on conflict (code) do nothing;")
out.append("")
for i, p in enumerate(products):
    out.append(
        "insert into products (code, product_for_plan8, product_for_plan10, product_group_id, sort_order, is_template_row, is_group_head, head_code, default_trim_yield, yield_fg_adj_override) values "
        f"({sql(p['key'])}, {sql(p['plan8'])}, {sql(p['plan10'])}, {sql(group_ids.get(p['key']))}, {i + 1}, true, {sql(p['isHead'])}, "
        f"{sql(row_to_key[p['headRow']])}, {sql(p['trimYield'] if p['isHead'] else None)}, {sql(p['yieldFgAdjOverride'])}) on conflict (code) do nothing;")
for j, (k, p10) in enumerate(sorted(extra_products.items())):
    out.append(
        "insert into products (code, product_for_plan8, product_for_plan10, product_group_id, sort_order, is_template_row, is_group_head, head_code) values "
        f"({sql(k)}, null, {sql(p10)}, {sql(group_ids.get(k))}, {1000 + j}, false, false, null) on conflict (code) do nothing;")
out.append("")
out.append("insert into warehouse_yields (warehouse_name, product_for_plan10, yield_pct) values")
out.append(",\n".join(f"({sql(w)}, {sql(p)}, {sql(y)})" for w, p, y in yields))
out.append("on conflict (warehouse_name, product_for_plan10) do nothing;")
out.append("")
for t in transform_rules:
    out.append(f"insert into transform_rules (target_code, source_code, factor) values ({sql(t['target'])}, {sql(t['source'])}, {t['factor']}) on conflict (target_code, source_code) do nothing;")
out.append("")
for k, v in calc_params.items():
    out.append(f"insert into calc_parameters (code, value, description) values ({sql(k)}, {sql(str(v))}, {sql('จากสูตร Supply!J3: ' + j3)}) on conflict (code) do nothing;")
out.append("")
for wh, k, yo, tr in overrides:
    out.append(
        "insert into factory_product_settings (factory_id, product_code, yield_override, trim_yield, description) "
        f"select id, {sql(k)}, {sql(yo)}, {sql(tr)}, 'นำเข้าจากไฟล์ Template ของโรงงาน (WK52)' from factories where warehouse_name = {sql(wh)} "
        "on conflict (factory_id, product_code) do nothing;")
out += [""] + [f"alter table {t} enable trigger {t}_audit;" for t in AUDITED] + ["", "commit;", ""]
with open(SEED, "w", encoding="utf-8", newline="\n") as fh:
    fh.write("\n".join(out))
print("seed:", SEED, "| factories", len(factories), "active", len(active_map), "| products", len(products), "+", len(extra_products),
      "| yields", len(yields), "| rules", len(transform_rules), "| overrides", len(overrides))

# ---------------------------------------------------------------- fixtures
os.makedirs(FIX_DIR, exist_ok=True)
catalog = dict(products=products, transformRules=transform_rules, calcParams=calc_params)
with open(os.path.join(FIX_DIR, "catalog.json"), "w", encoding="utf-8") as fh:
    json.dump(catalog, fh, ensure_ascii=False, indent=1)

for fn in sorted(glob.glob(os.path.join(SRC, "*.xlsm"))):
    wf = openpyxl.load_workbook(fn)
    wv = openpyxl.load_workbook(fn, data_only=True)
    sf, sv = wf["Supply"], wv["Supply"]
    days = []
    for d in range(7):
        c = col(d, "supplyDefault")
        days.append(dict(date=iso(sv.cell(5, DAY0_COL + DAY_WIDTH * d).value), carcassWeight=num(sv.cell(2, c).value),
                         pigsUsed=num(sv.cell(4, c).value), expectedRecommended=num(sv.cell(3, c).value)))
    rows = []
    for p in products:
        r = p["row"]
        e_formula = sf[f"E{r}"].value
        row = dict(key=sv[f"D{r}"].value, yieldFg=num(sv[f"E{r}"].value),
                   yieldIsFormula=isinstance(e_formula, str) and e_formula.startswith("="),
                   trimYield=num(sv[f"G{r}"].value), yieldFgAdj=num(sv[f"F{r}"].value), days=[])
        for d in range(7):
            cell = {k: raw_input(sv.cell(r, col(d, k)).value) for k in
                    ("changeAmount", "supplyAdd", "demandAdd", "remarkDemand", "transform", "buffer", "remark")}
            exp = {k: num(sv.cell(r, col(d, k)).value) for k in
                   ("supply", "alloc", "supplyDefault", "fc", "orderBaseline", "supplyMinusFc", "afterTransform", "finalSupply")}
            formulas = {k: sf.cell(r, col(d, k)).value for k in ("supplyDefault", "fc", "orderBaseline")}
            row["days"].append(dict(input=cell, expected=exp,
                                    formula={k: v for k, v in formulas.items() if isinstance(v, str)}))
        rows.append(row)
    b = wv["BSM_020"]
    bf = wf["BSM_020"]
    bsm = []
    for i in range(2, b.max_row + 1):
        if b.cell(i, 1).value is None:
            continue
        qf = bf.cell(i, 17).value
        bsm.append(dict(date=iso(b.cell(i, 1).value), plantCode=b.cell(i, 2).value, groupId=b.cell(i, 4).value,
                        product=b.cell(i, 6).value, fcDomestic=num(b.cell(i, 12).value),
                        orderBaseline=num(b.cell(i, 16).value),
                        expected=dict(supplyForDomestic=num(b.cell(i, 15).value), transform=num(b.cell(i, 17).value),
                                      buffer=num(b.cell(i, 18).value)),
                        qFormulaFixed=isinstance(qf, str) and "$C$4:$C$76" in qf))
    g = wv["กรอก Supply"]
    fix = dict(file=os.path.basename(fn), nickname=sv["E2"].value, mondayDate=days[0]["date"], days=days, rows=rows, bsm020=bsm,
               yieldMaster=[dict(warehouse=wy.cell(r, 2).value, product10=wy.cell(r, 3).value, yieldPct=num(wy.cell(r, 4).value))
                            for r in range(2, wy.max_row + 1) if wy.cell(r, 2).value and wy.cell(r, 2).value == next(
                   (w for w, n in nicknames.items() if n == sv["E2"].value), None)],
               exportKeys=[g[f"C{r}"].value for r in range(4, 77)])
    name = re.sub(r"[^A-Za-z0-9]+", "_", os.path.basename(fn).replace(".xlsm", "")).strip("_") or "file"
    # keep Thai factory nickname in a separate field; filename uses a stable slug
    slug = {"คลองหลวง": "khlongluang", "รชล.นายายอาม": "nayayarm", "แปดริ้ว": "paetriew", "พระพุทธบาท": "template",
            "ลาดหลุมแก้ว": "ladlumkaew"}.get(sv["E2"].value, name)
    with open(os.path.join(FIX_DIR, f"{slug}.json"), "w", encoding="utf-8") as fh:
        json.dump(fix, fh, ensure_ascii=False)
    print("fixture:", slug, os.path.basename(fn), "rows", len(rows), "bsm", len(bsm))
