import { useCallback, useEffect, useRef, useMemo } from 'react'
import type { View, GalleryMode, MediaFilter, NovelItem } from '../types'

export type { GalleryMode, MediaFilter } from '../types'
export type { NovelItem } from '../types'

export interface PersistedState {
  view: View
  selectedSource: string
  selectedDate: string
  selectedMedia: MediaFilter
  sort: string
  galleryMode: GalleryMode
  pageByMode: Record<GalleryMode, number>
  galleryScrollY: number
  selectedNovelId: number | null
  novelSearch: string
  novelDate: string
  novelSort: string
  novelPage: number
  searchQuery: string
  version?: number
}

export interface NovelFilterState {
  search: string
  date: string
  sort: string
  page: number
}

const STORAGE_KEY = 'sieve-ui-state'

// Must stay in sync with App.tsx's HASH_VIEWS: a view missing here is silently
// rewritten to 'gallery' on the next load.
const VALID_VIEWS: View[] = ['gallery', 'novels', 'labeler', 'danbooru', 'artists', 'moss', 'stats']

const defaultState: PersistedState = {
  view: 'gallery',
  selectedSource: '',
  selectedDate: '',
  selectedMedia: '',
  sort: 'newest',
  galleryMode: 'infinite',
  pageByMode: { infinite: 1, paged: 1 },
  galleryScrollY: 0,
  selectedNovelId: null,
  novelSearch: '',
  novelDate: '',
  novelSort: 'newest',
  novelPage: 1,
  searchQuery: '',
}

function loadPersistedState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultState
    const parsed = JSON.parse(raw)
    // Legacy data without a version field is still valid; only reject on explicit version mismatch.
    if (parsed.version !== undefined && parsed.version !== 1) return { ...defaultState }
    if (parsed.view && !VALID_VIEWS.includes(parsed.view)) parsed.view = defaultState.view
    return { ...defaultState, ...parsed }
  } catch {
    return defaultState
  }
}

function persistState(state: PersistedState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, ...state }))
  } catch { /* ignore */ }
}

function buildPersistedState(
  view: View,
  selectedSource: string,
  selectedDate: string,
  selectedMedia: MediaFilter,
  sort: string,
  galleryMode: GalleryMode,
  pageByMode: Record<GalleryMode, number>,
  scrollY: number,
  selectedNovel: NovelItem | null,
  pendingNovelId: number | null,
  novelState: NovelFilterState,
  searchQuery: string,
): PersistedState {
  return {
    view,
    selectedSource,
    selectedDate,
    selectedMedia,
    sort,
    galleryMode,
    pageByMode,
    // Always the last known gallery position: the ref is only written while the
    // gallery is the tracked view, so a persist triggered from another view
    // (e.g. a novel filter change) must not zero the remembered position.
    galleryScrollY: scrollY,
    selectedNovelId: selectedNovel?.id ?? pendingNovelId ?? null,
    novelSearch: novelState.search,
    novelDate: novelState.date,
    novelSort: novelState.sort,
    novelPage: novelState.page,
    searchQuery,
  }
}

export function usePersistedState() {
  const initial = useMemo(loadPersistedState, [])

  const scrollYRef = useRef(initial.galleryScrollY)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Which view currently owns the window scroll position. Kept in a ref so the
  // scroll listener below can stay a single, dependency-free subscription.
  const trackedViewRef = useRef<View>(initial.view)

  const setTrackedView = useCallback((next: View) => { trackedViewRef.current = next }, [])

  // Both persist fns only close over refs + module-level helpers, so an empty
  // dep list is exact: stable identity keeps App.tsx effects from restarting
  // the 500ms debounce timer on every render.
  const persist = useCallback((
    view: View,
    selectedSource: string,
    selectedDate: string,
    selectedMedia: MediaFilter,
    sort: string,
    galleryMode: GalleryMode,
    pageByMode: Record<GalleryMode, number>,
    selectedNovel: NovelItem | null,
    pendingNovelId: number | null,
    novelState: NovelFilterState,
    searchQuery: string,
  ) => {
    clearTimeout(persistTimerRef.current ?? undefined)
    persistTimerRef.current = setTimeout(() => {
      persistState(buildPersistedState(
        view, selectedSource, selectedDate, selectedMedia, sort,
        galleryMode, pageByMode, scrollYRef.current,
        selectedNovel, pendingNovelId, novelState, searchQuery,
      ))
    }, 500)
  }, [])

  const persistNow = useCallback((
    view: View,
    selectedSource: string,
    selectedDate: string,
    selectedMedia: MediaFilter,
    sort: string,
    galleryMode: GalleryMode,
    pageByMode: Record<GalleryMode, number>,
    selectedNovel: NovelItem | null,
    pendingNovelId: number | null,
    novelState: NovelFilterState,
    searchQuery: string,
  ) => {
    persistState(buildPersistedState(
      view, selectedSource, selectedDate, selectedMedia, sort,
      galleryMode, pageByMode, scrollYRef.current,
      selectedNovel, pendingNovelId, novelState, searchQuery,
    ))
  }, [])

  // Track the scroll position of the gallery only. Every other view (novels,
  // labeler, stats, artists…) scrolls the same `window`, and recording those
  // positions would clobber the gallery position the user expects back.
  useEffect(() => {
    const onScroll = () => {
      if (trackedViewRef.current !== 'gallery') return
      scrollYRef.current = window.scrollY
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return { initial, scrollYRef, setTrackedView, persist, persistNow }
}
