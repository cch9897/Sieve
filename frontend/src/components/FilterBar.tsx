import { memo, useMemo } from 'react'
import { getSourceMeta } from '../sourceMeta'
import type { GalleryMode, MediaFilter } from '../types'
import FilterChip from './FilterChip'

interface FilterBarProps {
  sources: string[]
  sourceCounts?: Record<string, number>
  dates: string[]
  selectedSource: string
  selectedDate: string
  selectedMedia: MediaFilter
  sort: string
  onSourceChange: (s: string) => void
  onDateChange: (d: string) => void
  onMediaChange: (m: MediaFilter) => void
  onSortChange: (s: string) => void
  total: number
  mode: GalleryMode
  onModeChange: (mode: GalleryMode) => void
  expanded: boolean
  onExpandedChange: (expanded: boolean | ((prev: boolean) => boolean)) => void
  searchQuery?: string
  onSearchChange?: (q: string) => void
  onClearAll?: () => void
}

function FilterBar({
  sources, sourceCounts, dates, selectedSource, selectedDate, selectedMedia, sort,
  onSourceChange, onDateChange, onMediaChange, onSortChange, total,
  mode, onModeChange, expanded, onExpandedChange, searchQuery, onSearchChange, onClearAll,
}: FilterBarProps) {
  const activeCount = useMemo(() => {
    let count = 0
    if (selectedSource) count += 1
    if (selectedDate) count += 1
    if (selectedMedia) count += 1
    if (sort !== 'newest') count += 1
    return count
  }, [selectedSource, selectedDate, selectedMedia, sort])

  const clearAll = () => {
    if (onClearAll) { onClearAll(); return }
    onSearchChange?.('')
    onSourceChange('')
    onDateChange('')
    onMediaChange('')
    onSortChange('newest')
  }

  const hasChips = Boolean(selectedSource || selectedDate || selectedMedia)

  return (
    <div className="sticky z-30 px-3 pt-3 md:top-[calc(var(--header-height)+10px)] md:px-6 md:pt-4 top-[calc(var(--header-height)+8px)]">
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {`显示 ${total} 项`}
      </div>
      <div className="editorial-panel mx-auto max-w-[1920px] rounded-ed-xl px-3 py-1.5 md:px-4">
        {/* Compact single-line toolbar (~44px) */}
        <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1.5">
          <div className="micro-label hidden lg:block">Gallery Filters</div>

          {onSearchChange && (
            <>
              <div className="relative min-w-0 flex-1 basis-44 md:max-w-xs">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ed-muted">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  type="text"
                  value={searchQuery || ''}
                  onChange={e => onSearchChange(e.target.value)}
                  placeholder="搜索 source_id 或 文件路径…"
                  aria-label="搜索图片"
                  className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] py-1.5 pl-9 pr-3 text-sm text-[var(--text)] transition-colors duration-[var(--dur-2)] placeholder:text-[rgb(var(--muted-rgb)/0.70)] hover:border-[var(--line-strong)]"
                />
              </div>
              {searchQuery && (
                <button
                  onClick={() => onSearchChange('')}
                  aria-label="清除搜索"
                  className="rounded-ed-sm border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--muted)] transition-colors duration-[var(--dur-2)] hover:border-[var(--line-strong)] hover:text-[var(--text)]"
                >
                  清除
                </button>
              )}
            </>
          )}

          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <div className="inline-flex shrink-0 items-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-bg-soft p-1 text-sm">
              <ModeButton active={!selectedMedia} onClick={() => onMediaChange('')}>全部</ModeButton>
              <ModeButton active={selectedMedia === 'image'} onClick={() => onMediaChange('image')}>图片</ModeButton>
              <ModeButton active={selectedMedia === 'video'} onClick={() => onMediaChange('video')}>视频</ModeButton>
            </div>

            <div className="inline-flex shrink-0 items-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-bg-soft p-1 text-sm">
              <ModeButton active={mode === 'infinite'} onClick={() => onModeChange('infinite')}>无限滚动</ModeButton>
              <ModeButton active={mode === 'paged'} onClick={() => onModeChange('paged')}>分页</ModeButton>
            </div>

            <button
              onClick={() => onExpandedChange(v => !v)}
              aria-expanded={expanded}
              aria-controls="gallery-filter-panel"
              className={[
                'xl:hidden inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ed-md border px-3 py-1.5 text-sm transition-colors duration-[var(--dur-2)]',
                activeCount > 0 || expanded
                  ? 'border-[var(--line-strong)] bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16" /><path d="M7 12h10" /><path d="M10 17h4" />
              </svg>
              筛选
              {activeCount > 0 && (
                <span className="numeric rounded-full border border-[var(--line-strong)] bg-black/20 px-1.5 py-0.5 text-[10px] text-[var(--text)]">{activeCount}</span>
              )}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`transition-transform duration-[var(--dur-2)] ${expanded ? 'rotate-180' : ''}`}>
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>

            {activeCount > 0 && (
              <button
                onClick={clearAll}
                className="inline-flex min-h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-ed-sm border border-[var(--line)] px-2.5 py-1.5 text-xs uppercase tracking-[0.18em] text-[var(--muted)] transition-colors duration-[var(--dur-2)] hover:border-[var(--line-strong)] hover:text-[var(--text)]"
              >
                Reset
              </button>
            )}

            <div className="hidden shrink-0 items-baseline gap-2 whitespace-nowrap pl-1 sm:flex">
              <span className="micro-label">总藏品</span>
              <span className="numeric text-sm text-[var(--text)]">{total} 项</span>
            </div>
          </div>
        </div>

        {/* Active filter chips — single horizontal scroll row */}
        {hasChips && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1.5 pt-2">
            {selectedSource && <FilterChip label="来源" value={getSourceMeta(selectedSource).label} onDismiss={() => onSourceChange('')} />}
            {selectedDate && <FilterChip label="日期" value={selectedDate} onDismiss={() => onDateChange('')} />}
            {selectedMedia && <FilterChip label="媒介" value={selectedMedia === 'image' ? '静态图像' : '动态影像'} onDismiss={() => onMediaChange('')} />}
          </div>
        )}

        {/* Collapsible select panel — CSS-driven collapse; always visible on xl.
            `invisible` when collapsed keeps the hidden selects out of the tab
            order (max-h-0 + opacity-0 alone leaves them keyboard-focusable). */}
        <div id="gallery-filter-panel" className={`overflow-hidden transition-all duration-300 ${expanded ? 'rise-in max-h-[500px] opacity-100' : 'max-h-0 opacity-0 invisible'} xl:visible xl:max-h-none xl:opacity-100`}>
          <div className="mb-1.5 mt-2 grid gap-2 rounded-ed-lg border border-[var(--line)] bg-ed-surface p-2.5 md:grid-cols-3">
            <Field label="来源">
              <div className="relative">
                <select value={selectedSource} onChange={e => onSourceChange(e.target.value)} className={selectClassName}>
                  <option value="">全部来源</option>
                  {sources.map(source => {
                    const meta = getSourceMeta(source)
                    const count = sourceCounts?.[source]
                    return (
                      <option key={source} value={source}>
                        {meta.label}{typeof count === 'number' ? ` (${count})` : ''}
                      </option>
                    )
                  })}
                </select>
                <Chevron />
              </div>
            </Field>

            <Field label="日期">
              <div className="relative">
                <select value={selectedDate} onChange={e => onDateChange(e.target.value)} className={selectClassName}>
                  <option value="">全部日期</option>
                  {dates.map(date => <option key={date} value={date}>{date}</option>)}
                </select>
                <Chevron />
              </div>
            </Field>

            <Field label="排序">
              <div className="relative">
                <select value={sort} onChange={e => onSortChange(e.target.value)} className={selectClassName}>
                  <option value="newest">最新优先</option>
                  <option value="oldest">最早优先</option>
                </select>
                <Chevron />
              </div>
            </Field>
          </div>
        </div>
      </div>
    </div>
  )
}

export default memo(FilterBar)

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="micro-label mb-1.5">{label}</div>
      {children}
    </label>
  )
}

function Chevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ed-muted">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function ModeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={[
        // whitespace-nowrap keeps CJK labels on one line at phone widths;
        // min-h-10 keeps a ~40px touch target now that they cannot wrap.
        'inline-flex min-h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-ed-sm px-3 py-1.5 text-sm transition-all duration-[var(--dur-2)] [transition-timing-function:var(--ease-standard)]',
        active
          ? 'border border-[var(--line-strong)] bg-[image:var(--accent-gradient)] text-[var(--text)] shadow-[var(--shadow-sm)]'
          : 'border border-transparent text-[var(--muted)] hover:bg-ed-surface-hover hover:text-[var(--text)]',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

const selectClassName = 'w-full appearance-none cursor-pointer rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] py-1.5 pl-3 pr-8 text-sm text-[var(--text)] transition-colors duration-[var(--dur-2)] hover:border-[var(--line-strong)]'
