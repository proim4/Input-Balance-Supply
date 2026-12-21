# Input Balance Supply

Web application แทน Template Excel "Template_Supply_Wk" สำหรับกรอกและคำนวณ Supply รายสัปดาห์ของโรงงาน
ด้วย Business / Calculation Logic เดียวกับ Excel (ทดสอบเทียบค่าที่ Excel คำนวณในไฟล์จริงทุกช่อง)

- **Frontend:** React 19 + TypeScript + Vite + Tailwind — `frontend/` (deploy บน Vercel)
- **Backend:** Supabase (Postgres + RLS + RPC + Auth + Edge Function) — `supabase/`
- **Excel:** Import BSM020 / Template (.xls, .xlsx, .xlsm) · Export Template (สูตร สี Freeze Validation) และ BSM020 สำหรับอัปโหลด

| เอกสาร | |
|---|---|
| [docs/01-analysis.md](docs/01-analysis.md) | วิเคราะห์ไฟล์ Excel, Data Dictionary, สูตร, ข้อบกพร่องที่พบ, คำถามที่รอยืนยัน |
| [docs/02-design.md](docs/02-design.md) | สถาปัตยกรรม, Database Schema, RLS, Workflow |
| [docs/03-uat-test-cases.md](docs/03-uat-test-cases.md) | UAT Test Cases |
| [docs/04-user-manual.md](docs/04-user-manual.md) | คู่มือผู้ใช้ |
| [docs/05-deployment.md](docs/05-deployment.md) | การติดตั้ง Supabase / Vercel / พัฒนาบนเครื่อง |

```bash
cd frontend && npm install && npm run dev   # ต้องมี frontend/.env (ดู .env.example)
npm test                                    # Engine ↔ Excel + Export/Import round trip
```
