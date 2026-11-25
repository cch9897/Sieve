import { useCallback, useEffect, useState } from 'react'

export type Theme = 'archive' | 'ink' | 'paper'

export const THEMES: { key: Theme; label: string; swatch: string }[] = [
  { key: 'archive', label: '档案馆', swatch: '#d6a55d' },
  { key: 'ink', label: '墨水', swatch: '#6aa6ff' },
  { key: 'paper', label: '宣纸', swatch: '#f5f0e6' },
]

const STORAGE_KEY = 'sieve-theme'

/** Browser chrome color per theme (matches each theme's --bg). */
const THEME_COLORS: Record<Theme, string> = {
  archive: '#0a0907',
  ink: '#0a0e14',
  paper: '#f5f0e6',
}

function readStored(): Theme {
  if (typeof window === 'undefined') return 'archive'
  try {
    const v = window.localStorage.getItem(STORAGE_KEY)
    if (v === 'archive' || v === 'ink' || v === 'paper') return v
  } catch { /* ignore */ }
  return 'archive'
}

/** Apply a theme to <html data-theme="…">. Safe to call before React mounts. */
export function applyTheme(theme: Theme) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', theme)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme])
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStored)

  // Sync the DOM whenever the theme changes.
  useEffect(() => {
    applyTheme(theme)
    try { window.localStorage.setItem(STORAGE_KEY, theme) } catch { /* ignore */ }
  }, [theme])

  // Sync theme across open tabs.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return
      if (e.newValue === 'archive' || e.newValue === 'ink' || e.newValue === 'paper') setTheme(e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const changeTheme = useCallback((t: Theme) => setTheme(t), [])

  return { theme, setTheme: changeTheme }
}
