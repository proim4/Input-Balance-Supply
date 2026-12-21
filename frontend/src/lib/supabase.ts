import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  throw new Error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copy frontend/.env.example to frontend/.env.');
}

export const supabase = createClient(url, anonKey);

export const USERNAME_EMAIL_DOMAIN = 'input-balance-supply.local';
export const usernameToEmail = (u: string) => `${u.trim().toLowerCase()}@${USERNAME_EMAIL_DOMAIN}`;

/** Supabase/PostgREST error -> readable Thai message (RPC exceptions already carry Thai text). */
export function errorMessage(e: unknown): string {
  if (!e) return 'เกิดข้อผิดพลาด';
  if (typeof e === 'string') return e;
  const err = e as { message?: string; details?: string; code?: string };
  const msg = err.message ?? String(e);
  if (msg.includes('Invalid login credentials')) return 'Username หรือรหัสผ่านไม่ถูกต้อง';
  if (err.code === '23505') return 'ข้อมูลซ้ำ: ' + (err.details ?? msg);
  if (err.code === '23503') return 'ข้อมูลถูกอ้างอิงอยู่ / อ้างอิงข้อมูลที่ไม่มี: ' + (err.details ?? msg);
  if (err.code === '42501') return msg.includes('row-level security') ? 'ไม่มีสิทธิ์ทำรายการนี้' : msg;
  return msg;
}

/** Fetch every row of a query (PostgREST caps responses at 1000 rows). */
export async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) return out;
  }
}
