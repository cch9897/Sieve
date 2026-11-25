import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type ToastKind = 'success' | 'error' | 'info' | 'warning'

interface Toast {
  id: number
  kind: ToastKind
  message: string
}

interface ToastContextValue {
  toast: (message: string, kind?: ToastKind) => void
}

export const ToastContext = createContext<ToastContextValue | null>(null)

let nextId = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = nextId++
    setToasts(prev => [...prev.slice(-4), { id, kind, message }])
    window.setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id))
    }, 3500)
  }, [])

  const dismiss = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }, [])

  // Stable identity: toast pop/dismiss re-renders must not re-render the
  // whole consuming tree (toast is a stable useCallback([]) reference).
  const value = useMemo(() => ({ toast }), [toast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="fixed right-4 top-[calc(var(--header-height)+12px)] z-[60] flex flex-col gap-2"
        role="region"
        aria-label="通知"
        aria-live="polite"
      >
        {toasts.map(t => (
          <div
            key={t.id}
            className={[
              'rise-in flex items-center gap-3 rounded-ed-md border border-[var(--line)] border-l-[3px] px-4 py-3 text-sm shadow-[var(--shadow-md)] backdrop-blur-md',
              t.kind === 'success' ? 'border-l-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]'
                : t.kind === 'error' ? 'border-l-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'
                : t.kind === 'warning' ? 'border-l-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'border-l-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]',
            ].join(' ')}
          >
            <span aria-hidden="true">
              {t.kind === 'success' ? '✓' : t.kind === 'error' ? '✕' : t.kind === 'warning' ? '⚠' : 'ℹ'}
            </span>
            <span className="flex-1">{t.message}</span>
            <button
              onClick={() => dismiss(t.id)}
              aria-label="关闭通知"
              className="text-[var(--muted)] transition-colors hover:text-[var(--text)]"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within ToastProvider')
  return ctx
}
