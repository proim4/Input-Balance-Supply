import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { manageUsers } from '../data/api';
import { useAuth } from '../hooks/useAuth';
import { errorMessage, supabase, usernameToEmail } from '../lib/supabase';

interface LoginFactory {
  id: number;
  name: string;
  region_code: string;
}

function Check({ checked, onChange, label, pill }: { checked: boolean; onChange: () => void; label: string; pill?: boolean }) {
  return (
    <label
      className={
        pill
          ? `flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition ${checked ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'}`
          : 'flex cursor-pointer items-center gap-2.5 py-1.5 text-sm text-slate-700'
      }
    >
      <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

// First-admin setup on the login screen (banner + display name + "สร้าง Admin").
// Hidden for now at the user's request; set to true to bring it back.
const FIRST_ADMIN_SETUP = false;

export default function Login() {
  const { session, profile, setScope, loading } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regions, setRegions] = useState<string[]>([]);
  const [picked, setPicked] = useState<number[] | null>(null); // null = all (เลือกทั้งหมด)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const { data: hasAdmin } = useQuery({
    queryKey: ['has_any_admin'],
    queryFn: async () => (await supabase.rpc('has_any_admin')).data as boolean,
    enabled: FIRST_ADMIN_SETUP,
  });
  const firstRun = FIRST_ADMIN_SETUP && hasAdmin === false;
  const { data: regionList = [] } = useQuery({
    queryKey: ['login_regions'],
    queryFn: async () => ((await supabase.rpc('login_region_list')).data ?? []) as { code: string; name: string }[],
  });
  const { data: factoryList = [] } = useQuery({
    queryKey: ['login_factories'],
    queryFn: async () => ((await supabase.rpc('login_factory_list')).data ?? []) as LoginFactory[],
  });

  const visible = useMemo(
    () => (regions.length ? factoryList.filter((f) => regions.includes(f.region_code)) : factoryList),
    [regions, factoryList],
  );
  // re-select everything visible when the region filter changes
  useEffect(() => setPicked(null), [regions]);
  const isPicked = (id: number) => picked === null || picked.includes(id);
  const allPicked = visible.every((f) => isPicked(f.id));

  if (!loading && session && profile) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (firstRun) {
        await manageUsers({ action: 'bootstrap', username, password, display_name: displayName || null });
      }
      const { error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(username), password });
      if (error) throw error;
      const ids = picked === null ? [] : visible.filter((f) => picked.includes(f.id)).map((f) => f.id);
      if (picked !== null && ids.length === 0) throw new Error('กรุณาเลือกโรงงานอย่างน้อย 1 โรงงาน');
      setScope({ regions, factoryIds: ids });
      navigate('/');
    } catch (ex) {
      setErr(errorMessage(ex));
      await supabase.auth.signOut();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-100 to-indigo-50 p-6">
      <form onSubmit={submit} className="w-full max-w-[460px] rounded-3xl bg-white p-8 shadow-xl ring-1 ring-slate-200">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-xl text-white">▦</div>
          <h1 className="text-xl font-semibold text-slate-800">Input Balance Supply</h1>
          <p className="text-sm text-slate-500">ระบบกรอก Supply รายสัปดาห์ · 25 โรงงาน</p>
        </div>

        {firstRun && (
          <div className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            ยังไม่มีผู้ดูแลระบบ — บัญชีที่สร้างตอนนี้จะเป็น <b>Admin</b> คนแรก
          </div>
        )}
        <div className="space-y-3">
          <div>
            <label className="label">Username</label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
          </div>
          {firstRun && (
            <div>
              <label className="label">ชื่อที่แสดง</label>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
          )}
          <div>
            <label className="label">รหัสผ่าน {firstRun && '(อย่างน้อย 8 ตัวอักษร)'}</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={firstRun ? 'new-password' : 'current-password'}
              required
            />
          </div>
        </div>

        <div className="mt-5">
          <div className="mb-2 text-sm font-semibold text-slate-700">
            ภาค <span className="font-normal text-slate-400">(เลือกได้หลายภาค · ไม่เลือก = ทุกภาค)</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {regionList.map((r) => (
              <Check
                key={r.code}
                pill
                label={r.name}
                checked={regions.includes(r.code)}
                onChange={() => setRegions((s) => (s.includes(r.code) ? s.filter((x) => x !== r.code) : [...s, r.code]))}
              />
            ))}
          </div>
        </div>

        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-700">โรงงาน</span>
            <Check
              label="เลือกทั้งหมด"
              checked={allPicked}
              onChange={() => setPicked(allPicked ? [] : null)}
            />
          </div>
          <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 px-4 py-2">
            {visible.map((f) => (
              <Check
                key={f.id}
                label={f.name}
                checked={isPicked(f.id)}
                onChange={() =>
                  setPicked((s) => {
                    const cur = s === null ? visible.map((v) => v.id) : s;
                    return cur.includes(f.id) ? cur.filter((x) => x !== f.id) : [...cur, f.id];
                  })
                }
              />
            ))}
            {!visible.length && <div className="py-2 text-sm text-slate-400">ไม่มีโรงงานในภาคที่เลือก</div>}
          </div>
        </div>

        {err && <div className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        <button className="btn-primary mt-5 w-full rounded-xl py-3 text-base" disabled={busy}>
          {busy ? 'กำลังเข้าสู่ระบบ...' : firstRun ? 'สร้าง Admin และเข้าสู่ระบบ' : 'เข้าสู่ระบบ'}
        </button>
      </form>
    </div>
  );
}
