import { useEffect, useRef, useState } from 'react'
import { THEMES, type Theme } from '../hooks/useTheme'

interface ThemeSwitcherProps {
  theme: Theme
  setTheme: (t: Theme) => void
}

export default function ThemeSwitcher({ theme, setTheme }: ThemeSwitcherProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        // Return focus to the trigger — the focused menu item is about to unmount.
        btnRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const current = THEMES.find(t => t.key === theme) ?? THEMES[0]

  return (
    <div ref={ref} className="relative">
      <button
        ref={btnRef}
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`主题：${current.label}，点击切换`}
        title="切换主题"
        className="flex items-center gap-2 rounded-ed-sm border border-[var(--line)] bg-[var(--panel-strong)] px-2.5 py-1.5 text-xs text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--text)]"
      >
        <span
          className="h-3 w-3 rounded-full ring-1 ring-black/20"
          style={{ backgroundColor: current.swatch }}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">{current.label}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="选择主题"
          className="absolute right-0 top-full z-50 mt-2 min-w-40 overflow-hidden rounded-ed-md border border-[var(--line)] bg-[var(--panel-strong)] p-1 shadow-lg shadow-black/30 backdrop-blur-md"
        >
          {THEMES.map(t => (
            <button
              key={t.key}
              role="menuitemradio"
              aria-checked={t.key === theme}
              onClick={() => { setTheme(t.key); setOpen(false); btnRef.current?.focus() }}
              className={[
                'flex w-full items-center gap-2.5 rounded-ed-sm px-2.5 py-1.5 text-left text-xs transition-colors',
                t.key === theme
                  ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-ed-surface-hover hover:text-[var(--text)]',
              ].join(' ')}
            >
              <span
                className="h-3.5 w-3.5 rounded-full ring-1 ring-black/20"
                style={{ backgroundColor: t.swatch }}
                aria-hidden="true"
              />
              <span className="flex-1">{t.label}</span>
              {t.key === theme && (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M2.5 6.5l2.5 2.5 4.5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
