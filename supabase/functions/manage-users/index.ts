// manage-users: the only writer of profiles / user_factories / auth users.
// Actions: bootstrap (first admin, callable before anyone exists), list, create, update.
import { createClient } from 'npm:@supabase/supabase-js@2';

const EMAIL_DOMAIN = 'input-balance-supply.local';
const USERNAME = /^[a-z0-9_.-]{3,32}$/;
const ROLES = ['admin', 'central', 'factory'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }
  const action = String(body.action ?? '');

  async function audit(action: string, record: string, details: unknown, userId: string | null, userName: string) {
    await admin.from('audit_log').insert({ action, table_name: 'profiles', record_id: record, details, user_id: userId, user_name: userName });
  }

  async function createUser(username: string, password: string, display: string | null, role: string) {
    const u = username.trim().toLowerCase();
    if (!USERNAME.test(u)) throw new Error('Username ต้องเป็น a-z 0-9 _ . - ยาว 3-32 ตัวอักษร');
    if (String(password).length < 8) throw new Error('รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
    if (!ROLES.includes(role)) throw new Error('Role ไม่ถูกต้อง');
    const { data, error } = await admin.auth.admin.createUser({
      email: `${u}@${EMAIL_DOMAIN}`,
      password,
      email_confirm: true,
      user_metadata: { username: u },
    });
    if (error) throw new Error(error.message.includes('already') ? `Username "${u}" มีอยู่แล้ว` : error.message);
    const { error: pe } = await admin.from('profiles').insert({ id: data.user.id, username: u, display_name: display, role });
    if (pe) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw new Error(pe.message);
    }
    return data.user.id;
  }

  try {
    if (action === 'bootstrap') {
      const { count } = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'admin');
      if ((count ?? 0) > 0) return json({ error: 'มีผู้ดูแลระบบแล้ว' }, 403);
      const id = await createUser(String(body.username), String(body.password), (body.display_name as string) ?? null, 'admin');
      await audit('bootstrap_admin', id, { username: body.username }, id, String(body.username));
      return json({ id });
    }

    // every other action: caller must be an active admin
    const token = req.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    const { data: caller } = await admin.auth.getUser(token);
    if (!caller?.user) return json({ error: 'ต้องเข้าสู่ระบบ' }, 401);
    const { data: me } = await admin.from('profiles').select('role,status,username').eq('id', caller.user.id).single();
    if (!me || me.role !== 'admin' || me.status !== 'active') return json({ error: 'เฉพาะ Admin เท่านั้น' }, 403);

    if (action === 'list') {
      const [{ data: profiles }, { data: links }, { data: authUsers }] = await Promise.all([
        admin.from('profiles').select('*').order('username'),
        admin.from('user_factories').select('user_id,factory_id'),
        admin.auth.admin.listUsers({ perPage: 1000 }),
      ]);
      const lastSignIn = new Map(authUsers?.users.map((u) => [u.id, u.last_sign_in_at]) ?? []);
      return json({
        users: (profiles ?? []).map((p) => ({
          ...p,
          factory_ids: (links ?? []).filter((l) => l.user_id === p.id).map((l) => l.factory_id),
          last_sign_in_at: lastSignIn.get(p.id) ?? null,
        })),
      });
    }

    if (action === 'create') {
      const id = await createUser(String(body.username), String(body.password), (body.display_name as string) ?? null, String(body.role));
      const factoryIds = (body.factory_ids as number[]) ?? [];
      if (factoryIds.length) await admin.from('user_factories').insert(factoryIds.map((f) => ({ user_id: id, factory_id: f })));
      await audit('create_user', id, { username: body.username, role: body.role, factory_ids: factoryIds }, caller.user.id, me.username);
      return json({ id });
    }

    if (action === 'update') {
      const id = String(body.id);
      const patch: Record<string, unknown> = {};
      if (body.display_name !== undefined) patch.display_name = body.display_name;
      if (body.role !== undefined) {
        if (!ROLES.includes(String(body.role))) return json({ error: 'Role ไม่ถูกต้อง' }, 400);
        patch.role = body.role;
      }
      if (body.status !== undefined) patch.status = body.status === 'inactive' ? 'inactive' : 'active';
      if (id === caller.user.id && (patch.role && patch.role !== 'admin' || patch.status === 'inactive'))
        return json({ error: 'ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตัวเองได้' }, 400);
      if (Object.keys(patch).length) {
        patch.updated_at = new Date().toISOString();
        const { error } = await admin.from('profiles').update(patch).eq('id', id);
        if (error) throw new Error(error.message);
      }
      if (body.password) {
        if (String(body.password).length < 8) return json({ error: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร' }, 400);
        const { error } = await admin.auth.admin.updateUserById(id, { password: String(body.password) });
        if (error) throw new Error(error.message);
      }
      if (Array.isArray(body.factory_ids)) {
        await admin.from('user_factories').delete().eq('user_id', id);
        const ids = body.factory_ids as number[];
        if (ids.length) await admin.from('user_factories').insert(ids.map((f) => ({ user_id: id, factory_id: f })));
      }
      await audit('update_user', id, { ...patch, password_changed: Boolean(body.password), factory_ids: body.factory_ids }, caller.user.id, me.username);
      return json({ ok: true });
    }
    return json({ error: `unknown action ${action}` }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});
