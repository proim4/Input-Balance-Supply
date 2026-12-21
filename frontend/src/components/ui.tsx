import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import type { InputStatus, ValidationStatus } from '../types/db';

// ------------------------------------------------------------------ toast
type ToastKind = 'success' | 'error' | 'info' | 'warning';
interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}
const ToastCtx = createContext<(kind: ToastKind, text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  const color: Record<ToastKind, string> = {
    success: 'bg-emerald-600',
    error: 'bg-red-600',
    info: 'bg-slate-800',
    warning: 'bg-amber-500',
  };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-[100] flex flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} className={`pointer-events-auto max-w-md rounded-lg px-4 py-2.5 text-sm text-white shadow-lg ${color[t.kind]}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ------------------------------------------------------------------ badges
export const STATUS_META: Record<string, { label: string; cls: string; dot: string }> = {
  submitted: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', dot: 'bg-emerald-500' },
  in_progress: { label: 'In Progress', cls: 'bg-amber-50 text-amber-700 ring-amber-200', dot: 'bg-amber-400' },
  error: { label: 'Error / Incomplete', cls: 'bg-red-50 text-red-700 ring-red-200', dot: 'bg-red-500' },
  not_started: { label: 'Not Started', cls: 'bg-slate-100 text-slate-600 ring-slate-200', dot: 'bg-slate-400' },
};

/** Display status: Error overrides In Progress when the last validation had errors. */
export function displayStatus(status: InputStatus, validation: ValidationStatus, errorCount: number): keyof typeof STATUS_META {
  if (status === 'submitted') return 'submitted';
  if (status === 'in_progress' && (validation === 'error' || errorCount > 0)) return 'error';
  return status;
}

export function StatusBadge({ status }: { status: keyof typeof STATUS_META }) {
  const m = STATUS_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${m.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
      {m.label}
    </span>
  );
}

export function ValidationBadge({ v, errors, warnings }: { v: ValidationStatus; errors: number; warnings: number }) {
  if (!v) return <span className="text-slate-400">-</span>;
  if (v === 'error') return <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">Error {errors}</span>;
  if (v === 'warning') return <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-700">Warning {warnings}</span>;
  return <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-700">Pass</span>;
}

// ------------------------------------------------------------------ modal / confirm
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={onClose}>
      <div
        className={`card flex max-h-[90vh] w-full flex-col ${wide ? 'max-w-5xl' : 'max-w-lg'}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="font-semibold">{title}</h3>
          <button className="btn-ghost px-2" onClick={onClose} aria-label="ปิด">
            ✕
          </button>
        </div>
        <div className="overflow-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmText?: string;
  danger?: boolean;
}
const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal
        open={!!state}
        title={state?.title}
        onClose={() => close(false)}
        footer={
          <>
            <button className="btn-secondary" onClick={() => close(false)}>
              ยกเลิก
            </button>
            <button className={state?.danger ? 'btn-danger' : 'btn-primary'} onClick={() => close(true)} autoFocus>
              {state?.confirmText ?? 'ยืนยัน'}
            </button>
          </>
        }
      >
        <div className="text-sm text-slate-700">{state?.message}</div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}

// ------------------------------------------------------------------ misc
export const Spinner = ({ label }: { label?: string }) => (
  <div className="flex items-center gap-2 p-6 text-sm text-slate-500">
    <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-600" />
    {label ?? 'กำลังโหลด...'}
  </div>
);

export const PageHeader = ({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 className="text-xl font-semibold text-slate-800">{title}</h1>
      {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

export function KpiCard({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: string; sub?: ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone ?? 'text-slate-800'}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function downloadBlob(data: BlobPart, fileName: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
