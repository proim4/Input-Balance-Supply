import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import { Spinner } from './components/ui';
import { useAuth } from './hooks/useAuth';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const InputSupply = lazy(() => import('./pages/InputSupply'));
const FactoryOverview = lazy(() => import('./pages/FactoryOverview'));
const MasterManagement = lazy(() => import('./pages/MasterManagement'));
const ImportExport = lazy(() => import('./pages/ImportExport'));
const DataHistory = lazy(() => import('./pages/DataHistory'));
const Settings = lazy(() => import('./pages/Settings'));

function Guard({ children, need }: { children: ReactNode; need?: 'admin' | 'central' }) {
  const { session, profile, loading, isAdmin, isCentral, signOut } = useAuth();
  if (loading) return <Spinner />;
  if (!session) return <Spinner label="กำลังเชื่อมต่อระบบ..." />;
  if (!profile) return <Spinner label="กำลังโหลดข้อมูลผู้ใช้..." />;
  if (profile.status !== 'active')
    return (
      <div className="p-10 text-center">
        <p className="mb-3 text-slate-700">บัญชีนี้ถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ</p>
        <button className="btn-secondary" onClick={() => void signOut()}>
          ออกจากระบบ
        </button>
      </div>
    );
  if (need === 'admin' && !isAdmin) return <div className="p-6 text-slate-600">เฉพาะ Admin เท่านั้น</div>;
  if (need === 'central' && !isCentral) return <div className="p-6 text-slate-600">เฉพาะ Admin / Central Planning เท่านั้น</div>;
  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route
          element={
            <Guard>
              <Layout />
            </Guard>
          }
        >
          <Route index element={<Navigate to="/import" replace />} />
          <Route path="import" element={<ImportExport mode="import" />} />
          <Route path="input" element={<InputSupply />} />
          <Route path="export" element={<ImportExport mode="export" />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="overview" element={<FactoryOverview />} />
          <Route path="masters" element={<Guard need="central"><MasterManagement /></Guard>} />
          <Route path="import-export" element={<Navigate to="/import" replace />} />
          <Route path="history" element={<DataHistory />} />
          <Route path="settings" element={<Guard need="central"><Settings /></Guard>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
