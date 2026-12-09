import { useState, useEffect, useCallback, useRef } from 'react'
import {
  fetchLabelerNext,
  labelImage,
  unlabelImage,
  getExportUrl,
  fetchVisionModels,
  type LabelerNextResponse,
} from '../../api'
import TagInput from '../labeler-shared/TagInput'
import VerdictButtons from '../labeler-shared/VerdictButtons'
import { IconAlertTriangle, IconEye, IconImage, IconPackage, IconSortDescending, IconThumbsUp, IconUndo } from '../icons'
import Spinner from '../Spinner'
import { useToast } from '../../hooks/useToast'
import { useSwipe, swipeTransform, type SwipeDirection } from '../../hooks/useSwipe'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { delay, animationUrl, mediaUrl } from '../../utils'

type ReviewImage = NonNullable<LabelerNextResponse['image']>

function scoreTooltip(img: ReviewImage): string {
  const entries = Object.entries(img.vision_scores ?? {})
  if (entries.length === 0) return '视觉模型评分（暂无分数）'
  const shown = img.score_model ? `当前显示: ${img.score_model}\n` : ''
  return shown + entries.map(([k, v]) => `${k}: ${(v * 100).toFixed(1)}%`).join('\n')
}

export default function ReviewMode({ active = true }: { active?: boolean }) {
  const { toast } = useToast()
  const [image, setImage] = useState<ReviewImage | null>(null)
  const [remaining, setRemaining] = useState(0)
  const [totalLabeled, setTotalLabeled] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const [tagInput, setTagInput] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [mediaFilter, setMediaFilter] = useState<'' | 'image' | 'video'>('')
  const [strategy, setStrategy] = useState<'random' | 'uncertain' | 'high' | 'low'>('random')
  const [scoreModel, setScoreModel] = useState('')
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [lastAction, setLastAction] = useState<{ imageId: number; verdict: string; image: ReviewImage; tags: string[] } | null>(null)
  const [slideDir, setSlideDir] = useState<'left' | 'right' | 'up' | ''>('')
  const [focus, setFocus] = useState(false)
  const tagInputRef = useRef<HTMLInputElement>(null)
  const focusTrapRef = useFocusTrap(focus)
  const abortRef = useRef<AbortController | null>(null)

  // Any deviation from the defaults counts as an active filter — the empty
  // state then offers a one-click reset instead of a dead end.
  const filtersActive = mediaFilter !== '' || strategy !== 'random' || scoreModel !== ''

  const resetFilters = useCallback(() => {
    setMediaFilter('')
    setStrategy('random')
    setScoreModel('')
  }, [])

  const loadNext = useCallback(async () => {
    // Abort the previous request so a slow stale response can't overwrite the
    // newer filter/strategy selection.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setSlideDir('')
    setTags([])
    try {
      const res = await fetchLabelerNext({ media: mediaFilter || undefined, strategy, model: scoreModel || undefined }, controller.signal)
      if (controller.signal.aborted) return
      setError(null)
      setImage(res.image)
      setRemaining(res.remaining)
      setTotalLabeled(res.total_labeled)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      console.error('labeler loadNext failed:', e)
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [mediaFilter, strategy, scoreModel])

  useEffect(() => { loadNext() }, [loadNext])
  useEffect(() => () => abortRef.current?.abort(), [])

  useEffect(() => {
    fetchVisionModels()
      .then(res => {
        // Dedupe by db_name: several model files can share one db_name
        // (e.g. all siglip2-naflex variants write to the same scores column).
        const names = Array.from(
          new Set(
            Object.values(res.models)
              .map(m => m.model_name)
              .filter((n): n is string => Boolean(n)),
          ),
        ).sort()
        setModelOptions(names)
      })
      .catch(() => setModelOptions([]))
  }, [])

  const handleVerdict = useCallback(async (verdict: string) => {
    if (!image || actingRef.current) return
    actingRef.current = true
    setActing(true)
    const dir = verdict === 'liked' ? 'right' : verdict === 'disliked' ? 'left' : 'up'
    setSlideDir(dir)

    try {
      // loadNext races the 300ms slide animation instead of starting after it:
      // still strictly after the label POST, but no longer serialized behind it.
      await Promise.all([
        labelImage(image.id, verdict, tags).then(() => {
          // Only arm undo AFTER the POST succeeded — a failed submit must not
          // leave a stale undo target behind.
          setLastAction({ imageId: image.id, verdict, image, tags })
          return loadNext()
        }),
        delay(300),
      ])
    } catch (e) {
      console.error('labeler verdict failed:', e)
      toast('标注失败了，请重试', 'error')
      setSlideDir('')
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }, [image, tags, loadNext])

  const handleUndo = useCallback(async () => {
    if (!lastAction) return
    try {
      await unlabelImage(lastAction.imageId)
      setImage(lastAction.image)
      setTags(lastAction.tags)
      setRemaining(r => r + 1)
      setTotalLabeled(t => t - 1)
      setLastAction(null)
    } catch (e) { console.error('labeler undo failed:', e); toast('撤销失败', 'error') }
  }, [lastAction])

  const handleSwipe = useCallback((dir: SwipeDirection) => {
    if (!dir || actingRef.current) return
    if (dir === 'right') handleVerdict('liked')
    else if (dir === 'left') handleVerdict('disliked')
    else if (dir === 'up') handleVerdict('skipped')
  }, [handleVerdict])

  const { state: swipeState, handlers: swipeHandlers } = useSwipe({ onSwipe: handleSwipe })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Mounted-but-hidden tabs must never react to keys (the parent keeps
      // this component alive under `hidden` to preserve its state).
      if (!active) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return
      // Ctrl/Cmd+Z must be checked BEFORE the modifier bail-out, otherwise
      // the branch is unreachable dead code.
      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleUndo(); return }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      // While the focus overlay is open it owns the keyboard: F exits (the
      // app-level F handler is blocked by App.tsx's modal-dialog guard).
      if (focus && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); setFocus(false); return }

      if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault()
        handleVerdict('liked')
      } else if (e.key === 'ArrowLeft' || e.key === 'h' || e.key === 'H') {
        e.preventDefault()
        handleVerdict('disliked')
      } else if (e.key === 'ArrowDown' || e.key === ' ') {
        e.preventDefault()
        handleVerdict('skipped')
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault()
        tagInputRef.current?.focus()
      }
    }
    const onFocusToggle = () => { if (active) setFocus(v => !v) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('booru-focus-toggle', onFocusToggle)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('booru-focus-toggle', onFocusToggle)
    }
  }, [handleVerdict, handleUndo, active, focus])

  // Focus mode is a modal: lock background scroll and exit on Escape.
  useEffect(() => {
    if (!focus) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const t = e.target as HTMLElement | null
      // Escape inside the tag input just clears/blurs it (TagInput handles it).
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      e.stopPropagation()
      setFocus(false)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      document.removeEventListener('keydown', onKey)
    }
  }, [focus])

  const total = remaining + totalLabeled
  const progress = (totalLabeled / Math.max(total, 1)) * 100

  // Empty/error/loading states render INSIDE the card area — the progress bar
  // and filter toolbar above must stay mounted, otherwise an over-restrictive
  // filter (e.g. 视频 + 某模型) dead-ends the page with no way to change it.
  const emptyState = (
    <div className="flex min-h-[40vh] w-full max-w-2xl flex-col items-center justify-center gap-4 text-center">
      {error ? (
        <>
          <IconAlertTriangle className="h-12 w-12 text-ed-danger opacity-60" />
          <h2 className="editorial-title text-2xl text-[var(--text)]">加载失败</h2>
          <p className="text-[var(--muted)]">{error}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => loadNext()} className="btn btn-primary px-5 py-2.5 text-sm">重试</button>
            {filtersActive && <button onClick={resetFilters} className="btn px-5 py-2.5 text-sm">重置筛选条件</button>}
          </div>
        </>
      ) : filtersActive ? (
        <>
          <IconThumbsUp className="h-12 w-12 text-ed-success opacity-60" />
          <h2 className="editorial-title text-2xl text-[var(--text)]">当前筛选条件下没有匹配图片</h2>
          <p className="text-sm text-[var(--muted)]">试试切换媒体/队列策略/评分模型，或一键恢复默认条件。</p>
          <button onClick={resetFilters} className="btn btn-primary px-5 py-2.5 text-sm">重置筛选条件</button>
        </>
      ) : (
        <>
          <IconThumbsUp className="h-12 w-12 text-ed-success opacity-60" />
          <h2 className="editorial-title text-2xl text-[var(--text)]">全部审阅完了！</h2>
          <p className="text-[var(--muted)]">共标注了 {totalLabeled} 张图片</p>
          <div className="flex flex-wrap justify-center gap-3">
            <a
              href={getExportUrl('liked')}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] px-5 py-2.5 text-sm font-medium text-[var(--success)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--success-rgb)/0.60)]"
            >
              <IconPackage className="h-3.5 w-3.5" /> 导出喜欢的
            </a>
            <a
              href={getExportUrl('liked', undefined, 0)}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] px-5 py-2.5 text-sm font-medium text-[var(--info)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--info-rgb)/0.60)]"
            >
              <IconImage className="h-3.5 w-3.5" /> 原始分辨率
            </a>
          </div>
        </>
      )}
    </div>
  )

  if (focus) {
    return (
      <div
        ref={focusTrapRef}
        role="dialog"
        aria-modal="true"
        aria-label="专注标注"
        className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[rgb(var(--bg-rgb)/0.95)] px-4 py-6 backdrop-blur-sm"
      >
        <button
          onClick={() => setFocus(false)}
          aria-pressed={focus}
          title="退出专注模式 (F)"
          className="press absolute right-4 top-4 z-10 flex items-center gap-1.5 rounded-ed-sm border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs text-[var(--accent)] hover:bg-[var(--accent-soft-hover)]"
        >
          ✦ 专注中 · 退出
        </button>

        {loading && !image ? (
          <Spinner size="lg" />
        ) : !image ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <p className="text-sm text-[var(--muted)]">
              {error ? `加载失败：${error}` : filtersActive ? '当前筛选条件下没有匹配图片' : '全部审阅完了！'}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {error && <button onClick={() => loadNext()} className="btn btn-primary px-4 py-2 text-sm">重试</button>}
              {filtersActive && <button onClick={resetFilters} className="btn btn-primary px-4 py-2 text-sm">重置筛选条件</button>}
              <button onClick={() => setFocus(false)} className="btn px-4 py-2 text-sm">退出专注 (F)</button>
            </div>
          </div>
        ) : (
        <>
        <div
          {...swipeHandlers}
          className={[
            'editorial-panel relative w-full max-w-5xl overflow-hidden rounded-ed-xl transition duration-300 touch-pan-y',
            swipeState.dragging ? 'transition-none' : '',
            slideDir === 'left' ? '-translate-x-full rotate-[-8deg] opacity-0' : '',
            slideDir === 'right' ? 'translate-x-full rotate-[8deg] opacity-0' : '',
            slideDir === 'up' ? '-translate-y-full opacity-0' : '',
          ].join(' ')}
          style={swipeState.dragging ? { transform: swipeTransform(swipeState.dx, swipeState.dy), opacity: Math.max(0.5, 1 - Math.abs(swipeState.dx) / 400) } : undefined}
        >
          <div className="flex min-h-[50vh] select-none items-center justify-center bg-[rgba(0,0,0,0.15)] p-2">
            {image.is_video ? (
              <video
                key={image.id}
                src={mediaUrl(image.file_path)}
                className="max-h-[65vh] max-w-full rounded-ed-lg"
                controls
                autoPlay
                loop
                muted
              />
            ) : (
              <img
                key={image.id}
                src={image.is_animation ? animationUrl(image.file_path) : mediaUrl(image.file_path)}
                alt={image.source + ' ' + image.source_id}
                className="max-h-[65vh] max-w-full rounded-ed-lg object-contain"
                loading="eager"
              />
            )}
          </div>

          <div className="hairline" />

          <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--muted)]">
            <span>{image.source} · {image.source_id}</span>
            <div className="flex items-center gap-3">
              {image.vision_score != null && (
                <span
                  className={[
                    'badge-overlay numeric flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[11px] font-medium leading-none',
                    image.vision_score >= 0.7
                      ? 'text-[var(--success)]'
                      : image.vision_score >= 0.4
                        ? 'text-[var(--warning)]'
                        : 'text-[var(--danger)]',
                  ].join(' ')}
                  title={scoreTooltip(image)}
                >
                  <IconEye className="h-3 w-3" />
                  {image.score_model && <span className="opacity-70">{image.score_model}:</span>}
                  {(image.vision_score * 100).toFixed(1)}%
                </span>
              )}
              <span>{image.date}</span>
            </div>
          </div>
        </div>

        <TagInput tags={tags} onTagsChange={setTags} tagInput={tagInput} onTagInputChange={setTagInput} inputRef={tagInputRef} />

        <VerdictButtons onVerdict={handleVerdict} disabled={acting} />

        <div className="text-xs text-[var(--muted)]">已标注 <span className="numeric">{totalLabeled}</span> · 剩余 <span className="numeric">{remaining}</span></div>

        {lastAction && (
          <button onClick={handleUndo} className="press inline-flex items-center gap-1 text-xs text-[var(--info)] hover:text-[var(--text)]">
            <IconUndo className="h-3 w-3" /> 撤销上一个
          </button>
        )}
        </>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-5">
      <div className="w-full max-w-2xl">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs text-[var(--muted)]">
          <span>已标注 <span className="numeric">{totalLabeled}</span> / <span className="numeric">{total}</span></span>
          <button
            onClick={() => setFocus(true)}
            aria-pressed={focus}
            title="专注模式 (F)"
            className="btn rounded-ed-sm px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            专注
          </button>
          <div className="flex items-center gap-1.5" role="group" aria-label="媒体筛选">
            {(['', 'image', 'video'] as const).map(m => (
              <button
                key={m}
                onClick={() => setMediaFilter(m)}
                aria-pressed={mediaFilter === m}
                className={`rounded-ed-sm px-2 py-1 transition-colors duration-[var(--dur-2)] ${mediaFilter === m ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
              >
                {m === '' ? '全部' : m === 'image' ? '图片' : '视频'}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1 text-[var(--muted)]" title="队列策略：随机 / 难例优先（评分最接近 50%）/ 高分优先 / 低分优先（按下方所选模型的分数排序）">
            <IconSortDescending className={`h-3 w-3 ${strategy === 'uncertain' ? 'text-[var(--warning)]' : strategy === 'high' || strategy === 'low' ? 'text-[var(--accent)]' : ''}`} />
            <select
              value={strategy}
              onChange={e => setStrategy(e.target.value as typeof strategy)}
              className={`rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-1 py-0.5 text-[11px] outline-none ${strategy === 'uncertain' ? 'text-[var(--warning)]' : strategy === 'high' || strategy === 'low' ? 'text-[var(--accent)]' : 'text-[var(--text)]'}`}
            >
              <option value="random">随机</option>
              <option value="uncertain">难例优先</option>
              <option value="high">高分优先</option>
              <option value="low">低分优先</option>
            </select>
          </label>
          <label className="flex items-center gap-1 text-[var(--muted)]" title="选择视觉评分模型：用于难例排序和分数显示">
            <IconEye className="h-3 w-3" />
            <select
              value={scoreModel}
              onChange={e => setScoreModel(e.target.value)}
              className="rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-1 py-0.5 text-[11px] text-[var(--text)] outline-none"
            >
              <option value="">当前模型</option>
              {modelOptions.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </label>
          <span>剩余 <span className="numeric">{remaining}</span></span>
        </div>
        <div
          className="h-1.5 overflow-hidden rounded-full bg-ed-surface"
          role="progressbar"
          aria-valuenow={Math.round(progress)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-gradient-to-r from-[var(--info)] to-[var(--success)] progress-bar-fill"
            style={{ transform: `scaleX(${progress / 100})` }}
          />
        </div>
      </div>

      {loading && !image ? (
        <div className="flex h-[50vh] w-full items-center justify-center"><Spinner size="lg" /></div>
      ) : !image ? (
        emptyState
      ) : (
      <>
      <div
        {...swipeHandlers}
        className={[
          'editorial-panel relative w-full max-w-2xl overflow-hidden rounded-ed-xl transition duration-300 touch-pan-y',
          swipeState.dragging ? 'transition-none' : '',
          slideDir === 'left' ? '-translate-x-full rotate-[-8deg] opacity-0' : '',
          slideDir === 'right' ? 'translate-x-full rotate-[8deg] opacity-0' : '',
          slideDir === 'up' ? '-translate-y-full opacity-0' : '',
        ].join(' ')}
        style={swipeState.dragging ? { transform: swipeTransform(swipeState.dx, swipeState.dy), opacity: Math.max(0.5, 1 - Math.abs(swipeState.dx) / 400) } : undefined}
      >
        <div className="flex min-h-[50vh] select-none items-center justify-center bg-[rgba(0,0,0,0.15)] p-2">
          {image.is_video ? (
            <video
              key={image.id}
              src={mediaUrl(image.file_path)}
              className="max-h-[65vh] max-w-full rounded-ed-lg"
              controls
              autoPlay
              loop
              muted
            />
          ) : (
            <img
              key={image.id}
              src={image.is_animation ? animationUrl(image.file_path) : mediaUrl(image.file_path)}
              alt={image.source + ' ' + image.source_id}
              className="max-h-[65vh] max-w-full rounded-ed-lg object-contain"
              loading="eager"
            />
          )}
        </div>

        <div className="hairline" />

          <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--muted)]">
            <span>{image.source} · {image.source_id}</span>
            <div className="flex items-center gap-3">
              {image.vision_score != null && (
                <span
                  className={[
                    'flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 font-mono text-[11px] font-medium',
                    image.vision_score >= 0.7
                      ? 'bg-[var(--success-soft)] text-[var(--success)]'
                      : image.vision_score >= 0.4
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        : 'bg-[var(--danger-soft)] text-[var(--danger)]',
                  ].join(' ')}
                  title={scoreTooltip(image)}
                >
                  <IconEye className="h-3 w-3" />
                  {image.score_model && <span className="opacity-70">{image.score_model}:</span>}
                  {(image.vision_score * 100).toFixed(1)}%
                </span>
              )}
              <span>{image.date}</span>
            </div>
          </div>
      </div>

      <TagInput tags={tags} onTagsChange={setTags} tagInput={tagInput} onTagInputChange={setTagInput} inputRef={tagInputRef} />

      <VerdictButtons onVerdict={handleVerdict} disabled={acting} />

      <div className="flex items-center gap-3 text-xs text-[var(--muted)]">
        {lastAction && (
          <button onClick={handleUndo} className="press inline-flex items-center gap-1 text-[var(--info)] hover:text-[var(--text)]">
            <IconUndo className="h-3 w-3" /> 撤销上一个
          </button>
        )}
        <span className="flex items-center gap-1.5">
          <kbd className="kbd">←</kbd>不喜欢
          <kbd className="kbd">↓</kbd>跳过
          <kbd className="kbd">→</kbd>喜欢
          <kbd className="kbd">T</kbd>标签
          <kbd className="kbd">F</kbd>专注
          <kbd className="kbd">Ctrl+Z</kbd>撤销
        </span>
      </div>
      </>
      )}
    </div>
  )
}
