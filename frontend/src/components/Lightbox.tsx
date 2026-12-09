import { useEffect, useLayoutEffect, useCallback, useRef, useState, useMemo, type ReactNode } from 'react'
import type { ImageItem } from '../types'
import { getSourceMeta } from '../sourceMeta'
import { fetchAutoTags, fetchVisionScoreCompare } from '../api'
import type { AutoTagsDetail, VisionScoreCompare } from '../api'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { animationUrl, mediaUrl } from '../utils'
import CopySmallImageButton from './CopySmallImageButton'
import SendToComfyButton from './comfyui/SendToComfyButton'
import Spinner from './Spinner'

const RATING_COLORS: Record<string, string> = {
  general: 'border-ed-success bg-ed-success-soft text-ed-success',
  sensitive: 'border-ed-warning bg-ed-warning-soft text-ed-warning',
  questionable: 'border-ed-warning bg-ed-warning-soft text-ed-warning',
  explicit: 'border-ed-danger bg-ed-danger-soft text-ed-danger',
}

interface LightboxProps {
  image: ImageItem | null
  images: ImageItem[]
  onClose: () => void
  onNavigate: (img: ImageItem) => void
  /**
   * Set for non-main pools (e.g. artist pool): their image IDs live in a
   * different database, so the main-pool /api/autotags/{id} and
   * /api/vision-scores/compare lookups would return another image's data.
   * Skip both fetches (and the adjacent-image prefetch) entirely.
   */
  disableMainPoolMeta?: boolean
}

const SOURCE_LINKS: Record<string, (id: string) => string> = {
  danbooru: (id) => `https://danbooru.donmai.us/posts/${id}`,
  pixiv: (id) => `https://www.pixiv.net/artworks/${id}`,
  yandere: (id) => `https://yande.re/post/show/${id}`,
  gelbooru: (id) => `https://gelbooru.com/index.php?page=post&s=view&id=${id}`,
  konachan: (id) => `https://konachan.com/post/show/${id}`,
}

function renderScoreBar(score: number): ReactNode {
  return (
    <div className="mt-2 flex items-center gap-2">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-ed-surface">
        <div
          className={[
            'h-full rounded-full transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]',
            score >= 0.7 ? 'bg-ed-success' : score >= 0.4 ? 'bg-ed-warning' : 'bg-ed-danger',
          ].join(' ')}
          style={{ width: `${(score * 100).toFixed(1)}%` }}
        />
      </div>
      <span className="numeric w-12 text-right font-mono text-[11px] text-ed-muted">{(score * 100).toFixed(1)}%</span>
    </div>
  )
}

const MAX_CACHE = 50

/** Insert with FIFO eviction so the maps stay bounded. */
function cachePut<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.size >= MAX_CACHE) {
    const firstKey = map.keys().next().value
    if (firstKey !== undefined) map.delete(firstKey)
  }
  map.set(key, value)
}

export default function Lightbox({ image, images, onClose, onNavigate, disableMainPoolMeta = false }: LightboxProps) {
  const focusTrapRef = useFocusTrap(!!image)
  const currentIndex = useMemo(
    () => image ? images.findIndex(i => i.id === image.id) : -1,
    [images, image?.id]
  )

  const goNext = useCallback(() => {
    if (currentIndex >= 0 && currentIndex < images.length - 1) onNavigate(images[currentIndex + 1])
  }, [currentIndex, images, onNavigate])

  const goPrev = useCallback(() => {
    if (currentIndex > 0) onNavigate(images[currentIndex - 1])
  }, [currentIndex, images, onNavigate])

  const [zoomed, setZoomed] = useState(false)
  const zoomedRef = useRef(zoomed)
  zoomedRef.current = zoomed
  const copyBtnRef = useRef<HTMLButtonElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const lastTap = useRef(0)

  const handleImageClick = useCallback(() => {
    if (image?.is_video) return
    const now = Date.now()
    if (now - lastTap.current < 300) {
      // Double-tap/click: toggle zoom
      setZoomed(z => !z)
      lastTap.current = 0
    } else {
      // Single tap: toggle zoom (desktop behavior preserved)
      lastTap.current = now
      // Small delay to distinguish from double-tap on touch
      if (!('ontouchstart' in window)) {
        setZoomed(z => !z)
      }
    }
  }, [image?.is_video])
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName?.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return
    if (document.querySelector('[data-comfy-modal="true"]')) return
    const isZoomed = zoomedRef.current
    if (e.key === 'Escape') { if (isZoomed) { setZoomed(false); return } onClose() }
    else if (e.key === 'ArrowRight' && !isZoomed) goNext()
    else if (e.key === 'ArrowLeft' && !isZoomed) goPrev()
    else if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey && !e.altKey && !image?.is_video) { e.preventDefault(); setZoomed(z => !z) }
    else if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !e.altKey && !image?.is_video) {
      e.preventDefault()
      copyBtnRef.current?.click()
    }
  }, [onClose, goNext, goPrev, image?.is_video])

  useEffect(() => {
    if (image) {
      document.addEventListener('keydown', handleKeyDown)
      document.body.style.overflow = 'hidden'
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = ''
    }
  }, [image, handleKeyDown])

  useEffect(() => {
    if (currentIndex < 0) return
    const toPreload = [images[currentIndex - 1], images[currentIndex + 1]].filter(Boolean)
    toPreload.forEach(img => {
      if (img && !img.is_video && !img.is_animation) {
        const preload = new Image()
        preload.src = mediaUrl(img.file_path)
      }
    })
  }, [currentIndex, images])

  const [autoTags, setAutoTags] = useState<AutoTagsDetail | null>(null)
  const [tagsLoading, setTagsLoading] = useState(false)
  const [multiScores, setMultiScores] = useState<VisionScoreCompare | null>(null)
  const [imgLoading, setImgLoading] = useState(true)
  const [imgError, setImgError] = useState(false)
  const [tagsError, setTagsError] = useState(false)
  const autoTagsCache = useRef<Map<number, AutoTagsDetail>>(new Map())
  const visionScoreCache = useRef<Map<number, VisionScoreCompare>>(new Map())
  const prefetchingRef = useRef<Set<number>>(new Set())
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!image || disableMainPoolMeta) { setAutoTags(null); setMultiScores(null); setTagsError(false); return }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const cachedTags = autoTagsCache.current.get(image.id)
    const cachedScores = visionScoreCache.current.get(image.id)

    if (cachedTags && cachedScores) {
      setAutoTags(cachedTags)
      setMultiScores(cachedScores)
      setTagsLoading(false)
      setTagsError(false)
      return
    }

    setTagsLoading(true)
    setTagsError(false)
    if (!cachedTags) setAutoTags(null)
    else setAutoTags(cachedTags)
    if (!cachedScores) setMultiScores(null)
    else setMultiScores(cachedScores)

    if (!cachedTags) {
      fetchAutoTags(image.id, controller.signal)
        .then(t => {
          cachePut(autoTagsCache.current, image.id, t)
          setAutoTags(t)
          setTagsError(false)
        })
        .catch(e => { if (e.name !== 'AbortError') { setAutoTags(null); setTagsError(true) } })
        .finally(() => setTagsLoading(false))
    } else {
      setTagsLoading(false)
    }

    if (!cachedScores) {
      fetchVisionScoreCompare(image.id, controller.signal)
        .then(s => {
          cachePut(visionScoreCache.current, image.id, s)
          setMultiScores(s)
        })
        .catch(e => { if (e.name !== 'AbortError') setMultiScores(null) })
    }

    return () => { controller.abort() }
  }, [image?.id, disableMainPoolMeta])

  // Prefetch tags/scores for adjacent images so arrow-key navigation renders
  // stats from cache instead of waiting on two HTTP round trips per image.
  // Separate effect: must also run when the current image is fully cached
  // (the main effect early-returns in that case).
  useEffect(() => {
    if (!image || disableMainPoolMeta || currentIndex < 0) return
    for (const n of [images[currentIndex - 1], images[currentIndex + 1]]) {
      if (!n || n.id === image.id || prefetchingRef.current.has(n.id)) continue
      const needTags = !autoTagsCache.current.has(n.id)
      const needScores = !visionScoreCache.current.has(n.id)
      if (!needTags && !needScores) continue
      prefetchingRef.current.add(n.id)
      const jobs: Promise<unknown>[] = []
      if (needTags) {
        jobs.push(fetchAutoTags(n.id).then(t => cachePut(autoTagsCache.current, n.id, t)).catch(() => {}))
      }
      if (needScores) {
        jobs.push(fetchVisionScoreCompare(n.id).then(s => cachePut(visionScoreCache.current, n.id, s)).catch(() => {}))
      }
      const id = n.id
      Promise.allSettled(jobs).then(() => { prefetchingRef.current.delete(id) })
    }
  }, [image?.id, disableMainPoolMeta])

  // Reset image loading state when image changes. Must be a layout effect:
  // it runs synchronously after commit, before the browser can fire `load` for
  // a cached image — a passive effect can run *after* onLoad and re-set
  // imgLoading=true, leaving the image invisible behind a stuck spinner.
  useLayoutEffect(() => {
    // Zoom never carries over to the next image (e.g. clicking the next button
    // while zoomed).
    setZoomed(false)
    if (!image || image.is_video) return
    setImgLoading(true)
    setImgError(false)
    // If the new src is already decoded (preload cache hit), some browsers
    // won't fire `load` again — read the live element state instead.
    const el = imgRef.current
    if (el?.complete && el.naturalWidth > 0) setImgLoading(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image?.id, image?.is_animation ? animationUrl(image?.file_path ?? '') : mediaUrl(image?.file_path ?? '')])

  const isTouchDevice = useMemo(() => 'ontouchstart' in window, [])

  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }, [])
  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (!touchStart.current) return
    const dx = e.changedTouches[0].clientX - touchStart.current.x
    const dy = e.changedTouches[0].clientY - touchStart.current.y
    touchStart.current = null
    // Don't swipe-navigate while zoomed — allow native pan instead
    if (zoomedRef.current) return
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx > 0) goPrev()
      else goNext()
    }
  }, [goPrev, goNext])

  const comfyPrompt = useMemo(() => {
    if (!autoTags?.found) return ''
    const parts: string[] = []
    if (autoTags.characters) {
      parts.push(
        ...Object.entries(autoTags.characters)
          .sort(([, a], [, b]) => b - a)
          .map(([t]) => t.replace(/_/g, ' ')),
      )
    }
    if (autoTags.general) {
      parts.push(
        ...Object.entries(autoTags.general)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 30)
          .map(([t]) => t.replace(/_/g, ' ')),
      )
    }
    return parts.join(', ')
  }, [autoTags])
  const comfyImageSource = useMemo(() => {
    if (!image || image.is_video) return undefined
    if (image.file_path.startsWith('/api/artist/file/')) {
      return { kind: 'artist' as const, artist_image_id: image.id }
    }
    return { kind: 'crawler' as const, file_path: image.file_path }
  }, [image])

  if (!image) return null

  const meta = getSourceMeta(image.source)
  const sourceLink = SOURCE_LINKS[image.source]?.(image.source_id) || image.url
  const hasPrev = currentIndex > 0
  const hasNext = currentIndex >= 0 && currentIndex < images.length - 1
  const scoreEntries = multiScores?.scores
    ? Object.entries(multiScores.scores).map(([model, data]) => ({ model, ...data }))
    : []

  return (
    <div
      ref={focusTrapRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-md md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={onClose}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,var(--accent-glow-b),transparent_24%),radial-gradient(circle_at_80%_14%,var(--accent-glow-a),transparent_20%)]" />

      <button onClick={onClose} aria-label="关闭预览" className="press absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/40 text-xl leading-none text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white">&times;</button>

      {hasPrev && <button onClick={e => { e.stopPropagation(); goPrev() }} aria-label="上一张" className="press absolute left-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12 4l-6 6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg></button>}
      {hasNext && <button onClick={e => { e.stopPropagation(); goNext() }} aria-label="下一张" className="press absolute right-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 4l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg></button>}

      <div className="lightbox-in relative z-10 grid max-h-[calc(100vh-2rem)] w-full max-w-7xl gap-4 lg:grid-cols-[minmax(0,1.3fr)_380px] max-md:grid-rows-[1fr_auto]" onClick={e => e.stopPropagation()}>
        <section className="editorial-panel overflow-hidden rounded-ed-xl p-3 md:p-4">
          <div className={`relative flex min-h-[40vh] items-center justify-center rounded-ed-lg bg-ed-surface ${zoomed ? 'overflow-auto' : 'overflow-hidden'}`}
            onClick={e => {
              e.stopPropagation()
              handleImageClick()
            }}
          >
            {image.is_video ? (
              <video src={mediaUrl(image.file_path)} controls autoPlay muted playsInline className="max-h-[78vh] max-w-full rounded-ed-lg" aria-label={`${image.source_id} 视频预览`} />
            ) : imgError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-ed-lg p-8 text-center">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-[var(--muted)]">
                  <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" />
                </svg>
                <span className="text-sm text-[var(--muted)]">图片加载失败</span>
                <span className="text-xs text-[rgb(var(--muted-rgb)/0.60)]">{image.source_id}</span>
              </div>
            ) : (
              <>
                <img
                  ref={imgRef}
                  src={image.is_animation ? animationUrl(image.file_path) : mediaUrl(image.file_path)}
                  alt={image.source_id}
                  onLoad={() => { setImgLoading(false); setImgError(false) }}
                  onError={() => { setImgLoading(false); setImgError(true) }}
                  className={`rounded-ed-lg cursor-zoom-in transition-transform duration-200 ${zoomed ? 'max-h-none max-w-none object-none cursor-zoom-out' : 'max-h-[55vh] md:max-h-[78vh] max-w-full object-contain'} ${imgLoading ? 'invisible absolute' : ''}`}
                />
                {imgLoading && (
                  <div className="absolute inset-0 flex items-center justify-center rounded-ed-lg bg-[rgba(0,0,0,0.3)]">
                    <Spinner size="lg" />
                  </div>
                )}
              </>
            )}
            {!image.is_video && !zoomed && !imgError && (
              <div className="badge-overlay pointer-events-none absolute right-3 top-3 rounded-ed-sm px-1.5 py-0.5 text-[10px] leading-none">
                {isTouchDevice ? '双击放大' : '点击放大 · 按 Z 切换'}
              </div>
            )}
          </div>
        </section>

        {/* Mobile metadata: collapsible bottom panel on md- screens */}
        <aside className="editorial-panel flex flex-col overflow-hidden rounded-ed-xl max-md:max-h-[38vh] max-md:overflow-y-auto lg:max-h-[calc(100vh-2rem)]">

          <div className="border-b border-[var(--line)] px-5 py-4">
            <div className="micro-label">Archive Entry</div>
            <div className="mt-2 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="editorial-title truncate text-2xl text-[var(--text)]">{image.source_id}</h2>
                <p className="mt-2 text-sm leading-6 text-[var(--muted)]">来源 {meta.label} · {image.date || '未记录日期'}</p>
              </div>
              <span className="rounded-full border border-[var(--line)] bg-ed-surface px-3 py-1 text-[11px] uppercase tracking-[0.18em] text-[var(--muted)]">{image.is_video ? 'Video' : 'Image'}</span>
            </div>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <section>
              <div className="micro-label">文件</div>
              <div className="mt-2 break-all rounded-ed-lg border border-[var(--line)] bg-ed-surface px-4 py-3 text-sm text-[var(--text)] opacity-[0.88]">{image.file_path}</div>
            </section>

            {(image.vision_score != null || multiScores) && (
              <section>
                <div className="micro-label">Vision Score</div>
                <div className="mt-2 rounded-ed-lg border border-[var(--line)] bg-ed-surface px-4 py-3">
                  {scoreEntries.length ? (
                    <div className="space-y-3">
                      {scoreEntries.map((entry, idx) => (
                        <div key={entry.model || idx}>
                          <div className="flex items-center justify-between gap-3 text-xs text-ed-muted">
                            <span>{entry.model}</span>
                            <span className="numeric">{entry.score.toFixed(3)}</span>
                          </div>
                          {renderScoreBar(entry.score)}
                        </div>
                      ))}
                    </div>
                  ) : image.vision_score != null ? renderScoreBar(image.vision_score) : null}
                </div>
              </section>
            )}

            <section>
              <div className="micro-label">自动标签</div>
              <div className="mt-2 rounded-ed-lg border border-[var(--line)] bg-ed-surface px-4 py-3">
                {tagsLoading ? (
                  <div className="flex flex-wrap gap-1.5">
                    {[60, 48, 72, 40, 56].map((w, i) => (
                      <div key={i} className="h-5 animate-pulse rounded-full bg-ed-surface" style={{ width: `${w}px` }} />
                    ))}
                  </div>
                ) : tagsError ? <div className="text-xs text-[var(--muted)]">标签加载失败</div> : autoTags && autoTags.found ? <div className="space-y-3">{autoTags.rating && <div className="flex flex-wrap gap-1.5">{Object.entries(autoTags.rating).sort(([, a], [, b]) => b - a).slice(0, 1).map(([rating]) => <span key={rating} className={`rounded-full border px-2 py-0.5 text-xs font-medium ${RATING_COLORS[rating] || 'border-ed-line bg-ed-surface text-ed-muted'}`}>{rating}</span>)}</div>}{autoTags.characters && Object.keys(autoTags.characters).length > 0 && <div className="flex flex-wrap gap-1.5">{Object.entries(autoTags.characters).sort(([, a], [, b]) => b - a).map(([tag, score]) => <span key={tag} className="rounded-full bg-[var(--chip-bg)] px-2 py-0.5 text-xs text-[var(--text)]">{tag}<span className="numeric ml-1 text-[var(--muted)]">{(score * 100).toFixed(0)}%</span></span>)}</div>}{autoTags.general && Object.keys(autoTags.general).length > 0 && <div className="flex flex-wrap gap-1.5">{Object.entries(autoTags.general).sort(([, a], [, b]) => b - a).map(([tag, score]) => <span key={tag} className="rounded-full bg-[var(--chip-bg)] px-2 py-0.5 text-xs text-ed-muted">{tag}<span className="numeric ml-1">{(score * 100).toFixed(0)}%</span></span>)}</div>}</div> : <div className="text-xs text-[var(--muted)]">暂未打标</div>}
              </div>
            </section>
          </div>

          <div className="border-t border-[var(--line)] px-5 py-4">
            <div className="space-y-2">
              {!image.is_video && (
                <>
                  <SendToComfyButton
                    imageSource={comfyImageSource}
                    previewUrl={image.is_animation ? animationUrl(image.file_path) : mediaUrl(image.file_path)}
                    sourceLabel={`${meta.label} · ${image.source_id}`}
                    prompt={comfyPrompt}
                    disabled={imgError}
                  />
                  <CopySmallImageButton
                    buttonRef={copyBtnRef}
                    src={image.is_animation ? animationUrl(image.file_path) : mediaUrl(image.file_path)}
                    filename={`${image.source}_${image.source_id}`}
                    disabled={imgError}
                    className="w-full"
                  />
                </>
              )}
              <div className="grid grid-cols-2 gap-2 text-sm">
                <a href={sourceLink} target="_blank" rel="noopener noreferrer" className="btn px-3 py-2 text-center text-sm">打开来源页</a>
                <a href={mediaUrl(image.file_path)} target="_blank" rel="noopener noreferrer" className="btn px-3 py-2 text-center text-sm">查看原文件</a>
              </div>
            </div>
            {images.length > 1 && (
              <div className="editorial-panel mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 rounded-full px-4 py-2 text-xs text-[var(--muted)]">
                <span>第 <span className="numeric text-[var(--text)]">{currentIndex + 1} / {images.length}</span> 项</span>
                <span className="inline-flex items-center gap-1"><kbd className="kbd">←</kbd><kbd className="kbd">→</kbd> 切换</span>
                {!image.is_video && <span className="inline-flex items-center gap-1"><kbd className="kbd">Z</kbd> 缩放</span>}
                {!image.is_video && <span className="inline-flex items-center gap-1"><kbd className="kbd">C</kbd> 复制小图</span>}
                <span className="inline-flex items-center gap-1"><kbd className="kbd">Esc</kbd> 关闭</span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
