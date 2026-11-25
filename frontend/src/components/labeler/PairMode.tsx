import { useState, useEffect, useCallback, useRef } from 'react'
import { fetchPairNext, submitPairVerdict, undoLastPair } from '../../api'
import { delay } from '../../utils'
import type { LabelerImage } from '../../types'
import Spinner from '../Spinner'
import { useToast } from '../../hooks/useToast'
import { IconAlertTriangle } from '../icons'

type Pair = { a: LabelerImage; b: LabelerImage }

/**
 * Pairwise comparison mode: shows two images side by side, user clicks the
 * one they prefer. Each click is one Bradley-Terry training pair.
 * Keyboard: ← pick left, → pick right, U undo.
 */
export default function PairMode() {
  const { toast } = useToast()
  const [pair, setPair] = useState<Pair | null>(null)
  const [totalPairs, setTotalPairs] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  const [picked, setPicked] = useState<'a' | 'b' | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const actingRef = useRef(false)

  const loadNext = useCallback(async () => {
    setLoading(true)
    setPicked(null)
    try {
      const res = await fetchPairNext()
      setPair(res.pair)
      setTotalPairs(res.total_pairs)
      setDetail(res.detail ?? null)
      setError(null)
    } catch (e) {
      console.error('pair loadNext failed:', e)
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadNext() }, [loadNext])

  const handlePick = useCallback(async (side: 'a' | 'b') => {
    if (!pair || actingRef.current) return
    actingRef.current = true
    setActing(true)
    setPicked(side)
    const winner = side === 'a' ? pair.a : pair.b
    const loser = side === 'a' ? pair.b : pair.a
    try {
      await Promise.all([
        submitPairVerdict(winner.id, loser.id),
        delay(200),
      ])
      setTotalPairs(t => t + 1)
      await loadNext()
    } catch (e) {
      console.error('pair verdict failed:', e)
      toast('提交失败，请重试', 'error')
      setPicked(null)
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }, [pair, loadNext, toast])

  const handleUndo = useCallback(async () => {
    try {
      const res = await undoLastPair()
      if (res.deleted) {
        setTotalPairs(t => Math.max(0, t - 1))
        toast('已撤销上一次选择', 'success')
      }
    } catch {
      toast('撤销失败', 'error')
    }
  }, [toast])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'ArrowLeft') { e.preventDefault(); handlePick('a') }
      else if (e.key === 'ArrowRight') { e.preventDefault(); handlePick('b') }
      else if (e.key === 'u' || e.key === 'U') { e.preventDefault(); handleUndo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handlePick, handleUndo])

  return (
    <div>
      <div className="mb-4 flex items-center justify-between text-sm text-[var(--muted)]">
        <span>已积累对比 <span className="numeric font-semibold text-[var(--text)]">{totalPairs}</span> 对</span>
        <span className="text-xs">← 选左边 · → 选右边 · U 撤销</span>
      </div>

      {loading && !pair ? (
        <div className="flex justify-center py-20"><Spinner /></div>
      ) : error && !pair ? (
        <div className="editorial-panel flex flex-col items-center gap-4 rounded-ed-xl p-10 text-center">
          <IconAlertTriangle className="h-10 w-10 text-[var(--danger)] opacity-60" />
          <p className="text-sm text-[var(--muted)]">{error}</p>
          <button onClick={() => loadNext()} className="btn btn-primary px-4 py-2 text-sm">重试</button>
        </div>
      ) : !pair ? (
        <div className="editorial-panel rounded-ed-xl p-10 text-center text-[var(--muted)]">
          {detail === 'no active vision model'
            ? '没有激活的视觉模型，无法选图。先去打分。'
            : detail === 'not enough scored candidates'
              ? '已打分的候选图不足。先跑 score_crawler 积累分数。'
              : '暂无可对比的图。'}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {(['a', 'b'] as const).map(side => {
            const img = pair[side]
            const isPicked = picked === side
            const isLoser = picked !== null && picked !== side
            return (
              <button
                key={img.id}
                type="button"
                disabled={acting}
                onClick={() => handlePick(side)}
                aria-label={`选择${side === 'a' ? '左' : '右'}边更喜欢：${img.source} #${img.source_id}`}
                className={`group relative overflow-hidden rounded-ed-lg border-2 bg-ed-surface transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isPicked
                    ? 'border-[var(--success)] ring-2 ring-[rgb(var(--success-rgb)/0.40)]'
                    : isLoser
                      ? 'border-[var(--line)] opacity-40'
                      : 'border-[var(--line)] hover:border-[var(--line-strong)]'
                }`}
              >
                <img
                  src={img.thumb_url}
                  alt={`${img.source} #${img.source_id}`}
                  className="aspect-square w-full object-contain"
                  loading="lazy"
                />
                <div className="absolute bottom-0 left-0 right-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-2 py-1 text-[11px] text-white/90">
                  <span>{img.source} #{img.source_id}</span>
                  {img.vision_score != null && (
                    <span className="numeric text-white/70">{img.vision_score.toFixed(3)}</span>
                  )}
                </div>
                {isPicked && (
                  <div className="absolute inset-0 flex items-center justify-center bg-[rgb(var(--success-rgb)/0.20)]">
                    <span className="rounded-full bg-[var(--success)] px-3 py-1 text-sm font-bold text-white shadow">✓ 更喜欢</span>
                  </div>
                )}
              </button>
            )
          })}
        </div>
      )}

      <p className="mt-4 text-center text-xs text-[var(--muted)]">
        点你更喜欢的那张。每次点击都是一条排序训练数据（Bradley-Terry），攒够后跑 train_ranking.py。
      </p>
    </div>
  )
}
