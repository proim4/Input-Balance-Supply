# 05 · Deployment

## ส่วนประกอบ
| ส่วน | ที่อยู่ |
|---|---|
| Database / Auth / Edge Function | Supabase project `input-balance-supply` (ref `mjtkdmzqegvnbrbneaem`, Singapore) |
| Frontend | Vercel (Static SPA จากโฟลเดอร์ `frontend`) |
| Source | GitHub (private) |

## Supabase (ติดตั้งแล้ว)
```bash
npx supabase link --project-ref mjtkdmzqegvnbrbneaem
npx supabase db push --remote -p "<DB password>"                 # migrations 0001–0004
npx supabase functions deploy manage-users --use-api              # Edge Function จัดการผู้ใช้
```
- รหัสผ่านฐานข้อมูลอยู่ใน `.env.local` (`SUPABASE_DB_PASSWORD`) — ห้าม commit
- ผู้ใช้ทั้งหมดสร้างผ่าน Edge Function (username → อีเมลภายใน `@input-balance-supply.local`, ยืนยันให้อัตโนมัติ) — ไม่ต้องตั้งค่า Auth เพิ่ม
- สร้าง seed ใหม่จาก Excel: `python -W ignore scripts/extract_from_excel.py "1. INput to Create"` (สร้าง 0003 + fixtures)

## Vercel
1. Vercel Dashboard › **Add New… › Project** › Import repository จาก GitHub
2. **Root Directory:** `frontend` · Framework: Vite (Build `npm run build`, Output `dist`)
3. **Environment Variables:**
   - `VITE_SUPABASE_URL` = `https://mjtkdmzqegvnbrbneaem.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` = anon public key (Supabase › Project Settings › API)
4. Deploy — `frontend/vercel.json` ส่งทุก path ไปที่ `index.html` (SPA routing)
5. เปิด URL ครั้งแรก → สร้าง Admin คนแรก → Settings › สร้าง Week

## พัฒนาบนเครื่อง
```bash
cd frontend
cp .env.example .env     # ใส่ URL / anon key
npm install
npm run dev              # http://localhost:5173
npm test                 # Engine ↔ Excel compatibility + Export/Import round trip
npm run build
```

## เพิ่มโรงงานในอนาคต
Master Management › Factory Master › เพิ่ม (WarehouseForPlan1, Nickname, Plant Code, ภาค, ติ๊ก "อยู่ในรอบกรอก")
→ Master › %Yield FG เพิ่ม Yield ของทุกกลุ่ม (Import Excel ได้) → Week ที่สร้างหลังจากนี้จะมีโรงงานใหม่ (Week ที่มีอยู่: กด "สร้างรอบ" ซ้ำเพื่อเพิ่มรายการกรอก)
