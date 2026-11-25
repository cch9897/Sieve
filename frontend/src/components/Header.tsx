import SegmentedTabs from './SegmentedTabs'
import ThemeSwitcher from './ThemeSwitcher'
import type { View } from '../types'
import type { Theme } from '../hooks/useTheme'

interface HeaderProps {
  view: View
  onViewChange: (v: View) => void
  theme: Theme
  onThemeChange: (t: Theme) => void
}

const tabs: { key: HeaderProps['view']; label: string }[] = [
  { key: 'gallery', label: '图库' },
  { key: 'novels', label: '小说' },
  { key: 'labeler', label: '标注' },
  { key: 'danbooru', label: 'Danbooru' },
  { key: 'artists', label: '画师' },
  { key: 'stats', label: '统计' },
]

export default function Header({ view, onViewChange, theme, onThemeChange }: HeaderProps) {
  return (
    <header className="sticky top-0 z-40 px-2 pt-2 md:px-6 md:pt-4">
      <div className="editorial-panel mx-auto max-w-[1920px] rounded-ed-xl">
        <div className="flex h-12 items-center justify-between gap-3 px-3 md:h-14 md:px-5">
          <button
            onClick={() => onViewChange('gallery')}
            aria-label="Sieve — 回到图库"
            className="press group flex min-w-0 items-baseline gap-2.5 rounded-ed-sm px-1 py-0.5"
          >
            <span className="editorial-title text-xl leading-none tracking-[0.1em] text-[var(--text)] transition-colors duration-200 group-hover:text-[var(--accent)] md:text-[22px]">
              Sieve
            </span>
            <span className="micro-label hidden text-[9px] sm:inline">Private Archive</span>
          </button>

          <div className="flex items-center gap-2 md:gap-3">
            <ThemeSwitcher theme={theme} setTheme={onThemeChange} />
            <nav aria-label="主导航" className="hidden md:block">
              <SegmentedTabs value={view} options={tabs} onChange={onViewChange} ariaLabel="主导航" />
            </nav>
          </div>
        </div>
      </div>
    </header>
  )
}
