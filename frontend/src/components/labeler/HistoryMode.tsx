import { useState, useEffect, useCallback, useRef } from 'react'
import {
  fetchLabelerHistory,
  labelImage,
  unlabelImage,
  getExportUrl,
  type LabeledImage,
} from '../../api'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useToast } from '../../hooks/useToast'
import { IconEye, IconImage, IconPackage, IconThumbsUp, IconThumbsDown, IconSkipForward, IconTrash } from '../icons'
import EmptyState from '../EmptyState'
import Spinner from '../Spinner'
import SubTabs from '../SubTabs'
import CopySmallImageButton from '../CopySmallImageButton'
import SendToComfyButton from '../comfyui/SendToComfyButton'
import { animationUrl, mediaUrl } from '../../utils'

export default function HistoryMode() {
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [images, setImages] = useState<LabeledImage[]>([])
  const [loading, setLoading] = useState(true)
  const [verdict, setVerdict] = useState<string>('liked')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(0)
  const [selected, setSelected] = useState<LabeledImage | null>(null)
  const [acting, setActing] = useState(false)
  const modalRef = useFocusTrap(!!selected)
  const abortRef = useRef<AbortController | null>(null)

  const VERDICT_TABS = [
    { key: 'liked' as const, label: '喜欢' },
    { key: 'disliked' as const, label: '不喜欢' },
    { key: 'skipped' as const, label: '跳过' },
  ]

  const load = useCallback(async () => {
    // Abort the previous request so a slow superseded response can't overwrite
    // the newer page/verdict.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    try {
      const res = await fetchLabelerHistory({ verdict, page, per_page: 60 }, controller.signal)
      if (controller.signal.aborted) return
      setError(null)
      setImages(res.images)
      setTotal(res.total)
      setPages(res.pages)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      console.error('labeler history load failed:', e)
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [verdict, page])

  useEffect(() => { load() }, [load])
  useEffect(() => () => abortRef.current?.abort(), [])

  // Lock background scroll while the detail modal is open.
  useEffect(() => {
    if (!selected) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [selected])

  const handleRelabel = useCallback(async (img: LabeledImage, newVerdict: string) => {
    if (acting) return
    setActing(true)
    try {
      await labelImage(img.id, newVerdict, img.tags || [])
      if (newVerdict !== verdict) {
        setImages(prev => prev.filter(i => i.id !== img.id))
        setTotal(t => t - 1)
      } else {
        setImages(prev => prev.map(i => i.id === img.id ? { ...i, verdict: newVerdict } : i))
      }
      setSelected(null)
    } catch (e) { console.error('labeler relabel failed:', e); toast('操作失败，请重试', 'error') }
    setActing(false)
  }, [acting, verdict])

  const handleRemoveLabel = useCallback(async (img: LabeledImage) => {
    if (acting) return
    if (!window.confirm('确定删除这条标注吗？此操作不可撤销。')) return
    setActing(true)
    try {
      await unlabelImage(img.id)
      setImages(prev => prev.filter(i => i.id !== img.id))
      setTotal(t => t - 1)
      setSelected(null)
    } catch (e) { console.error('labeler remove failed:', e); toast('操作失败，请重试', 'error') }
    setActing(false)
  }, [acting])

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
      <div className="mb-4 flex items-center gap-3">
        <SubTabs value={verdict} options={VERDICT_TABS} onChange={v => { setVerdict(v); setPage(1); setSelected(null) }} ariaLabel="筛选类型" />
        <span className="ml-auto micro-label numeric">{total} 张</span>

        {verdict === 'liked' && total > 0 && (<>
          <a
            href={getExportUrl('liked')}
            className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] px-4 py-1.5 text-sm text-[var(--success)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--success-rgb)/0.60)]"
          >
            <IconPackage className="h-3.5 w-3.5" /> 导出 ZIP
          </a>
          <a
            href={getExportUrl('liked', undefined, 0)}
            className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] px-4 py-1.5 text-sm text-[var(--info)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--info-rgb)/0.60)]"
          >
            <IconImage className="h-3.5 w-3.5" /> 原图
          </a>
        </>)}
      </div>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Spinner size="md" />
        </div>
      ) : error ? (
        <EmptyState
          title="加载失败"
          description={error}
          action={
            <button onClick={() => load()} className="btn btn-primary rounded-ed-md px-5 py-2.5 text-sm font-medium text-[var(--accent)]">重试</button>
          }
        />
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
                aria-label={`图片 ${img.source} ${img.source_id}`}
                className="group relative cursor-pointer overflow-hidden rounded-ed-md border border-[var(--line)] bg-[var(--panel)] lift focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
              >
                {img.is_video ? (
                  <video src={mediaUrl(img.file_path)} className="aspect-square w-full object-cover" muted />
                ) : (
                  <img src={img.thumb_url} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                )}
                <span
                  aria-hidden="true"
                  className={`absolute left-1.5 top-1.5 h-2 w-2 rounded-full ring-1 ring-black/40 ${
                    img.verdict === 'liked' ? 'bg-[var(--success)]' : img.verdict === 'disliked' ? 'bg-[var(--danger)]' : 'bg-[var(--muted)]'
                  }`}
                />
                {img.tags && img.tags.length > 0 && (
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent p-2">
                    <div className="flex flex-wrap gap-1">
                      {img.tags.map(t => (
                        <span key={t} className="badge-overlay rounded-ed-sm px-1.5 py-0.5 text-[10px] leading-none">{t}</span>
                      ))}
                    </div>
                  </div>
                )}
                {img.vision_score != null && (
                  <div className={`badge-overlay numeric absolute right-1.5 top-1.5 flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                    img.vision_score >= 0.7 ? 'text-[var(--success)]' : img.vision_score >= 0.4 ? 'text-[var(--warning)]' : 'text-[var(--danger)]'
                  }`}
                  >
                    <IconEye className="h-3 w-3" />{(img.vision_score * 100).toFixed(0)}%
                  </div>
                )}
                <div className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition-all group-hover:bg-black/30 group-hover:opacity-100">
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
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M12 4l-6 6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          )}
          {selectedIndex < images.length - 1 && (
            <button
              onClick={e => { e.stopPropagation(); goNext() }}
              aria-label="下一张"
              className="press absolute right-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/40 text-white/80 backdrop-blur-sm hover:bg-black/60 hover:text-white"
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M8 4l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          )}

          <div
            className="lightbox-in flex max-h-[92vh] w-full max-w-5xl flex-col gap-4 lg:flex-row"
            onClick={e => e.stopPropagation()}
          >
            <div className="editorial-panel rounded-ed-xl flex flex-1 items-center justify-center p-2">
              {selected.is_video ? (
                <video
                  key={selected.id}
                  src={mediaUrl(selected.file_path)}
                  className="max-h-[75vh] max-w-full rounded-ed-lg"
                  controls autoPlay loop muted playsInline
                />
              ) : (
                <img
                  key={selected.id}
                  src={selected.is_animation ? animationUrl(selected.file_path) : mediaUrl(selected.file_path)}
                  alt=""
                  className="max-h-[75vh] max-w-full rounded-ed-lg object-contain"
                />
              )}
            </div>

            <aside className="editorial-panel rounded-ed-xl flex w-full flex-col justify-between overflow-y-auto p-5 backdrop-blur-xl lg:w-72">
              <div className="space-y-4">
                <div>
                  <div className="micro-label">当前标记</div>
                  <div className="mt-1 text-sm">
                    {selected.verdict === 'liked' && <span className="inline-flex items-center gap-1 text-[var(--success)]"><IconThumbsUp className="h-3.5 w-3.5" />喜欢</span>}
                    {selected.verdict === 'disliked' && <span className="inline-flex items-center gap-1 text-[var(--danger)]"><IconThumbsDown className="h-3.5 w-3.5" />不喜欢</span>}
                    {selected.verdict === 'skipped' && <span className="inline-flex items-center gap-1 text-[var(--muted)]"><IconSkipForward className="h-3.5 w-3.5" />跳过</span>}
                  </div>
                </div>

                <div>
                  <div className="micro-label">来源</div>
                  <div className="mt-1 text-sm text-[rgb(var(--text-rgb)/0.80)]">{selected.source} · {selected.source_id}</div>
                </div>

                {selected.date && (
                  <div>
                    <div className="micro-label">日期</div>
                    <div className="mt-1 text-sm text-[var(--muted)]">{selected.date}</div>
                  </div>
                )}

                {selected.vision_scores && Object.keys(selected.vision_scores).length > 0 ? (
                  <div>
                    <div className="micro-label">视觉评分</div>
                    <div className="mt-1.5 space-y-1.5">
                      {Object.entries(selected.vision_scores).map(([model, score]) => (
                        <div key={model} className="flex items-center gap-2">
                          <span className="w-28 truncate text-[11px] text-[rgb(var(--muted-rgb)/0.60)]" title={model}>
                            {model.replace(/^.*\//, '').slice(0, 20)}
                          </span>
                          <div className="h-2 flex-1 overflow-hidden rounded-full bg-ed-surface">
                            <div
                              className={[
                                'h-full rounded-full transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]',
                                score >= 0.7 ? 'bg-[var(--success)]' : score >= 0.4 ? 'bg-[var(--warning)]' : 'bg-[var(--danger)]',
                              ].join(' ')}
                              style={{ width: `${(score * 100).toFixed(1)}%` }}
                            />
                          </div>
                          <span className="numeric w-12 text-right text-xs text-[rgb(var(--text-rgb)/0.70)]">{(score * 100).toFixed(1)}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : selected.vision_score != null ? (
                  <div>
                    <div className="micro-label">视觉评分</div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-ed-surface">
                        <div
                          className={[
                            'h-full rounded-full transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]',
                            selected.vision_score >= 0.7 ? 'bg-[var(--success)]' : selected.vision_score >= 0.4 ? 'bg-[var(--warning)]' : 'bg-[var(--danger)]',
                          ].join(' ')}
                          style={{ width: `${(selected.vision_score * 100).toFixed(1)}%` }}
                        />
                      </div>
                      <span className="numeric text-sm text-[rgb(var(--text-rgb)/0.70)]">{(selected.vision_score * 100).toFixed(1)}%</span>
                    </div>
                  </div>
                ) : null}

                {selected.tags && selected.tags.length > 0 && (
                  <div>
                    <div className="micro-label">标签</div>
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
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'liked'
                        ? 'border border-[rgb(var(--success-rgb)/0.50)] bg-[var(--success-soft)] text-[var(--success)]'
                        : 'border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:bg-[var(--success-soft)] hover:text-[var(--success)]',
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
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'disliked'
                        ? 'border border-[rgb(var(--danger-rgb)/0.50)] bg-[var(--danger-soft)] text-[var(--danger)]'
                        : 'border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]',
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
                    className={[
                      'press rounded-ed-md py-2.5 text-sm font-medium flex items-center justify-center',
                      selected.verdict === 'skipped'
                        ? 'border border-[rgb(var(--muted-rgb)/0.30)] bg-ed-surface text-[var(--muted)]'
                        : 'border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:bg-ed-surface-hover',
                      acting ? 'opacity-50' : '',
                    ].join(' ')}
                  >
                    <IconSkipForward className="h-4 w-4" />
                  </button>
                </div>
                {!selected.is_video && (
                  <>
                    <SendToComfyButton
                      imageSource={{ kind: 'crawler', file_path: selected.file_path }}
                      previewUrl={selected.is_animation ? animationUrl(selected.file_path) : mediaUrl(selected.file_path)}
                      sourceLabel={`${selected.source} · ${selected.source_id}`}
                      prompt={selected.tags.join(', ')}
                    />
                    <CopySmallImageButton
                      src={selected.is_animation ? animationUrl(selected.file_path) : mediaUrl(selected.file_path)}
                      filename={`${selected.source}_${selected.source_id}`}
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
