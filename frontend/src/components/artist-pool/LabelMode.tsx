import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchArtistLabelerNext,
  fetchArtistCandidateNext,
  artistLabelImage,
  artistUnlabelImage,
  getArtistExportUrl,
  type ArtistPoolImage,
} from '../../api'
import Spinner from '../Spinner'
import VerdictButtons from '../labeler-shared/VerdictButtons'
import { RatingBadge } from '../danbooru-labeler/shared'
import { useToast } from '../../hooks/useToast'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { delay } from '../../utils'
import { IconUndo } from '../icons'

type Source = 'random' | 'uncertain' | 'high' | 'low' | 'ai'

const SOURCE_OPTIONS: { key: Source; label: string; hint: string }[] = [
  { key: 'random', label: '随机', hint: '从未标注池随机抽' },
  { key: 'uncertain', label: '难例', hint: '模型分最接近 0.5 的优先（80%）+ 随机（20%）' },
  { key: 'high', label: '高分', hint: '按模型分从高到低' },
  { key: 'low', label: '低分', hint: '按模型分从低到高' },
  { key: 'ai', label: 'AI 预筛', hint: '只从已打分队列里按最高分优先' },
]

export default function LabelMode({ active = true }: { active?: boolean }) {
  const { toast } = useToast()
  const [image, setImage] = useState<ArtistPoolImage | null>(null)
  const [remaining, setRemaining] = useState(0)
  const [totalLabeled, setTotalLabeled] = useState(0)
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const [source, setSource] = useState<Source>('random')
  const [artistFilter, setArtistFilter] = useState('')
  const [minScore, setMinScore] = useState(0)
  const [lastAction, setLastAction] = useState<{ imageId: number; verdict: string } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [focus, setFocus] = useState(false)
  const focusTrapRef = useFocusTrap(focus)

  // Focus mode toggling comes from the global F key (App.tsx dispatches
  // `booru-focus-toggle` when the artists view is active). The listener lives
  // in the keyboard effect below so it shares the `active` guard.

  const loadNext = useCallback(async () => {
    setLoading(true)
    try {
      const res = source === 'ai'
        ? await fetchArtistCandidateNext({
            artist: artistFilter || undefined,
            min_score: minScore > 0 ? minScore / 100 : undefined,
          })
        : await fetchArtistLabelerNext({
            artist: artistFilter || undefined,
            strategy: source,
          })
      setImage(res.image)
      setRemaining(res.remaining)
      // Defensive: older/alternative endpoints may omit the field; never
      // overwrite the counter with undefined.
      if (res.total_labeled != null) setTotalLabeled(res.total_labeled)
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [source, artistFilter, minScore])

  useEffect(() => { loadNext() }, [loadNext])

  const handleVerdict = useCallback(async (verdict: string) => {
    if (!image || actingRef.current) return
    actingRef.current = true
    setActing(true)
    try {
      await Promise.all([
        artistLabelImage(image.id, verdict).then(() => {
          // Only arm undo AFTER the POST succeeded — a failed submit must
          // not leave a stale undo target behind.
          setLastAction({ imageId: image.id, verdict })
          return loadNext()
        }),
        delay(250),
      ])
    } catch {
      toast('操作失败，请重试', 'error')
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }, [image, loadNext, toast])

  const handleUndo = useCallback(async () => {
    if (!lastAction) return
    try {
      await artistUnlabelImage(lastAction.imageId)
      setLastAction(null)
      toast('已撤销', 'success')
      await loadNext()
    } catch {
      toast('撤销失败', 'error')
    }
  }, [lastAction, loadNext, toast])

  // keyboard shortcuts: ← dislike, ↓/Space skip, → like, U / Ctrl+Z undo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Mounted-but-hidden tabs must never react to keys (the parent keeps
      // this component alive under `hidden` to preserve its state).
      if (!active) return
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      // Ctrl/Cmd+Z must be checked BEFORE the modifier bail-out, otherwise
      // the branch is unreachable dead code.
      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleUndo(); return }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      // While the focus overlay is open it owns the keyboard: F exits (the
      // app-level F handler is blocked by App.tsx's modal-dialog guard).
      if (focus && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); setFocus(false); return }
      if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') { e.preventDefault(); handleVerdict('liked') }
      else if (e.key === 'ArrowLeft' || e.key === 'h' || e.key === 'H') { e.preventDefault(); handleVerdict('disliked') }
      else if (e.key === 'ArrowDown' || e.key === ' ') { e.preventDefault(); handleVerdict('skipped') }
      else if (e.key === 'u' || e.key === 'U') { e.preventDefault(); handleUndo() }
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

  // Focus mode: fullscreen overlay with just the card + verdict buttons.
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
          className="press absolute right-4 top-4 z-10 flex items-center gap-1.5 rounded-ed-sm border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs text-[var(--accent)]"
        >
          ✦ 专注中 · 退出
        </button>

        {loading ? (
          <Spinner />
        ) : !image ? (
          <div className="flex flex-col items-center gap-2 text-[var(--muted)]">
            <p className="text-sm">没有待标注的图了</p>
            <p className="text-xs">等 agent 喂图，或退出专注换策略 (F)</p>
          </div>
        ) : (
          <div className="editorial-panel relative flex w-full max-w-5xl flex-col overflow-hidden rounded-ed-xl">
            <div className="relative flex select-none items-center justify-center bg-[rgba(0,0,0,0.15)] p-2">
              {image.is_video ? (
                <video key={image.id} src={image.file_url} className="max-h-[62vh] max-w-full rounded-ed-md" controls autoPlay muted />
              ) : (
                <img key={image.id} src={image.file_url} alt={image.artist} className="max-h-[62vh] max-w-full rounded-ed-md object-contain" loading="eager" />
              )}
              {image.model_score !== undefined && (
                <span className="numeric absolute right-3 top-3 rounded-ed-sm border border-[var(--line)] bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
                  {(image.model_score * 100).toFixed(0)}%{image.score_model ? ` · ${image.score_model}` : ''}
                </span>
              )}
            </div>

            <div className="hairline" />

            <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--muted)]">
              <div className="flex items-center gap-2">
                <span className="font-medium text-[var(--text)]">{image.artist || '(无画师)'}</span>
                {image.rating && <RatingBadge rating={image.rating} />}
                {image.score != null && <span className="numeric">score {image.score}</span>}
                <span>{image.width}×{image.height}</span>
              </div>
              {image.url && (
                <a href={image.url} target="_blank" rel="noreferrer" className="text-[var(--info)] hover:underline">原帖 ↗</a>
              )}
            </div>
          </div>
        )}

        <VerdictButtons onVerdict={handleVerdict} disabled={acting || !image} showTagHint={false} />

        <div className="text-xs text-[var(--muted)]">
          已标注 <span className="numeric">{totalLabeled}</span> · 剩余 ~<span className="numeric">{remaining.toLocaleString()}</span>
        </div>

        {lastAction && (
          <button onClick={handleUndo} className="press inline-flex items-center gap-1 text-xs text-[var(--info)] hover:text-[var(--text)]">
            <IconUndo className="h-3 w-3" /> 撤销上一个
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl">
      {/* Controls */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={source}
          onChange={e => setSource(e.target.value as Source)}
          className="rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)]"
          title={SOURCE_OPTIONS.find(o => o.key === source)?.hint}
        >
          {SOURCE_OPTIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>

        <input
          value={artistFilter}
          onChange={e => setArtistFilter(e.target.value)}
          placeholder="只看该画师 (留空=全部)"
          className="w-44 rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)] placeholder:text-[var(--muted)]"
        />

        {source === 'ai' && (
          <label className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            最低分
            <input
              type="number" min={0} max={100} value={minScore}
              onChange={e => setMinScore(Number(e.target.value) || 0)}
              className="numeric w-16 rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-1.5 py-1 text-sm text-[var(--text)]"
            />
            %
          </label>
        )}

        <span className="micro-label ml-auto text-[var(--muted)]">
          待标 <span className="numeric">{remaining}</span> · 已标 <span className="numeric">{totalLabeled}</span>
        </span>

        <button
          onClick={handleUndo}
          disabled={!lastAction}
          className="press flex items-center gap-1 rounded-ed-sm border border-[var(--line)] bg-ed-surface px-2 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-40"
          title="撤销上一次标注 (U)"
        >
          <IconUndo className="h-3.5 w-3.5" /> 撤销
        </button>

        <button
          onClick={() => setFocus(true)}
          aria-pressed={focus}
          title="专注模式 (F)"
          className="press rounded-ed-sm border border-[var(--line)] bg-ed-surface px-2 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)]"
        >
          专注
        </button>

        <a
          href={getArtistExportUrl('liked')}
          className="press rounded-ed-sm border border-[var(--line)] bg-ed-surface px-2 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)]"
          title="导出喜欢的图为 zip"
        >
          导出喜欢
        </a>
      </div>

      {/* Card */}
      {loading ? (
        <div className="flex h-96 items-center justify-center"><Spinner /></div>
      ) : loadError ? (
        <div className="rounded-ed-md border border-[rgb(var(--danger-rgb)/0.40)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">{loadError}</div>
      ) : !image ? (
        <div className="flex h-96 flex-col items-center justify-center gap-2 text-[var(--muted)]">
          <p className="text-sm">没有待标注的图了</p>
          <p className="text-xs">等 agent 喂图，或切其他策略/画师</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-ed-md border border-[var(--line)] bg-ed-surface">
          <div className="relative flex items-center justify-center bg-black/20" style={{ minHeight: 320 }}>
            {image.is_video ? (
              <video src={image.file_url} controls className="max-h-[70vh] w-full object-contain" />
            ) : (
              <img src={image.file_url} alt={image.artist} className="max-h-[70vh] w-full object-contain" />
            )}
            {image.model_score !== undefined && (
              <span className="numeric absolute right-2 top-2 rounded-ed-sm border border-[var(--line)] bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
                {(image.model_score * 100).toFixed(0)}%{image.score_model ? ` · ${image.score_model}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)]">
            <span className="font-medium text-[var(--text)]">{image.artist || '(无画师)'}</span>
            {image.rating && <RatingBadge rating={image.rating} />}
            {image.score != null && <span className="numeric">score {image.score}</span>}
            <span>{image.width}×{image.height}</span>
            {image.post_created_at && <span>发布 {image.post_created_at.slice(0, 10)}</span>}
            {image.url && (
              <a href={image.url} target="_blank" rel="noreferrer" className="ml-auto text-[var(--info)] hover:underline">
                原帖 ↗
              </a>
            )}
          </div>

          <div className="border-t border-[var(--line)] p-4">
            <VerdictButtons onVerdict={handleVerdict} disabled={acting} showTagHint={false} />
          </div>
        </div>
      )}
    </div>
  )
}
