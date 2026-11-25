import React, { useState, useEffect, useRef, useCallback, memo } from 'react'
import type { ImageItem } from '../types'
import EmptyState from './EmptyState'
import { getSourceMeta } from '../sourceMeta'
import { fetchAutoTagsBatch } from '../api'

interface ImageGridProps {
  images: ImageItem[]
  onImageClick: (img: ImageItem) => void
  loading?: boolean
  onClearFilters?: () => void
}

const LazyImage = memo(function LazyImage({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false)
  const [errored, setErrored] = useState(false)
  return (
    <div className="zoom relative overflow-hidden bg-ed-surface">
      {!loaded && !errored && <div className="absolute inset-0 animate-pulse bg-ed-surface" />}
      {errored ? (
        <div className="flex h-32 flex-col items-center justify-center gap-1.5 text-xs text-ed-muted">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><path d="M12 8v5" /><path d="M12 16h.01" />
          </svg>
          <span>加载失败</span>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          className={[
            'block w-full',
            loaded ? 'opacity-100' : 'opacity-0',
          ].join(' ')}
          style={{ transition: 'opacity 0.7s ease, transform var(--dur-3) var(--ease-emph)' }}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setErrored(true)}
        />
      )}
    </div>
  )
})

function SkeletonGrid() {
  // Weighted toward common art aspect ratios
  const ratios = [
    { w: 3, h: 4, weight: 3 },  // portrait
    { w: 2, h: 3, weight: 3 },  // portrait
    { w: 9, h: 16, weight: 2 }, // tall portrait
    { w: 1, h: 1, weight: 2 },  // square
    { w: 4, h: 3, weight: 2 },  // landscape
    { w: 16, h: 9, weight: 2 }, // wide landscape
    { w: 3, h: 2, weight: 1 },  // wide
  ]
  const totalWeight = ratios.reduce((s, r) => s + r.weight, 0)
  const width = 260
  function pickHeight(_: unknown, index: number): number {
    const seed = (index * 7 + 13) % totalWeight
    let r = seed
    for (const ratio of ratios) {
      r -= ratio.weight
      if (r <= 0) return Math.round((width * ratio.h) / ratio.w)
    }
    return 320
  }
  const heights = Array.from({ length: 12 }, pickHeight)
  return (
    <div className="masonry px-3 md:px-0">
      {heights.map((h, i) => (
        <div key={i} className="masonry-item">
          <div
            className="skeleton animate-pulse overflow-hidden rounded-ed-md bg-ed-surface"
            style={{ height: `${h}px` }}
          />
        </div>
      ))}
    </div>
  )
}

const isTouchDevice = 'ontouchstart' in window

const ImageCard = memo(function ImageCard({ img, batchTag, onImageClick, onKeyDown }: {
  img: ImageItem;
  batchTag: string | undefined;
  onImageClick: (img: ImageItem) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  const meta = getSourceMeta(img.source)
  const topTags = batchTag?.split(',').slice(0, 5).map(tag => tag.trim()).filter(Boolean) ?? []

  return (
    <div
      className="masonry-item group cursor-pointer rounded-ed-md hover:ring-1 hover:ring-[var(--line-strong)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--line-strong)]"
      role="listitem"
      tabIndex={0}
      onClick={() => onImageClick(img)}
      onKeyDown={onKeyDown}
    >
      <article className="editorial-panel lift overflow-hidden rounded-ed-md active:scale-[0.98]">
        <div className="relative">
          {img.is_video ? isTouchDevice ? (
            <div className="zoom overflow-hidden bg-ed-surface" onClick={e => e.stopPropagation()}>
              <video
                src={img.thumb_url}
                className="block w-full"
                controls
                playsInline
                preload="metadata"
              />
            </div>
          ) : (
            <div className="zoom overflow-hidden bg-ed-surface">
              <video
                src={img.thumb_url}
                className="block w-full"
                muted
                loop
                preload="metadata"
                onMouseEnter={e => (e.target as HTMLVideoElement).play()}
                onMouseLeave={e => {
                  const v = e.target as HTMLVideoElement
                  v.pause()
                  v.currentTime = 0
                }}
              />
            </div>
          ) : (
            <LazyImage src={img.thumb_url} alt={`${img.source} ${img.source_id}`} />
          )}

          {/* Always-on badges: source / score / video */}
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-1 p-2.5">
            <span className="badge-overlay inline-flex items-center gap-1.5 rounded-ed-sm px-1.5 py-0.5 text-[10px] leading-none">
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
              <span>{meta.label}</span>
            </span>
            <span className="flex items-center gap-1">
              {img.vision_score != null && (
                <span className={[
                  'badge-overlay numeric rounded-ed-sm px-1.5 py-0.5 text-[10px] leading-none',
                  img.vision_score >= 0.7 ? 'text-[var(--success)]'
                    : img.vision_score >= 0.4 ? 'text-[var(--warning)]'
                    : 'text-[var(--danger)]',
                ].join(' ')}>
                  {(img.vision_score * 100).toFixed(0)}%
                </span>
              )}
              {img.is_video && (
                <span className="badge-overlay rounded-ed-sm px-1.5 py-0.5 text-[10px] leading-none tracking-[0.14em]" aria-label="视频">
                  VIDEO
                </span>
              )}
            </span>
          </div>

          {/* Hover-revealed info overlay */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent px-3 pb-3 pt-12 opacity-0 transition-opacity duration-[var(--dur-2)] group-hover:opacity-100">
            <div className="truncate text-[10px] uppercase tracking-[0.18em] text-white/60">Source ID</div>
            <div className="mt-1 truncate text-sm text-white">{img.source_id}</div>

            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-white/70">
              {img.date && <span className="numeric">{img.date}</span>}
              {img.subfolder && <span className="truncate">{img.subfolder}</span>}
            </div>

            {/* Reserve min-height for tags to prevent layout shift when they load async */}
            <div className="mt-2 flex min-h-[24px] flex-wrap gap-1">
              {topTags.length > 0 ? topTags.map(tag => (
                <span
                  key={tag}
                  className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-white/85"
                >
                  {tag}
                </span>
              )) : (
                /* Invisible placeholder to hold height */
                <span className="invisible rounded-full px-2 py-0.5 text-[10px]" aria-hidden="true">placeholder</span>
              )}
            </div>
          </div>
        </div>
      </article>
    </div>
  )
})

const MAX_BATCH_TAGS = 300

const ImageGrid = React.memo(function ImageGrid({ images, onImageClick, loading, onClearFilters }: ImageGridProps) {
  const [batchTags, setBatchTags] = useState<Record<string, { top_tags: string; rating: string }>>({})
  const fetchedIdsRef = useRef<Set<number>>(new Set())
  const batchControllersRef = useRef<Set<AbortController>>(new Set())
  const gridRef = useRef<HTMLDivElement>(null)
  // Mirror images into a ref so keyboard handlers stay referentially stable —
  // otherwise every fetch/search would recreate the callback and defeat
  // React.memo on every ImageCard, re-rendering the whole grid.
  const imagesRef = useRef(images)
  imagesRef.current = images

  const handleCardKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const el = e.currentTarget as HTMLElement
      const idx = Array.from(gridRef.current?.querySelectorAll('[role="listitem"]') ?? []).indexOf(el)
      if (idx >= 0) onImageClick(imagesRef.current[idx])
      return
    }
    // Arrow key navigation between cards. The grid is a CSS multi-column flow
    // (columns fill top-to-bottom), so an index offset never maps to the
    // visually adjacent card. Every keypress re-measures the real geometry, so
    // window resizes and column-count reflows are honoured with no cached layout.
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const container = gridRef.current
    const current = e.currentTarget as HTMLElement
    if (!container) return
    const cards = Array.from(container.querySelectorAll<HTMLElement>('[role="listitem"]'))
    if (!cards.includes(current)) return

    const currentRect = current.getBoundingClientRect()
    const curCx = currentRect.left + currentRect.width / 2
    const curCy = currentRect.top + currentRect.height / 2
    // Half a card width absorbs sub-pixel jitter yet stays narrower than the
    // column pitch, so it marks "same visual column" without merging two.
    const columnTolerance = Math.max(1, currentRect.width / 2)
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
    const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight'

    let next: HTMLElement | null = null
    // Vertical moves rank by gap then by centre match; horizontal moves rank by
    // column distance then by centre match.
    let bestPrimary = Infinity
    let bestSecondary = Infinity
    const closer = (primary: number, secondary: number): boolean => {
      if (vertical) return primary < bestPrimary || (primary === bestPrimary && secondary < bestSecondary)
      if (primary < bestPrimary - columnTolerance) return true
      if (primary <= bestPrimary + columnTolerance) return secondary < bestSecondary
      return false
    }

    for (const card of cards) {
      if (card === current) continue
      const rect = card.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      let primary: number
      let secondary: number
      if (vertical) {
        const dx = Math.abs(cx - curCx)
        if (dx > columnTolerance) continue
        primary = forward ? rect.top - currentRect.bottom : currentRect.top - rect.bottom
        if (primary <= 0) continue
        secondary = dx
      } else {
        const side = forward ? cx - curCx : curCx - cx
        if (side <= 0) continue
        primary = side
        secondary = Math.abs(cy - curCy)
      }
      if (closer(primary, secondary)) {
        next = card
        bestPrimary = primary
        bestSecondary = secondary
      }
    }

    if (next) {
      next.focus()
      next.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [onImageClick])

  useEffect(() => {
    if (!images.length) {
      batchControllersRef.current.forEach(c => c.abort())
      setBatchTags({})
      fetchedIdsRef.current.clear()
      return
    }
    const newIds = images.filter(i => !fetchedIdsRef.current.has(i.id)).map(i => i.id)
    if (newIds.length === 0) return
    newIds.forEach(id => fetchedIdsRef.current.add(id))
    const controller = new AbortController()
    batchControllersRef.current.add(controller)
    fetchAutoTagsBatch(newIds, controller.signal)
      .then(res => {
        if (res.tags) {
          setBatchTags(prev => {
            const next = { ...prev, ...res.tags }
            const keys = Object.keys(next)
            if (keys.length > MAX_BATCH_TAGS) {
              const toRemove = keys.slice(0, keys.length - MAX_BATCH_TAGS)
              for (const k of toRemove) delete next[k]
            }
            return next
          })
        }
      })
      .catch((e) => {
        if (e.name === 'AbortError') {
          // Return aborted ids to the pool so a later effect run retries them.
          newIds.forEach(id => fetchedIdsRef.current.delete(id))
          return
        }
        console.error('fetchAutoTagsBatch failed:', e)
      })
      .finally(() => { batchControllersRef.current.delete(controller) })
    // Deliberately no cleanup-abort here: `images` changes identity on every
    // search keystroke and pagination append, and aborting mid-flight would
    // drop tags for ids already marked fetched. In-flight batches are aborted
    // only when the list clears or the grid unmounts.
  }, [images])

  useEffect(() => {
    const controllers = batchControllersRef.current
    return () => { controllers.forEach(c => c.abort()) }
  }, [])

  if (loading) return <SkeletonGrid />

  if (images.length === 0) {
    return (
      <div className="px-3 md:px-0">
        <EmptyState
          title="这里暂时是空的"
          description="换个来源、日期或者排序试试，也可能只是这一天还没抓到图。"
          action={onClearFilters ? (
            <button
              onClick={onClearFilters}
              className="btn btn-primary px-4 py-2 text-sm"
            >
              重置筛选
            </button>
          ) : undefined}
        />
      </div>
    )
  }

  return (
    <div ref={gridRef} className="masonry px-3 md:px-0" role="list">
      {images.map(img => (
        <ImageCard
          key={img.id}
          img={img}
          batchTag={batchTags[String(img.id)]?.top_tags}
          onImageClick={onImageClick}
          onKeyDown={handleCardKeyDown}
        />
      ))}
    </div>
  )
})

export default ImageGrid
