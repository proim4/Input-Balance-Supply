import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Modal, PageHeader, Spinner, useToast } from '../components/ui';
import { manageUsers } from '../data/api';
import { useAuth } from '../hooks/useAuth';
import { useMasters } from '../hooks/useData';
import { errorMessage } from '../lib/supabase';
import { formatDateTime } from '../lib/week';
import type { Profile, Role } from '../types/db';

type UserRow = Profile & { factory_ids: number[]; last_sign_in_at: string | null; created_at: string };
const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', central: 'Central Planning', factory: 'Factory User' };

interface Form {
  id?: string;
  username: string;
  display_name: string;
  password: string;
  role: Role;
  status: 'active' | 'inactive';
  factory_ids: number[];
}

export default function UserManagement() {
  const toast = useToast();
  const { profile } = useAuth();
  const { data: masters } = useMasters();
  const { data, isLoading, refetch, error } = useQuery({ queryKey: ['users'], queryFn: () => manageUsers<{ users: UserRow[] }>({ action: 'list' }) });
  const [form, setForm] = useState<Form | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const factories = useMemo(() => (masters?.factories ?? []).filter((f) => f.in_scope || f.status === 'active'), [masters]);
  const fname = (id: number) => masters?.factories.find((f) => f.id === id)?.name ?? `#${id}`;

  const users = (data?.users ?? []).filter((u) => !search || `${u.username} ${u.display_name ?? ''}`.toLowerCase().includes(search.toLowerCase()));

  const save = async () => {
    if (!form) return;
    if (!form.id && !/^[a-zA-Z0-9._-]{3,}$/.test(form.username)) return toast('error', 'Username ต้องเป็น a-z 0-9 . _ - อย่างน้อย 3 ตัว');
    if (!form.id && form.password.length < 8) return toast('error', 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
    if (form.role === 'factory' && !form.factory_ids.length) return toast('error', 'Factory User ต้องมีโรงงานที่รับผิดชอบอย่างน้อย 1 โรงงาน');
    setBusy(true);
    try {
      if (form.id)
        await manageUsers({
          action: 'update',
          id: form.id,
          display_name: form.display_name || null,
          role: form.role,
          status: form.status,
          password: form.password || undefined,
          factory_ids: form.factory_ids,
        });
      else
        await manageUsers({
          action: 'create',
          username: form.username.toLowerCase(),
          password: form.password,
          display_name: form.display_name || null,
          role: form.role,
          factory_ids: form.factory_ids,
        });
      toast('success', 'บันทึกผู้ใช้แล้ว');
      setForm(null);
      await refetch();
    } catch (e) {
      toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="User Management"
        subtitle="Admin: ทุกสิทธิ์ · Central Planning: ดูทุกโรงงาน/จัดการ Master/รอบ · Factory User: กรอกเฉพาะโรงงานที่ได้รับสิทธิ์"
        actions={
          <button className="btn-primary" onClick={() => setForm({ username: '', display_name: '', password: '', role: 'factory', status: 'active', factory_ids: [] })}>
            + เพิ่มผู้ใช้
          </button>
        }
      />
      <input className="input mb-3 w-64" placeholder="ค้นหาผู้ใช้..." value={search} onChange={(e) => setSearch(e.target.value)} />
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <div className="text-red-600">{errorMessage(error)}</div>
      ) : (
        <div className="card overflow-auto">
          <table className="table-std">
            <thead>
              <tr>
                <th>Username</th>
                <th>ชื่อ</th>
                <th>Role</th>
                <th>โรงงาน</th>
                <th>สถานะ</th>
                <th>เข้าระบบล่าสุด</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={u.status === 'inactive' ? 'text-slate-400' : ''}>
                  <td className="font-mono">{u.username}</td>
                  <td>{u.display_name}</td>
                  <td>{ROLE_LABEL[u.role]}</td>
                  <td className="max-w-md text-xs">{u.role === 'factory' ? u.factory_ids.map(fname).join(', ') || <span className="text-red-600">ยังไม่กำหนด</span> : 'ทุกโรงงาน'}</td>
                  <td>{u.status === 'active' ? 'ใช้งาน' : 'ปิดใช้งาน'}</td>
                  <td>{formatDateTime(u.last_sign_in_at)}</td>
                  <td className="text-right">
                    <button
                      className="btn-secondary px-2 py-1 text-xs"
                      onClick={() => setForm({ id: u.id, username: u.username, display_name: u.display_name ?? '', password: '', role: u.role, status: u.status, factory_ids: u.factory_ids })}
                    >
                      แก้ไข
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={!!form}
        title={form?.id ? `แก้ไขผู้ใช้ ${form.username}` : 'เพิ่มผู้ใช้'}
        onClose={() => setForm(null)}
        wide
        footer={
          <>
            <button className="btn-secondary" onClick={() => setForm(null)}>
              ยกเลิก
            </button>
            <button className="btn-primary" onClick={() => void save()} disabled={busy}>
              บันทึก
            </button>
          </>
        }
      >
        {form && (
          <div className="grid gap-3 md:grid-cols-2">
            <label>
              <span className="label">Username</span>
              <input className="input" value={form.username} disabled={!!form.id} onChange={(e) => setForm({ ...form, username: e.target.value })} autoFocus />
            </label>
            <label>
              <span className="label">ชื่อที่แสดง</span>
              <input className="input" value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
            </label>
            <label>
              <span className="label">{form.id ? 'รหัสผ่านใหม่ (เว้นว่าง = ไม่เปลี่ยน)' : 'รหัสผ่าน (≥ 8 ตัว)'}</span>
              <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </label>
            <label>
              <span className="label">Role</span>
              <select className="input" value={form.role} disabled={form.id === profile?.id} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
            {form.id && (
              <label>
                <span className="label">สถานะ</span>
                <select className="input" value={form.status} disabled={form.id === profile?.id} onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'inactive' })}>
                  <option value="active">ใช้งาน</option>
                  <option value="inactive">ปิดใช้งาน</option>
                </select>
              </label>
            )}
            {form.role === 'factory' && (
              <div className="md:col-span-2">
                <div className="mb-1 flex items-center justify-between">
                  <span className="label">โรงงานที่รับผิดชอบ ({form.factory_ids.length})</span>
                </div>
                <div className="grid max-h-64 grid-cols-1 gap-1 overflow-auto rounded-md border border-slate-200 p-2 md:grid-cols-2">
                  {factories.map((f) => (
                    <label key={f.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={form.factory_ids.includes(f.id)}
                        onChange={(e) =>
                          setForm({ ...form, factory_ids: e.target.checked ? [...form.factory_ids, f.id] : form.factory_ids.filter((x) => x !== f.id) })
                        }
                      />
                      <span className="text-xs text-slate-400">{f.region_code}</span> {f.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
