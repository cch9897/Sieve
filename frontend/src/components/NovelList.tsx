import { useState, useEffect, useCallback, useRef } from 'react'
import { fetchNovels, fetchNovelDates } from '../api'
import Pagination from './Pagination'
import type { NovelItem } from '../types'
import EmptyState from './EmptyState'
import { formatNum } from '../utils'
import FilterChip from './FilterChip'
import { useToast } from '../hooks/useToast'
import { IconPencil, IconBook, IconCalendar } from './icons'

interface NovelListProps {
  onNovelSelect: (novel: NovelItem) => void
  initialNovelId?: number | null
  initialSearch?: string
  initialDate?: string
  initialSort?: string
  initialPage?: number
  onStateChange?: (state: { search?: string; date?: string; sort?: string; page?: number }) => void
}

export default function NovelList({
  onNovelSelect, initialNovelId,
  initialSearch = '', initialDate = '', initialSort = 'newest', initialPage = 1,
  onStateChange,
}: NovelListProps) {
  const [novels, setNovels] = useState<NovelItem[]>([])
  const [dates, setDates] = useState<string[]>([])
  const [selectedDate, setSelectedDate] = useState(initialDate)
  const [sort, setSort] = useState(initialSort)
  const [search, setSearch] = useState(initialSearch)
  const [searchInput, setSearchInput] = useState(initialSearch)
  const [page, setPage] = useState(initialPage)
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { toast } = useToast()

  useEffect(() => {
    fetchNovelDates().then(r => setDates(r.dates)).catch(() => toast('日期列表加载失败', 'warning'))
  }, [])

  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange

  useEffect(() => {
    onStateChangeRef.current?.({ search, date: selectedDate, sort, page })
  }, [search, selectedDate, sort, page])

  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const loadNovels = useCallback(async () => {
    // Abort the previous request: without this, a slow older response (e.g. a
    // superseded page or filter) can resolve last and overwrite the newer one.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    try {
      const data = await fetchNovels({
        date: selectedDate || undefined,
        sort,
        search: search || undefined,
        page,
        per_page: 30,
      }, controller.signal)
      if (controller.signal.aborted) return
      setNovels(data.novels)
      setTotal(data.total)
      setPages(data.pages)
      setError(null)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      setError((e as Error).message || '加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [selectedDate, sort, search, page])

  useEffect(() => {
    loadNovels()
  }, [loadNovels])

  const hasRestoredRef = useRef(false)
  useEffect(() => {
    if (hasRestoredRef.current || !initialNovelId || novels.length === 0) return
    const found = novels.find(n => n.id === initialNovelId)
    if (found) {
      hasRestoredRef.current = true
      onNovelSelect(found)
    }
  }, [initialNovelId, novels, onNovelSelect])

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setSearch(searchInput.trim())
    setPage(1)
  }

  const clearSearch = () => {
    setSearchInput('')
    setSearch('')
    setPage(1)
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 pb-24 md:pb-6">
      <div className="mb-6 editorial-panel rounded-ed-xl p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1">
            <div className="micro-label">Library</div>
            <h2 className="editorial-title text-xl text-[var(--text)]">小说库</h2>
            <p className="text-sm text-[var(--muted)]">支持按标题、作者、日期和热度快速挑文。</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
            <span className="rounded-full border border-[var(--line)] bg-[var(--panel-strong)] px-2.5 py-1">共 <span className="numeric">{total}</span> 篇</span>
            {search && <FilterChip label="搜索" value={search} onDismiss={clearSearch} />}
            {selectedDate && <FilterChip label="日期" value={selectedDate} onDismiss={() => { setSelectedDate(''); setPage(1) }} />}
          </div>
        </div>

        <div className="hairline mt-4" />

        <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_180px_180px]">
          <form onSubmit={handleSearch} className="flex gap-2">
            <input
              type="text"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder="搜标题、作者、系列……"
              aria-label="搜索小说"
              className="w-full rounded-ed-sm border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] outline-none transition-colors focus:border-[var(--input-focus)] placeholder:text-[rgb(var(--muted-rgb)/0.50)]"
            />
            <button
              type="submit"
              className="btn shrink-0 px-4 py-2 text-sm"
            >
              搜索
            </button>
          </form>

          <select
            value={selectedDate}
            onChange={e => { setSelectedDate(e.target.value); setPage(1) }}
            className="rounded-ed-sm border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] outline-none transition-colors focus:border-[var(--input-focus)]"
          >
            <option value="">全部日期</option>
            {dates.map(d => (<option key={d} value={d}>{d}</option>))}
          </select>

          <select
            value={sort}
            onChange={e => { setSort(e.target.value); setPage(1) }}
            className="rounded-ed-sm border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] outline-none transition-colors focus:border-[var(--input-focus)]"
          >
            <option value="newest">最新</option>
            <option value="oldest">最早</option>
            <option value="bookmarks">收藏数</option>
            <option value="views">阅读量</option>
            <option value="length">字数</option>
          </select>
        </div>
      </div>

      {error ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <h3 className="text-lg font-semibold text-[var(--text)]">加载失败</h3>
          <p className="mt-2 text-sm text-[var(--muted)]">{error}</p>
          <button
            onClick={() => loadNovels()}
            className="btn btn-primary mt-4 px-4 py-2 text-sm"
          >
            重新加载
          </button>
        </div>
      ) : loading ? (
        <div className="grid gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-ed-md border border-[var(--line)] bg-ed-surface" />
          ))}
        </div>
      ) : novels.length === 0 ? (
        <EmptyState
          title="没找到匹配的小说"
          description="可以换个关键词，或者去掉日期和排序限制再看看。"
        />
      ) : (
        <div className="grid gap-3">
          {novels.map(novel => (
            <article
              key={novel.id}
              onClick={() => onNovelSelect(novel)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onNovelSelect(novel) } }}
              tabIndex={0}
              role="button"
              aria-label={`打开小说：${novel.title}`}
              className="card lift group cursor-pointer p-4 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--line-strong)]"
            >
              <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {novel.r18 && <span className="rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] text-[var(--danger)]">R18</span>}
                    {novel.series_title && <span className="rounded-full bg-ed-surface px-2 py-0.5 text-[11px] text-[var(--muted)]">系列</span>}
                  </div>

                  <h3 className="editorial-title mt-2 text-lg leading-relaxed text-[var(--text)] line-clamp-2">
                    {novel.title}
                  </h3>

                  <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-[var(--muted)]">
                    <span className="inline-flex items-center gap-1"><IconPencil className="h-3.5 w-3.5 shrink-0" />{novel.author || '未知作者'}</span>
                    {novel.series_title && (
                      <span className="inline-flex min-w-0 items-center gap-1 text-[var(--muted)]"><IconBook className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{novel.series_title}</span></span>
                    )}
                    {novel.date && <span className="inline-flex items-center gap-1 text-[var(--muted)]"><IconCalendar className="h-3.5 w-3.5 shrink-0" />{novel.date}</span>}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {novel.tags.slice(0, 6).map((tag, i) => (
                      <span key={i} className="rounded-full border border-[var(--line)] bg-[var(--chip-bg)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                        {tag}
                      </span>
                    ))}
                    {novel.tags.length > 6 && (
                      <span className="numeric rounded-full border border-[var(--line)] bg-[var(--chip-bg)] px-2 py-0.5 text-[11px] text-[var(--muted)]">+{novel.tags.length - 6}</span>
                    )}
                  </div>
                </div>

                <div className="grid shrink-0 grid-cols-3 gap-2 md:min-w-56">
                  <MetricCard label="字数" value={formatNum(novel.text_length)} />
                  <MetricCard label="收藏" value={formatNum(novel.total_bookmarks)} />
                  <MetricCard label="阅读" value={formatNum(novel.total_view)} />
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      <Pagination
        page={page}
        pages={pages}
        loading={loading}
        onPageChange={p => { setPage(p); window.scrollTo({ top: 0, behavior: 'auto' }) }}
      />
    </div>
  )
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-ed-md border border-[var(--line)] bg-[var(--chip-bg)] px-3 py-2 text-center">
      <div className="numeric text-sm font-medium text-[var(--text)]">{value}</div>
      <div className="mt-1 text-[11px] text-[var(--muted)]">{label}</div>
    </div>
  )
}
