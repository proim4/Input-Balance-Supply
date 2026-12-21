import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useScopedFactories } from '../hooks/useData';

const ROLE_LABEL = { admin: 'Admin', central: 'Central Planning', factory: 'Factory User' } as const;

interface MenuItem {
  to: string;
  label: string;
  icon: string;
  show: (r: { isAdmin: boolean; isCentral: boolean }) => boolean;
}
const MENU: MenuItem[] = [
  { to: '/', label: 'Dashboard', icon: '▦', show: () => true },
  { to: '/input', label: 'Input Balance Supply', icon: '✎', show: () => true },
  { to: '/overview', label: 'Factory Overview', icon: '▤', show: () => true },
  { to: '/masters', label: 'Master Management', icon: '☰', show: (r) => r.isCentral },
  { to: '/import-export', label: 'Import / Export', icon: '⇅', show: () => true },
  { to: '/history', label: 'Data History', icon: '⟲', show: () => true },
  { to: '/users', label: 'User Management', icon: '👤', show: (r) => r.isAdmin },
  { to: '/settings', label: 'System Settings', icon: '⚙', show: (r) => r.isCentral },
];

export default function Layout() {
  const { profile, isAdmin, isCentral, signOut, scope } = useAuth();
  const factories = useScopedFactories();
  const navigate = useNavigate();
  const { search } = useLocation();
  // keep ?week= when moving between pages (drop factory unless the target uses it)
  const keep = new URLSearchParams(search);
  const carry = (to: string) => {
    const p = new URLSearchParams();
    if (keep.get('week')) p.set('week', keep.get('week')!);
    if (keep.get('factory') && ['/input', '/import-export', '/history'].includes(to)) p.set('factory', keep.get('factory')!);
    const s = p.toString();
    return s ? `${to}?${s}` : to;
  };
  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col bg-slate-900 text-slate-200">
        <div className="border-b border-slate-800 px-5 py-4">
          <div className="text-[15px] font-semibold text-white">Input Balance Supply</div>
          <div className="text-xs text-slate-400">PLP · Supply Planning</div>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {MENU.filter((m) => m.show({ isAdmin, isCentral })).map((m) => (
            <NavLink
              key={m.to}
              to={carry(m.to)}
              end={m.to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-brand-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'}`
              }
            >
              <span className="w-4 text-center opacity-80">{m.icon}</span>
              {m.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-800 p-3 text-xs">
          <div className="font-medium text-white">{profile?.display_name || profile?.username}</div>
          <div className="text-slate-400">{profile ? ROLE_LABEL[profile.role] : ''}</div>
          <div className="mt-1 text-slate-500">
            ขอบเขต: {scope.regions.length ? scope.regions.join(', ') : 'ทุกภาค'} · {factories.length} โรงงาน
          </div>
          <button
            className="mt-2 w-full rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800"
            onClick={async () => {
              await signOut();
              navigate('/login');
            }}
          >
            ออกจากระบบ
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto p-5">
        <Outlet />
      </main>
    </div>
  );
}
