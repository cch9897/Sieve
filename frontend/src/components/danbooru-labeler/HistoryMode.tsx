import { useState, useEffect, useCallback, useRef } from 'react'
import Spinner from '../Spinner'
import {
  fetchDanbooruLabelerHistory,
  danbooruLabelImage,
  danbooruUnlabelImage,
  getDanbooruExportUrl,
  type DanbooruLabeledImage,
} from '../../api'
import { RatingBadge } from './shared'
import { IconEye, IconImage, IconPackage, IconThumbsUp, IconThumbsDown, IconSkipForward, IconTrash } from '../icons'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import EmptyState from '../EmptyState'
import CopySmallImageButton from '../CopySmallImageButton'
import SendToComfyButton from '../comfyui/SendToComfyButton'
import { useToast } from '../../hooks/useToast'

export default function HistoryMode() {
  const [images, setImages] = useState<DanbooruLabeledImage[]>([])
  const [loading, setLoading] = useState(true)
  const [verdict, setVerdict] = useState<string>('liked')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(0)
  const [selected, setSelected] = useState<DanbooruLabeledImage | null>(null)
  const [acting, setActing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { toast } = useToast()
  const modalRef = useFocusTrap(!!selected)
  const abortRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    // Abort the previous request so a slow superseded response can't overwrite
    // the newer page/verdict.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    try {
      const res = await fetchDanbooruLabelerHistory({ verdict, page, per_page: 60 }, controller.signal)
      if (controller.signal.aborted) return
      setImages(res.images)
      setTotal(res.total)
      setPages(res.pages)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      setError(e instanceof Error ? e.message : '加载失败')
      toast('加载历史失败', 'error')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [verdict, page, toast])

  useEffect(() => { load() }, [load])
  useEffect(() => () => abortRef.current?.abort(), [])

  // Lock background scroll while the detail modal is open.
  useEffect(() => {
    if (!selected) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [selected])

  const handleRelabel = useCallback(async (img: DanbooruLabeledImage, newVerdict: string) => {
    if (acting) return
    setActing(true)
    try {
      await danbooruLabelImage(img.id, newVerdict, img.tags || [], {
        ext: img.ext,
        score: img.score,
        rating: img.rating,
        danbooru_tags: img.danbooru_tags,
      })
      if (newVerdict !== verdict) {
        setImages(prev => prev.filter(i => i.id !== img.id))
        setTotal(t => t - 1)
      } else {
        setImages(prev => prev.map(i => i.id === img.id ? { ...i, verdict: newVerdict } : i))
      }
      setSelected(null)
    } catch (e) {
      console.error('relabel failed:', e)
      toast('重新标记失败', 'error')
    }
    setActing(false)
  }, [acting, verdict, toast])

  const handleRemoveLabel = useCallback(async (img: DanbooruLabeledImage) => {
    if (acting) return
    if (!window.confirm('确定删除这条标注吗？此操作不可撤销。')) return
    setActing(true)
    try {
      await danbooruUnlabelImage(img.id)
      setImages(prev => prev.filter(i => i.id !== img.id))
      setTotal(t => t - 1)
      setSelected(null)
    } catch (e) {
      console.error('remove label failed:', e)
      toast('删除失败', 'error')
    }
    setActing(false)
  }, [acting, toast])

  const selectedIndex = selected ? images.findIndex(i => i.id === selected.id) : -1
  const goPrev = useCallback(() => {
    if (selectedIndex > 0) setSelected(images[selectedIndex - 1])
  }, [selectedIndex, images])
  const goNext = useCallback(() => {
    if (selectedIndex >= 0 && selectedIndex < images.length - 1) setSelected(images[selectedIndex + 1])
  }, [selectedIndex, images])

  useEffect(() => {
    if (!selected) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (document.querySelector('[data-comfy-modal="true"]')) return
      if (e.key === 'Escape') { setSelected(null); return }
      if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev() }
      if (e.key === 'ArrowRight') { e.preventDefault(); goNext() }
      if (e.key === 'l' || e.key === 'L') { e.preventDefault(); handleRelabel(selected, 'liked') }
      if (e.key === 'h' || e.key === 'H') { e.preventDefault(); handleRelabel(selected, 'disliked') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, goPrev, goNext, handleRelabel])

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        {([
          { key: 'liked', icon: <IconThumbsUp className="h-3.5 w-3.5" />, label: '喜欢' },
          { key: 'disliked', icon: <IconThumbsDown className="h-3.5 w-3.5" />, label: '不喜欢' },
          { key: 'skipped', icon: <IconSkipForward className="h-3.5 w-3.5" />, label: '跳过' },
        ]).map(({ key, icon, label }) => (
          <button
            key={key}
            onClick={() => { setVerdict(key); setPage(1); setSelected(null) }}
            aria-pressed={verdict === key}
            className={[
              'press rounded-ed-sm px-4 py-2 text-sm transition-colors duration-[var(--dur-2)]',
              verdict === key
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--muted)] hover:text-[var(--text)]',
            ].join(' ')}
          >
            <span className="inline-flex items-center gap-1.5">{icon}{label}</span>
          </button>
        ))}
        <span className="ml-auto micro-label numeric">{total} 张</span>

        {verdict === 'liked' && total > 0 && (<>
          <a
            href={getDanbooruExportUrl('liked')}
            className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] px-4 py-1.5 text-sm text-[var(--success)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--success-rgb)/0.60)]"
          >
            <IconPackage className="h-3.5 w-3.5" /> 导出 ZIP
          </a>
          <a
            href={getDanbooruExportUrl('liked', undefined, 0)}
            className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] px-4 py-1.5 text-sm text-[var(--info)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--info-rgb)/0.60)]"
          >
            <IconImage className="h-3.5 w-3.5" /> 原图
          </a>
        </>)}
      </div>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Spinner size="sm" />
        </div>
      ) : !loading && error && images.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center gap-3 text-center">
          <p className="text-[var(--muted)]">{error}</p>
          <button
            onClick={load}
            className="btn btn-primary rounded-ed-md px-5 py-2.5 text-sm font-medium text-[var(--accent)]"
          >
            重新加载
          </button>
        </div>
      ) : images.length === 0 ? (
        <EmptyState
          title="还没有标注过的图片"
          description="审阅一些图片后，历史记录会出现在这里。"
        />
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
                aria-label={`图片 #${img.id} Score ${img.score}`}
                className="group relative cursor-pointer overflow-hidden rounded-ed-md border border-[var(--line)] bg-[var(--panel)] lift focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
              >
                <img src={img.thumb_url} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                <span
                  aria-hidden="true"
                  className={`absolute left-1.5 top-1.5 h-2 w-2 rounded-full ring-1 ring-black/40 ${
                    img.verdict === 'liked' ? 'bg-[var(--success)]' : img.verdict === 'disliked' ? 'bg-[var(--danger)]' : 'bg-[var(--muted)]'
                  }`}
                />
                <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent p-2">
                  <div className="flex items-center justify-between">
                    <RatingBadge rating={img.rating} />
                    <span className="numeric text-[11px] text-[var(--muted)]">★ {img.score}</span>
                  </div>
                </div>
                {img.vision_score != null && (
                  <div className={`badge-overlay numeric absolute right-1.5 top-1.5 flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                    img.vision_score >= 0.7 ? 'text-[var(--success)]' : img.vision_score >= 0.4 ? 'text-[var(--warning)]' : 'text-[var(--danger)]'
                  }`}
                  >
                    <IconEye className="h-3 w-3" />{(img.vision_score * 100).toFixed(0)}%
                  </div>
                )}
                <div className="absolute inset-0 flex items-center justify-center bg-transparent opacity-0 transition-all group-hover:bg-[rgba(0,0,0,0.15)] group-hover:opacity-100">
                  <IconEye className="h-6 w-6 text-white drop-shadow-lg" />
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
                  <div className="micro-label">当前标记</div>
                  <div className="mt-1 text-sm">
                    {selected.verdict === 'liked' && <span className="inline-flex items-center gap-1 text-ed-success"><IconThumbsUp className="h-3.5 w-3.5" />喜欢</span>}
                    {selected.verdict === 'disliked' && <span className="inline-flex items-center gap-1 text-ed-danger"><IconThumbsDown className="h-3.5 w-3.5" />不喜欢</span>}
                    {selected.verdict === 'skipped' && <span className="inline-flex items-center gap-1 text-[var(--muted)]"><IconSkipForward className="h-3.5 w-3.5" />跳过</span>}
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

                {selected.vision_score != null && (
                  <div>
                    <div className="micro-label">视觉评分</div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-ed-surface">
                        <div
                          className={[
                            'h-full rounded-full transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]',
                            selected.vision_score >= 0.7 ? 'bg-ed-success' : selected.vision_score >= 0.4 ? 'bg-ed-warning' : 'bg-ed-danger',
                          ].join(' ')}
                          style={{ width: `${(selected.vision_score * 100).toFixed(1)}%` }}
                        />
                      </div>
                      <span className="numeric text-sm text-[var(--text)]">{(selected.vision_score * 100).toFixed(1)}%</span>
                    </div>
                  </div>
                )}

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

                {selected.tags && selected.tags.length > 0 && (
                  <div>
                    <div className="micro-label">自定义标签</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {selected.tags.map(t => (
                        <span key={t} className="rounded-full border border-[var(--line)] bg-[var(--accent-soft)] px-2 py-0.5 text-xs text-[var(--text)]">{t}</span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-6 space-y-2">
                <div className="mb-2 micro-label">重新标记</div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    onClick={() => handleRelabel(selected, 'liked')}
                    aria-label="标记为喜欢"
                    title="标记为喜欢 (L)"
                    disabled={acting || selected.verdict === 'liked'}
                    aria-pressed={selected.verdict === 'liked'}
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'liked'
                        ? 'border border-ed-success-soft bg-ed-success-soft text-ed-success'
                        : 'border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:bg-ed-success-soft hover:text-ed-success',
                      acting ? 'opacity-50' : '',
                    ].join(' ')}
                  >
                    <IconThumbsUp className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => handleRelabel(selected, 'disliked')}
                    aria-label="标记为不喜欢"
                    title="标记为不喜欢 (H)"
                    disabled={acting || selected.verdict === 'disliked'}
                    aria-pressed={selected.verdict === 'disliked'}
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'disliked'
                        ? 'border border-ed-danger-soft bg-ed-danger-soft text-ed-danger'
                        : 'border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:bg-ed-danger-soft hover:text-ed-danger',
                      acting ? 'opacity-50' : '',
                    ].join(' ')}
                  >
                    <IconThumbsDown className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => handleRelabel(selected, 'skipped')}
                    aria-label="标记为跳过"
                    title="标记为跳过"
                    disabled={acting || selected.verdict === 'skipped'}
                    aria-pressed={selected.verdict === 'skipped'}
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'skipped'
                        ? 'border border-[var(--line-strong)] bg-[var(--surface)] text-[var(--muted)]'
                        : 'border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--panel-strong)] hover:text-[var(--text)]',
                      acting ? 'opacity-50' : '',
                    ].join(' ')}
                  >
                    <IconSkipForward className="h-4 w-4" />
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
                        : selected.tags.join(', ')}
                    />
                    <CopySmallImageButton
                      src={selected.preview_url}
                      filename={`danbooru_${selected.id}`}
                      className="w-full"
                    />
                  </>
                )}
                <button
                  onClick={() => handleRemoveLabel(selected)}
                  disabled={acting}
                  className="press flex w-full items-center justify-center gap-1.5 rounded-ed-md border border-[var(--line)] bg-ed-surface py-2 text-xs text-[var(--muted)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--danger-rgb)/0.30)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <IconTrash className="h-3.5 w-3.5" /> 移除标记（放回未审阅）
                </button>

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
