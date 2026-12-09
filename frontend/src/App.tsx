import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react'
import { flushSync } from 'react-dom'
import Header from './components/Header'
import FilterBar from './components/FilterBar'
import ImageGrid from './components/ImageGrid'
import Lightbox from './components/Lightbox'
import Pagination from './components/Pagination'
import ScrollToTop from './components/ScrollToTop'
import EmptyState from './components/EmptyState'
import LoadMoreTrigger from './components/LoadMoreTrigger'
import KeyboardShortcuts from './components/KeyboardShortcuts'
import ComfyUIModal from './components/comfyui/ComfyUIModal'
import { ComfyUIProvider } from './hooks/useComfyUI'
import { useTheme } from './hooks/useTheme'
import { usePersistedState } from './hooks/usePersistedState'
import { useGalleryFilters } from './hooks/useGalleryFilters'
import { useNovelFilters } from './hooks/useNovelFilters'
import { useGallery } from './hooks/useGallery'
import type { ImageItem, NovelItem, View, GalleryMode, MediaFilter } from './types'

const StatsView = lazy(() => import('./components/StatsView'))
const NovelList = lazy(() => import('./components/NovelList'))
const NovelReader = lazy(() => import('./components/NovelReader'))
const Labeler = lazy(() => import('./components/Labeler'))
const DanbooruLabeler = lazy(() => import('./components/DanbooruLabeler'))
const ArtistPool = lazy(() => import('./components/ArtistPool'))
const MossInspector = lazy(() => import('./components/MossInspector'))

const HASH_VIEWS: View[] = ['gallery', 'novels', 'labeler', 'danbooru', 'artists', 'moss', 'stats']

function parseHashView(hash: string): View | null {
  const v = hash.replace(/^#/, '') as View
  return HASH_VIEWS.includes(v) ? v : null
}

const suspenseFallback = (
  <div className="flex h-64 items-center justify-center">
    <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--spinner-base)] border-t-[var(--spinner-accent)]" role="status" aria-label="加载中" />
  </div>
)

export default function App() {
  const { theme, setTheme } = useTheme()
  const { initial, scrollYRef, setTrackedView, persist, persistNow } = usePersistedState()
  const {
    selectedSource, selectedDate, selectedMedia, sort,
    galleryMode, pageByMode, setPageByMode,
    handleSourceChange, handleDateChange, handleMediaChange,
    handleSortChange, handleGalleryModeChange,
  } = useGalleryFilters(initial)
  const { novelState, handleNovelStateChange } = useNovelFilters(initial)

  const [view, setView] = useState<View>(() => {
    if (typeof window === 'undefined') return initial.view
    return parseHashView(window.location.hash) ?? initial.view
  })
  const [lightboxImage, setLightboxImage] = useState<ImageItem | null>(null)
  const [selectedNovel, setSelectedNovel] = useState<NovelItem | null>(null)
  // One-shot restore intent from persisted state; consumed on first novel open
  // so returning to the list doesn't instantly re-open the same novel.
  const pendingNovelIdRef = useRef(initial.selectedNovelId)
  const pendingNovelId = pendingNovelIdRef.current
  const [filterExpanded, setFilterExpanded] = useState(false)

  // One-shot target for the gallery scroll position. Armed when the user
  // leaves the gallery (and on load from the persisted position, even when the
  // session resumes in another view), consumed once the returned list is
  // actually on screen. Held here rather than read from `scrollYRef` at restore
  // time so the outgoing/skeleton document clamping the scroll can't overwrite
  // the value we are about to restore.
  const pendingGalleryScrollRef = useRef<number | null>(scrollYRef.current)

  // Tell the scroll tracker which view owns `window.scrollY`.
  useEffect(() => { setTrackedView(view) }, [view, setTrackedView])

  // Hooks must run unconditionally; useGallery's data-fetch effect is gated on view==='gallery'.
  const gallery = useGallery(
    { selectedSource, selectedDate, selectedMedia, sort, galleryMode, pageByMode, setPageByMode },
    { view, initialSearchQuery: initial.searchQuery },
  )
  const {
    images, displayImages, sources, sourceCounts, dates, total, pages,
    loading, loadingMore, error, errorKind, loadMoreError, currentPage, hasMore,
    loadImages, loadMore, resetAndReload, clearListForModeSwitch,
    searchQuery, setSearchQuery,
  } = gallery

  const handleSearchChange = useCallback((q: string) => {
    setSearchQuery(q)
  }, [setSearchQuery])

  // Persist state to localStorage on changes
  useEffect(() => {
    persist(view, selectedSource, selectedDate, selectedMedia, sort, galleryMode, pageByMode, selectedNovel, pendingNovelId, novelState, searchQuery)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selectedSource, selectedDate, selectedMedia, sort, galleryMode, pageByMode, selectedNovel, pendingNovelId, novelState, searchQuery, persist])

  // Persist on unload
  useEffect(() => {
    const onBeforeUnload = () => {
      persistNow(view, selectedSource, selectedDate, selectedMedia, sort, galleryMode, pageByMode, selectedNovel, pendingNovelId, novelState, searchQuery)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selectedSource, selectedDate, selectedMedia, sort, galleryMode, pageByMode, selectedNovel, pendingNovelId, novelState, searchQuery, persistNow])

  // Restore the gallery position once the returned list is actually rendered.
  // A fixed delay races the refetch that runs when the gallery view comes back,
  // so the old 50ms timer scrolled against the skeleton grid. The pending target
  // is consumed exactly once per return, so pagination appends, filter changes
  // and mode switches never re-scroll.
  useEffect(() => {
    if (view !== 'gallery') return
    const target = pendingGalleryScrollRef.current
    if (target === null || loading || errorKind !== null || displayImages.length === 0) return
    pendingGalleryScrollRef.current = null
    scrollYRef.current = target
    window.scrollTo({ top: target, behavior: 'auto' })
  }, [view, loading, errorKind, displayImages, scrollYRef])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      const typing = tag === 'input' || tag === 'textarea' || target?.isContentEditable
      if (typing || lightboxImage) return
      // A modal dialog owns the keyboard while it is open (labeler / danbooru
      // detail views, the shortcuts help, the lightbox). Those views handle
      // Escape themselves; without this guard `g`/`n`/`d`/… would navigate away
      // and destroy the modal's state.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      // Never hijack browser/OS shortcuts (Ctrl/Cmd+S, Cmd+D, Alt+…)
      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === 'g' || e.key === 'G') { e.preventDefault(); handleViewChange('gallery') }
      else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); handleViewChange('novels') }
      else if (e.key === 'd' || e.key === 'D') { e.preventDefault(); handleViewChange('labeler') }
      else if (e.key === 'b' || e.key === 'B') { e.preventDefault(); handleViewChange('danbooru') }
      else if (e.key === 'a' || e.key === 'A') { e.preventDefault(); handleViewChange('artists') }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); handleViewChange('moss') }
      else if (e.key === 's' || e.key === 'S') { e.preventDefault(); handleViewChange('stats') }
      else if (e.key === 'f' || e.key === 'F') {
        if (view === 'gallery') setFilterExpanded(v => !v)
        else if (view === 'labeler' || view === 'danbooru' || view === 'artists') {
          window.dispatchEvent(new CustomEvent('booru-focus-toggle'))
        }
      } else if (e.key === 'j' || e.key === 'J') {
        if (view === 'gallery' && galleryMode === 'paged' && currentPage < pages) {
          loadImages(currentPage + 1)
          window.scrollTo({ top: 0, behavior: 'auto' })
        }
      } else if (e.key === 'k' || e.key === 'K') {
        if (view === 'gallery' && galleryMode === 'paged' && currentPage > 1) {
          loadImages(currentPage - 1)
          window.scrollTo({ top: 0, behavior: 'auto' })
        }
      } else if (e.key === 'Escape' && view === 'novels' && selectedNovel) {
        setSelectedNovel(null)
      } else if (e.key === '?') {
        window.dispatchEvent(new CustomEvent('booru-shortcuts-open'))
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [currentPage, galleryMode, lightboxImage, loadImages, pages, selectedNovel, view])


  const applyView = useCallback((v: View) => {
    if (view === 'gallery') {
      // Read the live position rather than the tracked ref: a filter change has
      // already scrolled to the top by now, and restoring the pre-reset position
      // on the way back would be wrong.
      const y = window.scrollY
      scrollYRef.current = y
      // Arm unconditionally: leaving the gallery while it sits at the top (y === 0)
      // must still restore to the top on return, otherwise the browser keeps the
      // other view's offset and the gallery comes back scrolled to its end.
      if (v !== 'gallery') pendingGalleryScrollRef.current = y
    }
    // Sync the tracker in this same tick — the outgoing document can clamp
    // window.scrollY before the effect that follows `view` runs.
    setTrackedView(v)
    if ('startViewTransition' in document) {
      document.startViewTransition(() => {
        flushSync(() => {
          setView(v)
          if (v !== 'novels') setSelectedNovel(null)
          if (v !== 'gallery') setLightboxImage(null)
        })
      })
    } else {
      setView(v)
      if (v !== 'novels') setSelectedNovel(null)
      if (v !== 'gallery') setLightboxImage(null)
    }
  }, [view, scrollYRef, setTrackedView])

  const handleViewChange = useCallback((v: View) => {
    if (v === view) return
    applyView(v)
    try { window.history.pushState({ view: v }, '', '#' + v) } catch { /* ignore */ }
  }, [applyView, view])

  useEffect(() => {
    try {
      const hashView = parseHashView(window.location.hash)
      if (hashView) {
        window.history.replaceState({ view: hashView }, '', '#' + hashView)
      } else {
        window.history.replaceState({ view }, '', '#' + view)
      }
    } catch { /* ignore */ }
  // Run once on mount — we want a one-time URL/state sync.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const stateView = (e.state && typeof e.state === 'object' && 'view' in e.state)
        ? (e.state as { view?: unknown }).view
        : undefined
      const next = (typeof stateView === 'string' && HASH_VIEWS.includes(stateView as View))
        ? (stateView as View)
        : parseHashView(window.location.hash)
      if (next && next !== view) applyView(next)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [applyView, view])

  // Filter change handlers — wrap each to also clear the gallery list and bounce to page 1.
  const handleSourceChangeWrapped = useCallback((s: string) => { handleSourceChange(s); resetAndReload() }, [handleSourceChange, resetAndReload])
  const handleDateChangeWrapped = useCallback((d: string) => { handleDateChange(d); resetAndReload() }, [handleDateChange, resetAndReload])
  const handleMediaChangeWrapped = useCallback((m: MediaFilter) => { handleMediaChange(m); resetAndReload() }, [handleMediaChange, resetAndReload])
  const handleSortChangeWrapped = useCallback((s: string) => { handleSortChange(s); resetAndReload() }, [handleSortChange, resetAndReload])

  const handleGalleryModeChangeWrapped = useCallback((mode: GalleryMode) => {
    handleGalleryModeChange(mode)
    clearListForModeSwitch()
  }, [handleGalleryModeChange, clearListForModeSwitch])

  const clearAllFilters = useCallback(() => {
    handleSourceChange('')
    handleDateChange('')
    handleMediaChange('' as MediaFilter)
    handleSortChange('newest')
    setSearchQuery('')
    resetAndReload()
  }, [handleSourceChange, handleDateChange, handleMediaChange, handleSortChange, setSearchQuery, resetAndReload])

  const closeLightbox = useCallback(() => setLightboxImage(null), [])
  // Paged navigation starts each page at the top — otherwise clicking "next
  // page" from the bottom of the viewport leaves the reader at the bottom of
  // the new page.
  const handlePageChange = useCallback((p: number) => {
    loadImages(p)
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [loadImages])
  const handleNovelBack = useCallback(() => {
    setSelectedNovel(null)
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [])
  const handleNovelSelect = useCallback((n: NovelItem) => {
    pendingNovelIdRef.current = null
    setSelectedNovel(n)
    // No scroll reset here: NovelReader owns the reading position (saved-position
    // restore, or top when none). Scrolling here would fire a scroll event that
    // its save-listener writes over the saved position before restore reads it.
  }, [])

  return (
    <ComfyUIProvider>
    <div className="archive-shell min-h-screen text-[var(--text)]">

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:rounded-2xl focus:border focus:border-[var(--line-strong)] focus:bg-[var(--panel)] focus:px-4 focus:py-2 focus:text-sm focus:text-[var(--text)]"
      >
        跳到内容
      </a>
      <Header view={view} onViewChange={handleViewChange} theme={theme} onThemeChange={setTheme} />

      {view === 'gallery' ? (
        <>
          <FilterBar
            sources={sources}
            sourceCounts={sourceCounts}
            dates={dates}
            selectedSource={selectedSource}
            selectedDate={selectedDate}
            selectedMedia={selectedMedia}
            sort={sort}
            onSourceChange={handleSourceChangeWrapped}
            onDateChange={handleDateChangeWrapped}
            onMediaChange={handleMediaChangeWrapped}
            onSortChange={handleSortChangeWrapped}
            total={total}
            mode={galleryMode}
            onModeChange={handleGalleryModeChangeWrapped}
            expanded={filterExpanded}
            onExpandedChange={setFilterExpanded}
            searchQuery={searchQuery}
            onSearchChange={handleSearchChange}
            onClearAll={clearAllFilters}
          />
          <main id="main-content" className="mx-auto max-w-[1920px] px-3 py-4 pb-20 md:px-6 md:py-6 md:pb-6">
            {errorKind === 'network' ? (
              <div className="px-4">
                <EmptyState
                  title="出错了，请重试"
                  description={error ?? undefined}
                  action={(
                    <button
                      onClick={() => loadImages(currentPage || 1)}
                      className="btn btn-primary px-4 py-2 text-sm"
                    >
                      重新加载
                    </button>
                  )}
                />
              </div>
            ) : errorKind === 'empty' ? (
              <div className="px-4">
                <EmptyState
                  title="没找到符合条件的图片"
                  description="试着换一个来源、日期或清空当前筛选条件。"
                  action={(
                    <button
                      onClick={clearAllFilters}
                      className="btn btn-primary px-4 py-2 text-sm"
                    >
                      清空筛选
                    </button>
                  )}
                />
              </div>
            ) : (
              <>
                <ImageGrid images={displayImages} onImageClick={setLightboxImage} loading={loading} onClearFilters={clearAllFilters} />
                {galleryMode === 'infinite' ? (
                  <LoadMoreTrigger
                    hasMore={hasMore}
                    loading={loadingMore}
                    error={loadMoreError}
                    onLoadMore={loadMore}
                    summary={`已加载 ${images.length} / ${total} 张${searchQuery ? ` · 匹配 ${displayImages.length} 项` : ''}`}
                    endText="全部加载完了"
                  />
                ) : (
                  <Pagination page={currentPage} pages={pages} onPageChange={handlePageChange} loading={loading} />
                )}
              </>
            )}
          </main>
          <Lightbox
            image={lightboxImage}
            images={displayImages}
            onClose={closeLightbox}
            onNavigate={setLightboxImage}
          />
        </>
      ) : (
        <>
          {view === 'novels' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                {selectedNovel ? (
                  <NovelReader novel={selectedNovel} onBack={handleNovelBack} />
                ) : (
                  <NovelList
                    onNovelSelect={handleNovelSelect}
                    initialNovelId={pendingNovelId}
                    initialSearch={novelState.search}
                    initialDate={novelState.date}
                    initialSort={novelState.sort}
                    initialPage={novelState.page}
                    onStateChange={handleNovelStateChange}
                  />
                )}
              </Suspense>
            </main>
          )}
          {view === 'labeler' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                <Labeler />
              </Suspense>
            </main>
          )}
          {view === 'danbooru' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                <DanbooruLabeler />
              </Suspense>
            </main>
          )}
          {view === 'artists' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                <ArtistPool />
              </Suspense>
            </main>
          )}
          {view === 'moss' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                <MossInspector />
              </Suspense>
            </main>
          )}
          {view === 'stats' && (
            <main id="main-content">
              <Suspense fallback={suspenseFallback}>
                <StatsView />
              </Suspense>
            </main>
          )}
        </>
      )}

      <ScrollToTop />
      <KeyboardShortcuts />
      <ComfyUIModal />

      <nav aria-label="移动端导航" className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--line)] bg-[var(--panel-strong)] backdrop-blur-lg md:hidden safe-bottom">
        <div className="flex items-stretch">
          <MobileNavButton active={view === 'gallery'} label="图库" onClick={() => handleViewChange('gallery')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'novels'} label="小说" onClick={() => handleViewChange('novels')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /><path d="M8 7h8M8 11h6" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'labeler'} label="标注" onClick={() => handleViewChange('labeler')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'danbooru'} label="Danbooru" onClick={() => handleViewChange('danbooru')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'artists'} label="画师" onClick={() => handleViewChange('artists')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" /><path d="M4 22c0-4 3.6-7 8-7s8 3 8 7" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'moss'} label="MOSS" onClick={() => handleViewChange('moss')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M10 4v16M14 9h4M14 13h4" /></svg>
          </MobileNavButton>
          <MobileNavButton active={view === 'stats'} label="统计" onClick={() => handleViewChange('stats')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 20V10M12 20V4M6 20v-6" /></svg>
          </MobileNavButton>
        </div>
      </nav>
    </div>
    </ComfyUIProvider>
  )
}

const MobileNavButton = React.memo(function MobileNavBtn({ active, label, children, onClick }: {
  active: boolean; label: string; children: React.ReactNode; onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={[
        'relative flex flex-1 flex-col items-center gap-0.5 py-2.5 text-xs transition-colors duration-200 active:scale-95',
        active ? 'text-[var(--text)]' : 'text-[var(--muted)]',
      ].join(' ')}
    >
      {active && (
        <span className="absolute inset-x-7 top-0 h-[2px] rounded-full bg-[var(--accent)]" aria-hidden="true" />
      )}
      <span className="text-lg relative" aria-hidden="true">
        {children}
      </span>
      <span className={active ? 'font-medium' : undefined}>{label}</span>
    </button>
  )
})
