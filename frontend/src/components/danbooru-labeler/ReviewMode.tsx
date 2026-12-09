import { useState, useEffect, useCallback, useRef, type SyntheticEvent } from 'react'
import Spinner from '../Spinner'
import {
  fetchDanbooruLabelerNext,
  fetchDanbooruCandidateNext,
  danbooruLabelImage,
  danbooruUnlabelImage,
  markDanbooruCandidate,
  getDanbooruExportUrl,
  type DanbooruLabelerNextResponse,
} from '../../api'
import { TagCategoryDisplay, RatingBadge } from './shared'
import { delay } from '../../utils'
import { IconBolt, IconImage, IconPackage, IconPalette, IconShuffle, IconThumbsUp, IconUndo } from '../icons'
import TagInput from '../labeler-shared/TagInput'
import VerdictButtons from '../labeler-shared/VerdictButtons'
import { useToast } from '../../hooks/useToast'
import { useSwipe, swipeTransform, type SwipeDirection } from '../../hooks/useSwipe'
import { useFocusTrap } from '../../hooks/useFocusTrap'

type DanbooruReviewImage = NonNullable<DanbooruLabelerNextResponse['image']>

export default function ReviewMode({ active = true }: { active?: boolean }) {
  const { toast } = useToast()
  const [image, setImage] = useState<DanbooruReviewImage | null>(null)
  const [remaining, setRemaining] = useState(0)
  const [totalLabeled, setTotalLabeled] = useState(0)
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const [tagInput, setTagInput] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [mediaFilter, setMediaFilter] = useState<'' | 'image' | 'video'>('image')
  const [ratingFilter, setRatingFilter] = useState<string>('')
  const [minScore, setMinScore] = useState<number>(0)
  const [minScoreDisplay, setMinScoreDisplay] = useState<number>(0)
  const [minAes, setMinAes] = useState<number | undefined>(undefined)
  const [minAesDisplay, setMinAesDisplay] = useState<number>(0)
  const [lastAction, setLastAction] = useState<{ imageId: number; verdict: string; image: DanbooruReviewImage; tags: string[] } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [slideDir, setSlideDir] = useState<'left' | 'right' | 'up' | ''>('')
  const [source, setSource] = useState<'random' | 'ai'>('random')
  const [candidateError, setCandidateError] = useState<string | null>(null)
  const [focus, setFocus] = useState(false)
  const tagInputRef = useRef<HTMLInputElement>(null)
  const focusTrapRef = useFocusTrap(focus)
  const abortRef = useRef<AbortController | null>(null)

  // The two sources use different score scales: random filters on the raw
  // Danbooru score (0..1000, backend `min_score: int`), AI on the preference
  // probability (backend `min_score: float, 0..1`) — so the AI slider runs
  // 0..99 (%) and is divided by 100 on submit. Max is 99, not 100: sigmoid
  // probabilities are always < 1.0, so min_score=1.0 can never match.
  const scoreMax = source === 'ai' ? 99 : 1000

  // Any deviation from the defaults counts as an active filter — the empty
  // state then offers a one-click reset instead of a dead end.
  const filtersActive = minScore > 0 || minAes !== undefined || ratingFilter !== '' || mediaFilter !== 'image' || source !== 'random'

  const resetFilters = useCallback(() => {
    setMediaFilter('image')
    setRatingFilter('')
    setMinScore(0)
    setMinScoreDisplay(0)
    setMinAes(undefined)
    setMinAesDisplay(0)
    setSource('random')
  }, [])

  const switchSource = useCallback((s: 'random' | 'ai') => {
    setSource(s)
    // Reset so the committed value never sits outside the new scale's range.
    setMinScore(0)
    setMinScoreDisplay(0)
  }, [])

  // Commit on release/blur/key-up, reading the live control value — a closure
  // over the display state can be stale, and mouse-up outside the control
  // never fires onMouseUp on it.
  const commitMinScore = useCallback((e: SyntheticEvent<HTMLInputElement>) => {
    setMinScore(Number(e.currentTarget.value))
  }, [])
  const commitMinAes = useCallback((e: SyntheticEvent<HTMLInputElement>) => {
    const v = Number(e.currentTarget.value)
    setMinAes(v > 0 ? v / 100 : undefined)
  }, [])

  const loadNext = useCallback(async () => {
    // Abort the previous request: fast slider/filter changes must not let a
    // slow stale response overwrite the newer one.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setSlideDir('')
    setTags([])
    setTagInput('')
    try {
      let res: DanbooruLabelerNextResponse
      if (source === 'ai') {
        res = await fetchDanbooruCandidateNext({
          media: mediaFilter || undefined,
          rating: ratingFilter || undefined,
          // minScore is 0..99 (%) in AI mode; the backend expects 0..1.
          min_score: minScore > 0 ? minScore / 100 : undefined,
          min_aes: minAes,
        }, controller.signal)
      } else {
        res = await fetchDanbooruLabelerNext({
          media: mediaFilter || undefined,
          rating: ratingFilter || undefined,
          min_score: minScore > 0 ? minScore : undefined,
        }, controller.signal)
      }
      if (controller.signal.aborted) return
      setImage(res.image)
      setRemaining(res.remaining)
      setTotalLabeled(res.total_labeled)
      setLoadError(null)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      setLoadError(e instanceof Error ? e.message : '加载失败')
      console.error('loadNext failed:', e)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [mediaFilter, ratingFilter, minScore, minAes, source])

  useEffect(() => { loadNext() }, [loadNext])
  useEffect(() => () => abortRef.current?.abort(), [])

  const handleVerdict = useCallback(async (verdict: string) => {
    if (!image || actingRef.current) return
    actingRef.current = true
    setActing(true)
    const dir = verdict === 'liked' ? 'right' : verdict === 'disliked' ? 'left' : 'up'
    setSlideDir(dir)

    try {
      // loadNext races the 300ms slide animation; it still runs strictly after
      // the label POST (and the AI-candidate mark) completes.
      await Promise.all([
        danbooruLabelImage(image.id, verdict, tags, {
          ext: image.ext,
          score: image.score,
          rating: image.rating,
          danbooru_tags: image.tags,
        }).then(async () => {
          // Only arm undo AFTER the POST succeeded — a failed submit must not
          // leave a stale undo target behind.
          setLastAction({ imageId: image.id, verdict, image, tags })
          if (source === 'ai') {
            await markDanbooruCandidate(image.id).catch(err => {
              console.error('markDanbooruCandidate failed:', err)
              setCandidateError('AI candidate mark failed, but label was saved.')
            })
          }
        }).then(() => loadNext()),
        delay(300),
      ])
    } catch {
      toast('操作失败，请重试', 'error')
      setSlideDir('')
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }, [image, tags, loadNext, source])

  const handleUndo = useCallback(async () => {
    if (!lastAction) return
    try {
      await danbooruUnlabelImage(lastAction.imageId)
      setImage(lastAction.image)
      setTags(lastAction.tags)
      setRemaining(r => r + 1)
      setTotalLabeled(t => t - 1)
      setLastAction(null)
    } catch (e) { console.error('undo failed:', e); toast('撤销失败', 'error') }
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
  // filter (e.g. AI 偏好≥99%) dead-ends the page with no way to change it.
  const emptyState = (
    <div className="flex min-h-[40vh] w-full max-w-2xl flex-col items-center justify-center gap-4 text-center">
      {loadError ? (
        <>
          <h2 className="editorial-title text-2xl text-[var(--text)]">加载失败</h2>
          <p className="text-sm text-[var(--muted)]">{loadError}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={loadNext} className="btn btn-primary px-5 py-2.5 text-sm">重新加载</button>
            {filtersActive && <button onClick={resetFilters} className="btn px-5 py-2.5 text-sm">重置筛选条件</button>}
          </div>
        </>
      ) : filtersActive ? (
        <>
          <IconThumbsUp className="h-12 w-12 text-ed-success opacity-60" />
          <h2 className="editorial-title text-2xl text-[var(--text)]">当前筛选条件下没有匹配图片</h2>
          <p className="text-sm text-[var(--muted)]">试试降低分数阈值、放宽 Rating/媒体限制，或一键恢复默认条件。</p>
          <button onClick={resetFilters} className="btn btn-primary px-5 py-2.5 text-sm">重置筛选条件</button>
        </>
      ) : (
        <>
          <IconThumbsUp className="h-12 w-12 text-ed-success opacity-60" />
          <h2 className="editorial-title text-2xl text-[var(--text)]">没有更多图片了！</h2>
          <p className="text-[var(--muted)]">共标注了 <span className="numeric">{totalLabeled}</span> 张图片，试试调整筛选条件</p>
          <div className="flex flex-wrap justify-center gap-3">
            <a
              href={getDanbooruExportUrl('liked')}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] px-5 py-2.5 text-sm font-medium text-[var(--success)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--success-rgb)/0.60)]"
            >
              <IconPackage className="h-3.5 w-3.5" /> 导出喜欢的
            </a>
            <a
              href={getDanbooruExportUrl('liked', undefined, 0)}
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
          <Spinner />
        ) : !image ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <p className="text-sm text-[var(--muted)]">
              {loadError ? `加载失败：${loadError}` : filtersActive ? '当前筛选条件下没有匹配图片' : '没有更多图片了'}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {loadError && <button onClick={loadNext} className="btn btn-primary px-4 py-2 text-sm">重试</button>}
              {filtersActive && <button onClick={resetFilters} className="btn btn-primary px-4 py-2 text-sm">重置筛选条件</button>}
              <button onClick={() => setFocus(false)} className="btn px-4 py-2 text-sm">退出专注 (F)</button>
            </div>
          </div>
        ) : (
        <>
        <div
          {...swipeHandlers}
          className={[
            'editorial-panel relative flex w-full max-w-5xl flex-col overflow-hidden rounded-ed-xl touch-pan-y',
            swipeState.dragging ? 'transition-none' : 'transition duration-300',
            slideDir === 'left' ? '-translate-x-full rotate-[-8deg] opacity-0' : '',
            slideDir === 'right' ? 'translate-x-full rotate-[8deg] opacity-0' : '',
            slideDir === 'up' ? '-translate-y-full opacity-0' : '',
          ].join(' ')}
          style={swipeState.dragging ? { transform: swipeTransform(swipeState.dx, swipeState.dy), opacity: Math.max(0.5, 1 - Math.abs(swipeState.dx) / 400) } : undefined}
        >
          <div className="flex select-none items-center justify-center bg-[rgba(0,0,0,0.15)] p-2">
            {image.is_video ? (
              <video
                key={image.id}
                src={image.video_url || image.preview_url}
                className="max-h-[60vh] max-w-full rounded-ed-md"
                controls
                autoPlay
                loop
                muted
              />
            ) : (
              <img
                key={image.id}
                src={image.preview_url}
                alt={'Danbooru #' + image.id}
                className="max-h-[60vh] max-w-full rounded-ed-md object-contain"
                loading="eager"
                onError={async () => { if (source === 'ai' && image) { await markDanbooruCandidate(image.id).catch(err => { console.error('markDanbooruCandidate on error failed:', err) }); loadNext() } }}
              />
            )}
          </div>

          <div className="hairline" />

          <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--muted)]">
            <div className="flex items-center gap-2">
              <span className="numeric">#{image.id}</span>
              <RatingBadge rating={image.rating} />
              <span>Score: <span className="numeric">{image.score}</span></span>
              {source === 'ai' && image.preference_score != null && (
                <span className={`badge-overlay numeric flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[11px] font-medium leading-none ${
                  image.preference_score >= 0.8 ? 'text-[var(--success)]' :
                  image.preference_score >= 0.5 ? 'text-[var(--warning)]' :
                  'text-[var(--danger)]'
                }`}>
                  <IconBolt className="h-3 w-3" />{(image.preference_score * 100).toFixed(0)}%
                </span>
              )}
              {source === 'ai' && image.aesthetic_score != null && (
                <span className="badge-overlay numeric flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--purple)]">
                  <IconPalette className="h-3 w-3" />{(image.aesthetic_score * 100).toFixed(0)}%
                </span>
              )}
            </div>
            <span>{image.ext}</span>
          </div>

          {image.tag_categories && Object.keys(image.tag_categories).length > 0 && (
            <>
              <div className="hairline" />
              <div className="max-h-[15vh] overflow-y-auto px-4 py-3">
                <TagCategoryDisplay tagCategories={image.tag_categories} />
              </div>
            </>
          )}
        </div>

        <TagInput tags={tags} onTagsChange={setTags} tagInput={tagInput} onTagInputChange={setTagInput} inputRef={tagInputRef} />

        <VerdictButtons onVerdict={handleVerdict} disabled={acting} />

        <div className="text-xs text-[var(--muted)]">
          已标注 <span className="numeric">{totalLabeled}</span> · 剩余 ~<span className="numeric">{remaining.toLocaleString()}</span>
        </div>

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
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--muted)]">
          <span>已标注 <span className="numeric">{totalLabeled}</span></span>
          <button
            onClick={() => setFocus(true)}
            aria-pressed={focus}
            title="专注模式 (F)"
            className="btn rounded-ed-sm px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            专注
          </button>
          <span>剩余 ~<span className="numeric">{remaining.toLocaleString()}</span></span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-ed-surface">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[var(--info)] to-[var(--success)] progress-bar-fill"
            style={{ transform: `scaleX(${Math.min(progress, 100) / 100})` }}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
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

          <span className="text-[rgb(var(--muted-rgb)/0.50)]" aria-hidden="true">|</span>

          <div className="flex items-center gap-1.5" role="group" aria-label="Rating筛选">
            <span className="text-[var(--muted)]">Rating:</span>
            {(['', 'g', 's', 'q', 'e'] as const).map(r => (
              <button
                key={r}
                onClick={() => setRatingFilter(r)}
                aria-pressed={ratingFilter === r}
                className={`rounded-ed-sm px-2 py-1 transition-colors duration-[var(--dur-2)] ${ratingFilter === r ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
              >
                {r === '' ? 'All' : r.toUpperCase()}
              </button>
            ))}
          </div>

          <span className="text-[rgb(var(--muted-rgb)/0.50)]" aria-hidden="true">|</span>

          <div className="flex items-center gap-2">
            <label className="text-[var(--muted)]" htmlFor="review-min-score">{source === 'ai' ? '偏好≥' : 'Score≥'}</label>
            <input
              id="review-min-score"
              type="range"
              min={0}
              max={scoreMax}
              value={minScoreDisplay}
              onChange={e => setMinScoreDisplay(Number(e.currentTarget.value))}
              onMouseUp={commitMinScore}
              onTouchEnd={commitMinScore}
              onKeyUp={commitMinScore}
              onBlur={commitMinScore}
              aria-valuetext={`${minScoreDisplay}${source === 'ai' ? '%' : ''}`}
              className="h-1 w-24 appearance-none rounded-full bg-ed-surface accent-[var(--accent)]"
            />
            <span className="numeric min-w-[3ch] text-[var(--muted)]">{minScoreDisplay}{source === 'ai' ? '%' : ''}</span>
          </div>

          <span className="text-[rgb(var(--muted-rgb)/0.50)]" aria-hidden="true">|</span>

          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="来源">
            <span className="text-[var(--muted)]">来源:</span>
            <button
              onClick={() => switchSource('random')}
              aria-checked={source === 'random'}
              role="radio"
              className={`flex items-center gap-1.5 rounded-ed-sm px-2 py-1 transition-colors duration-[var(--dur-2)] ${source === 'random' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
            >
              <IconShuffle className="h-3.5 w-3.5" /> 随机
            </button>
            <button
              onClick={() => switchSource('ai')}
              aria-checked={source === 'ai'}
              role="radio"
              className={`flex items-center gap-1.5 rounded-ed-sm px-2 py-1 transition-colors duration-[var(--dur-2)] ${source === 'ai' ? 'bg-[var(--purple-soft)] text-[var(--purple)] ring-1 ring-[rgb(var(--purple-rgb)/0.30)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
            >
              <IconBolt className="h-3.5 w-3.5" /> AI推荐
            </button>
          </div>

          {source === 'ai' && (
            <>
              <span className="text-[rgb(var(--muted-rgb)/0.50)]" aria-hidden="true">|</span>
              <div className="flex items-center gap-2">
                <label className="text-[var(--muted)]" htmlFor="review-min-aes">Aes≥</label>
                <input
                  id="review-min-aes"
                  type="range"
                  min={0}
                  max={99}
                  value={minAesDisplay}
                  onChange={e => setMinAesDisplay(Number(e.currentTarget.value))}
                  onMouseUp={commitMinAes}
                  onTouchEnd={commitMinAes}
                  onKeyUp={commitMinAes}
                  onBlur={commitMinAes}
                  aria-valuetext={`${minAesDisplay}%`}
                  className="h-1 w-24 appearance-none rounded-full bg-ed-surface accent-[var(--purple)]"
                />
                <span className="numeric min-w-[3ch] text-[var(--purple)]">{minAesDisplay}%</span>
              </div>
            </>
          )}
        </div>
      </div>

      {candidateError && (
        <div className="w-full max-w-2xl rounded-ed-md border border-[rgb(var(--warning-rgb)/0.30)] bg-[var(--warning-soft)] px-4 py-2 text-sm text-[var(--warning)]">
          {candidateError}
        </div>
      )}

      {loading && !image ? (
        <div className="flex h-[50vh] w-full items-center justify-center"><Spinner /></div>
      ) : !image ? (
        emptyState
      ) : (
      <>
      <div
        {...swipeHandlers}
        className={[
          'relative w-full max-w-2xl overflow-hidden editorial-panel rounded-ed-xl transition duration-300 touch-pan-y',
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
              src={image.video_url || image.preview_url}
              className="max-h-[65vh] max-w-full rounded-ed-md"
              controls
              autoPlay
              loop
              muted
            />
          ) : (
            <img
              key={image.id}
              src={image.preview_url}
              alt={'Danbooru #' + image.id}
              className="max-h-[65vh] max-w-full rounded-ed-md object-contain"
              loading="eager"
              onError={async () => { if (source === 'ai' && image) { await markDanbooruCandidate(image.id).catch(err => { console.error('markDanbooruCandidate on error failed:', err) }); loadNext() } }}
            />
          )}
        </div>

        <div className="hairline" />

        <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--muted)]">
          <div className="flex items-center gap-2">
            <span className="numeric">#{image.id}</span>
            <RatingBadge rating={image.rating} />
            <span>Score: <span className="numeric">{image.score}</span></span>
            {source === 'ai' && image.preference_score != null && (
              <span className={`badge-overlay numeric flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[11px] font-medium leading-none ${
                image.preference_score >= 0.8 ? 'text-[var(--success)]' :
                image.preference_score >= 0.5 ? 'text-[var(--warning)]' :
                'text-[var(--danger)]'
              }`}>
                <IconBolt className="h-3 w-3" />{(image.preference_score * 100).toFixed(0)}%
              </span>
            )}
            {source === 'ai' && image.aesthetic_score != null && (
              <span className="badge-overlay numeric flex items-center gap-1 rounded-ed-sm px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--purple)]">
                <IconPalette className="h-3 w-3" />{(image.aesthetic_score * 100).toFixed(0)}%
              </span>
            )}
          </div>
          <span>{image.ext}</span>
        </div>

        {image.tag_categories && Object.keys(image.tag_categories).length > 0 && (
          <>
            <div className="hairline" />
            <div className="px-4 py-3">
              <TagCategoryDisplay tagCategories={image.tag_categories} />
            </div>
          </>
        )}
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
