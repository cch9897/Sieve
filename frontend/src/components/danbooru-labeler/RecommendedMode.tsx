import { useState, useEffect, useCallback, useRef, type SyntheticEvent } from 'react'
import Spinner from '../Spinner'
import {
  fetchDanbooruRecommended,
  danbooruLabelImage,
  type DanbooruLabeledImage,
} from '../../api'
import { RatingBadge, ScoreBadge } from './shared'
import { IconBolt, IconRefresh, IconThumbsUp, IconThumbsDown } from '../icons'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import CopySmallImageButton from '../CopySmallImageButton'
import SendToComfyButton from '../comfyui/SendToComfyButton'
import { useToast } from '../../hooks/useToast'

type RecommendedImage = DanbooruLabeledImage & { preference_score: number }

export default function RecommendedMode({ active = true }: { active?: boolean }) {
  const [images, setImages] = useState<RecommendedImage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(0)
  const [minScore, setMinScore] = useState(0.5)
  const [minScoreDisplay, setMinScoreDisplay] = useState(50)
  const [ratingFilter, setRatingFilter] = useState('')
  const [modelInfo, setModelInfo] = useState<{ auc: number; n_samples: number; model_type: string } | null>(null)
  const [selected, setSelected] = useState<RecommendedImage | null>(null)
  const [acting, setActing] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const { toast } = useToast()
  const modalRef = useFocusTrap(!!selected)

  // Commit on release/blur/key-up from the live control value — the old
  // onMouseUp closure read a stale minScoreDisplay and keyboard changes
  // never committed at all.
  const commitMinScore = useCallback((e: SyntheticEvent<HTMLInputElement>) => {
    setMinScore(Number(e.currentTarget.value) / 100)
    setPage(1)
  }, [])

  const load = useCallback(async () => {
    // Abort the previous request so a slow superseded response can't overwrite
    // the newer page/filter.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError('')
    try {
      const res = await fetchDanbooruRecommended({
        page,
        per_page: 24,
        min_score: minScore,
        rating: ratingFilter || undefined,
      }, controller.signal)
      if (controller.signal.aborted) return
      setImages(res.images)
      setTotal(res.total)
      setPages(res.pages)
      setModelInfo(res.model_info)
    } catch (e: unknown) {
      if (e instanceof Error && e.name === 'AbortError') return
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [page, minScore, ratingFilter, reloadNonce])

  useEffect(() => { load() }, [load])
  useEffect(() => () => abortRef.current?.abort(), [])

  // Lock background scroll while the detail modal is open.
  useEffect(() => {
    if (!selected) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [selected])

  const handleLabel = useCallback(async (img: RecommendedImage, verdict: string) => {
    if (acting) return
    setActing(true)
    try {
      await danbooruLabelImage(img.id, verdict, [], {
        ext: img.ext,
        score: img.score,
        rating: img.rating,
        danbooru_tags: img.danbooru_tags,
      })
      setImages(prev => prev.filter(i => i.id !== img.id))
      setTotal(t => t - 1)
      if (selected?.id === img.id) setSelected(null)
    } catch (e) {
      console.error('label recommended failed:', e)
      toast('标注失败，请重试', 'error')
    }
    setActing(false)
  }, [acting, selected, toast])

  const selectedIndex = selected ? images.findIndex(i => i.id === selected.id) : -1
  const goPrev = useCallback(() => {
    if (selectedIndex > 0) setSelected(images[selectedIndex - 1])
  }, [selectedIndex, images])
  const goNext = useCallback(() => {
    if (selectedIndex >= 0 && selectedIndex < images.length - 1) setSelected(images[selectedIndex + 1])
  }, [selectedIndex, images])

  useEffect(() => {
    if (!selected || !active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (document.querySelector('[data-comfy-modal="true"]')) return
      if (e.key === 'Escape') { setSelected(null); return }
      if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev() }
      if (e.key === 'ArrowRight') { e.preventDefault(); goNext() }
      if (e.key === 'l' || e.key === 'L') { e.preventDefault(); handleLabel(selected, 'liked') }
      if (e.key === 'h' || e.key === 'H') { e.preventDefault(); handleLabel(selected, 'disliked') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, active, goPrev, goNext, handleLabel])

  return (
    <div className="space-y-5">
      {modelInfo && (
        <div className="flex items-center gap-4 rounded-ed-md border border-ed-purple-soft bg-ed-purple-soft px-5 py-3">
          <IconBolt className="h-6 w-6 shrink-0 text-ed-purple" />
          <div className="flex-1">
            <div className="text-sm font-medium text-ed-purple">标签偏好预测（XGBoost）</div>
            <div className="numeric text-xs text-[var(--muted)]">
              仅基于 Danbooru 标签，不含视觉模型 · {modelInfo.model_type} · AUC {(modelInfo.auc * 100).toFixed(1)}% · 训练样本 {modelInfo.n_samples.toLocaleString()}
            </div>
          </div>
          <button
            onClick={() => { setPage(1); setReloadNonce(n => n + 1) }}
            className="press flex items-center gap-1.5 rounded-ed-sm border border-ed-purple-soft bg-ed-purple-soft px-4 py-1.5 text-sm text-ed-purple transition-colors duration-[var(--dur-2)] hover:bg-ed-purple-soft"
          >
            <IconRefresh className="h-3.5 w-3.5" /> 刷新
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 text-xs">
        <div className="flex items-center gap-2">
          <label className="text-[var(--muted)]" htmlFor="rec-min-score">最低分数:</label>
          <input
            id="rec-min-score"
            type="range"
            min={0}
            max={100}
            value={minScoreDisplay}
            onChange={e => setMinScoreDisplay(Number(e.currentTarget.value))}
            onMouseUp={commitMinScore}
            onTouchEnd={commitMinScore}
            onKeyUp={commitMinScore}
            onBlur={commitMinScore}
            aria-valuetext={`${minScoreDisplay}%`}
            className="h-1 w-32 appearance-none rounded-full bg-ed-surface accent-[var(--accent)]"
          />
          <span className="numeric min-w-[3ch] text-sm font-medium text-[var(--accent)]">{minScoreDisplay}%</span>
        </div>

        <span className="text-[rgb(var(--muted-rgb)/0.50)]" aria-hidden="true">|</span>

        <div className="flex items-center gap-1.5" role="group" aria-label="Rating筛选">
          <span className="text-[var(--muted)]">Rating:</span>
          {(['', 'g', 's', 'q', 'e'] as const).map(r => (
            <button
              key={r}
              onClick={() => { setRatingFilter(r); setPage(1) }}
              aria-pressed={ratingFilter === r}
              className={`rounded-ed-sm px-2 py-1 transition-colors duration-[var(--dur-2)] ${ratingFilter === r ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
            >
              {r === '' ? 'All' : r.toUpperCase()}
            </button>
          ))}
        </div>

        <span className="ml-auto micro-label numeric">
          {total} 张推荐
        </span>
      </div>

      {error && (
        <div className="rounded-ed-md border border-[rgb(var(--danger-rgb)/0.30)] bg-ed-danger-soft p-5 text-center text-sm text-ed-danger">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Spinner size="sm" />
        </div>
      ) : images.length === 0 && !error ? (
        <div className="py-20 text-center text-[var(--muted)]">
          没有找到推荐图片，试试降低最低分数
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {images.map(img => (
              <div
                key={img.id}
                onClick={() => setSelected(img)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(img) } }}
                tabIndex={0}
                role="button"
                aria-label={`图片 #${img.id} 偏好 ${(img.preference_score * 100).toFixed(0)}%`}
                className="group relative cursor-pointer overflow-hidden rounded-ed-md border border-[var(--line)] bg-[var(--panel)] lift focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
              >
                <img src={img.thumb_url} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                <div className="absolute left-2 top-2">
                  <ScoreBadge score={img.preference_score} />
                </div>
                <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent p-2">
                  <div className="flex items-center justify-between">
                    <RatingBadge rating={img.rating} />
                    <span className="numeric text-[11px] text-[var(--muted)]">★ {img.score}</span>
                  </div>
                </div>
                <div className="absolute right-1 top-1 flex flex-col gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  <button
                    onClick={(e) => { e.stopPropagation(); handleLabel(img, 'liked') }}
                    className="press flex h-8 w-8 items-center justify-center rounded-full bg-ed-success-soft text-sm shadow-lg"
                    title="喜欢"
                    aria-label="喜欢"
                  >
                    <IconThumbsUp className="h-4 w-4" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleLabel(img, 'disliked') }}
                    className="press flex h-8 w-8 items-center justify-center rounded-full bg-ed-danger-soft text-sm shadow-lg"
                    title="不喜欢"
                    aria-label="不喜欢"
                  >
                    <IconThumbsDown className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {pages > 1 && (
            <div className="mt-6 flex items-center justify-center gap-2" role="navigation" aria-label="分页">
              <button
                disabled={page <= 1}
                onClick={() => { setPage(p => p - 1); window.scrollTo({ top: 0, behavior: 'auto' }) }}
                className="btn h-9 px-3 text-sm text-[var(--muted)] disabled:opacity-30"
              >
                上一页
              </button>
              <span className="numeric text-sm text-[var(--muted)]">{page} / {pages}</span>
              <button
                disabled={page >= pages}
                onClick={() => { setPage(p => p + 1); window.scrollTo({ top: 0, behavior: 'auto' }) }}
                className="btn h-9 px-3 text-sm text-[var(--muted)] disabled:opacity-30"
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      {selected && (
        <div
          ref={modalRef}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="图片详情"
          onClick={() => setSelected(null)}
        >
          <button
            onClick={() => setSelected(null)}
            aria-label="关闭"
            className="press absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/40 text-xl text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"
          >
            &times;
          </button>

          {selectedIndex > 0 && (
            <button
              onClick={e => { e.stopPropagation(); goPrev() }}
              aria-label="上一张"
              className="press absolute left-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12 4l-6 6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          )}
          {selectedIndex < images.length - 1 && (
            <button
              onClick={e => { e.stopPropagation(); goNext() }}
              aria-label="下一张"
              className="press absolute right-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 4l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          )}

          <div
            className="lightbox-in flex max-h-[92vh] w-full max-w-5xl flex-col gap-4 lg:flex-row"
            onClick={e => e.stopPropagation()}
          >
            <div className="editorial-panel flex flex-1 items-center justify-center rounded-ed-xl p-2">
              {selected.is_video ? (
                <video
                  key={selected.id}
                  src={selected.video_url || selected.preview_url}
                  className="max-h-[75vh] max-w-full rounded-ed-md"
                  controls autoPlay loop muted playsInline
                />
              ) : (
                <img
                  key={selected.id}
                  src={selected.preview_url}
                  alt=""
                  className="max-h-[75vh] max-w-full rounded-ed-md object-contain"
                />
              )}
            </div>

            <aside className="editorial-panel flex w-full flex-col justify-between overflow-y-auto rounded-ed-xl p-5 lg:w-80">
              <div className="space-y-4">
                <div>
                  <div className="micro-label">AI 偏好分数</div>
                  <div className="mt-2 flex items-center gap-3">
                    <ScoreBadge score={selected.preference_score} />
                    <div className="flex-1">
                      <div className="h-2 overflow-hidden rounded-full bg-ed-surface">
                        <div
                          className={[
                            'h-full rounded-full transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]',
                            selected.preference_score >= 0.8 ? 'bg-[var(--success)]' : selected.preference_score >= 0.5 ? 'bg-[var(--warning)]' : 'bg-[var(--danger)]',
                          ].join(' ')}
                          style={{ width: `${selected.preference_score * 100}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="micro-label">信息</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
                    <span className="numeric">#{selected.id}</span>
                    <RatingBadge rating={selected.rating} />
                    <span>Score: <span className="numeric">{selected.score}</span></span>
                  </div>
                </div>

                {selected.danbooru_tags && (
                  <div>
                    <div className="micro-label">Danbooru Tags</div>
                    <div className="mt-1 flex max-h-40 flex-wrap gap-1 overflow-y-auto">
                      {selected.danbooru_tags.split(' ').filter(Boolean).slice(0, 30).map(t => (
                        <span key={t} className="rounded-full bg-[var(--chip-bg)] px-2 py-0.5 text-xs text-[var(--muted)]">
                          {t.replace(/_/g, ' ')}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-6 space-y-2">
                <div className="mb-2 micro-label">标记</div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => handleLabel(selected, 'liked')}
                    disabled={acting}
                    className="press flex items-center justify-center gap-1.5 rounded-ed-md border border-[var(--line)] bg-ed-surface py-2.5 text-sm font-medium text-[var(--muted)] hover:bg-ed-success-soft hover:text-ed-success disabled:opacity-50"
                  >
                    <IconThumbsUp className="h-4 w-4" />喜欢
                  </button>
                  <button
                    onClick={() => handleLabel(selected, 'disliked')}
                    disabled={acting}
                    className="press flex items-center justify-center gap-1.5 rounded-ed-md border border-[var(--line)] bg-ed-surface py-2.5 text-sm font-medium text-[var(--muted)] hover:bg-ed-danger-soft hover:text-ed-danger disabled:opacity-50"
                  >
                    <IconThumbsDown className="h-4 w-4" />不喜欢
                  </button>
                </div>
                {!selected.is_video && (
                  <>
                    <SendToComfyButton
                      imageSource={{ kind: 'danbooru', danbooru_id: selected.id, ext: selected.ext }}
                      previewUrl={selected.preview_url}
                      sourceLabel={`Danbooru #${selected.id}`}
                      prompt={selected.danbooru_tags
                        ? selected.danbooru_tags.split(' ').filter(Boolean).slice(0, 40).map(t => t.replace(/_/g, ' ')).join(', ')
                        : ''}
                    />
                    <CopySmallImageButton
                      src={selected.preview_url}
                      filename={`danbooru_${selected.id}`}
                      className="w-full"
                    />
                  </>
                )}
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-2 text-xs text-[var(--muted)]">
                  <span className="numeric">{selectedIndex + 1} / {images.length}</span>
                  <span className="text-[rgb(var(--muted-rgb)/0.40)]" aria-hidden="true">·</span>
                  <kbd className="kbd">←</kbd><kbd className="kbd">→</kbd><span>切换</span>
                  <span className="text-[rgb(var(--muted-rgb)/0.40)]" aria-hidden="true">·</span>
                  <kbd className="kbd">H</kbd><kbd className="kbd">L</kbd><span>标记</span>
                  <span className="text-[rgb(var(--muted-rgb)/0.40)]" aria-hidden="true">·</span>
                  <kbd className="kbd">Esc</kbd><span>关闭</span>
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </div>
  )
}
