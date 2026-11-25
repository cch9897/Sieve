import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchArtistLabelerStats,
  fetchArtistWatchlist,
  fetchVisionModels,
  startArtistScoring,
  fetchArtistScoreStatus,
  fetchArtistScoreDistribution,
  stopArtistScoring,
  type ArtistLabelerStats,
} from '../../api'
import Spinner from '../Spinner'
import { useToast } from '../../hooks/useToast'

export default function StatsMode() {
  const { toast } = useToast()
  const [stats, setStats] = useState<ArtistLabelerStats | null>(null)
  const [artistsTotal, setArtistsTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)

  // --- AI pre-scoring card ---
  const [models, setModels] = useState<Record<string, { model_name: string; cv_auc: number; is_active: boolean }>>({})
  const [scoreModel, setScoreModel] = useState<string>('')
  const [scoreRunning, setScoreRunning] = useState(false)
  const [scoreLog, setScoreLog] = useState('')
  const [dist, setDist] = useState<{ scored: number; total: number; pending: number; buckets: Record<string, number> } | null>(null)
  const pollRef = useRef<number | null>(null)
  const distSeqRef = useRef(0)

  const refreshDist = useCallback(async (mn?: string) => {
    // Sequence guard: polling + model switches can overlap; only the newest
    // request may write state.
    const seq = ++distSeqRef.current
    try {
      const d = await fetchArtistScoreDistribution(mn || scoreModel || undefined)
      if (seq !== distSeqRef.current) return
      setDist({ scored: d.scored, total: d.total_images, pending: d.pending_scored, buckets: d.distribution })
    } catch { /* pool may be empty */ }
  }, [scoreModel])

  const loadStats = useCallback(() => {
    setError(null)
    Promise.all([fetchArtistLabelerStats(), fetchArtistWatchlist()])
      .then(([s, a]) => {
        setStats(s)
        setArtistsTotal(a.total)
      })
      .catch(e => setError(e instanceof Error ? e.message : '加载失败'))
  }, [])

  useEffect(() => {
    loadStats()

    fetchVisionModels()
      .then(d => {
        setModels(d.models)
        if (d.active_model) {
          setScoreModel(d.active_model)
          refreshDist(d.active_model)
        }
      })
      .catch(() => setModels({}))
    fetchArtistScoreStatus()
      .then(s => setScoreRunning(s.running))
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (scoreModel) refreshDist(scoreModel)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreModel])

  // poll while scoring runs
  useEffect(() => {
    if (!scoreRunning) {
      if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null }
      return
    }
    const tick = async () => {
      try {
        const s = await fetchArtistScoreStatus()
        setScoreLog(s.log)
        refreshDist()
        if (!s.running) {
          setScoreRunning(false)
          toast(s.exit_code === 0 ? '预评分完成' : `预评分结束 (exit ${s.exit_code ?? '未知'})`, s.exit_code === 0 ? 'success' : 'error')
        }
      } catch { /* transient */ }
    }
    pollRef.current = window.setInterval(tick, 3000)
    return () => { if (pollRef.current) window.clearInterval(pollRef.current) }
  }, [scoreRunning, toast, refreshDist])

  const handleScoreStart = async () => {
    try {
      const r = await startArtistScoring(scoreModel || undefined)
      if (r.status === 'started' || r.status === 'already_running') {
        setScoreRunning(true)
        toast(`预评分已启动 (${r.model ?? 'default'})`, 'success')
      } else {
        toast(r.error ?? '启动失败', 'error')
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动失败', 'error')
    }
  }

  const handleScoreStop = async () => {
    try {
      await stopArtistScoring()
      setScoreRunning(false)
      toast('已停止', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : '停止失败', 'error')
    }
  }

  if (error) {
    return (
      <div className="rounded-ed-md border border-[rgb(var(--danger-rgb)/0.40)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">
        {error}
        <div className="mt-3">
          <button onClick={loadStats} className="btn btn-primary px-4 py-1.5 text-xs">重试</button>
        </div>
      </div>
    )
  }
  if (!stats) {
    return <div className="flex h-48 items-center justify-center"><Spinner /></div>
  }

  const labeled = stats.liked + stats.disliked + stats.skipped
  // Same definition as the labeler/danbooru stats pages: skips must not drag
  // the like rate down.
  const likeDenom = stats.liked + stats.disliked
  const likeRate = likeDenom > 0 ? (stats.liked / likeDenom) * 100 : 0
  const coverage = stats.total_images > 0 ? (labeled / stats.total_images) * 100 : 0

  const cards = [
    { label: '池内图片', value: stats.total_images },
    { label: '监控画师', value: artistsTotal },
    { label: '有图画师', value: stats.artists_with_images },
    { label: '已标注', value: labeled },
    { label: '待标注', value: stats.unlabeled },
    { label: '喜欢', value: stats.liked, accent: 'text-[var(--success)]' },
    { label: '不喜欢', value: stats.disliked, accent: 'text-[var(--danger)]' },
    { label: '跳过', value: stats.skipped, accent: 'text-[var(--muted)]' },
  ]

  return (
    <div className="mx-auto max-w-5xl">
      {/* AI pre-scoring control card */}
      <div className="mb-4 rounded-ed-md border border-[var(--line)] bg-ed-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1.5 text-sm font-medium text-[var(--text)]">
            <span className="relative flex h-2 w-2">
              {scoreRunning && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-75" />}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${scoreRunning ? 'bg-[var(--accent)]' : 'bg-[var(--muted)] opacity-40'}`} />
            </span>
            AI 预评分
          </span>

          <select
            value={scoreModel}
            onChange={e => setScoreModel(e.target.value)}
            disabled={scoreRunning}
            className="min-w-0 max-w-full rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1 text-xs text-[var(--text)] disabled:opacity-50 sm:max-w-[260px]"
          >
            {Object.entries(models).map(([key, m]) => (
              <option key={key} value={key}>
                {m.model_name} (AUC {(m.cv_auc ?? 0).toFixed(3)}){m.is_active ? ' ★' : ''}
              </option>
            ))}
            {Object.keys(models).length === 0 && <option value="">(加载中…)</option>}
          </select>

          {scoreRunning ? (
            <button
              onClick={handleScoreStop}
              className="press rounded-full border border-[rgb(var(--danger-rgb)/0.6)] bg-[var(--danger-soft)] px-3.5 py-1 text-xs font-medium text-[var(--danger)]"
            >
              停止评分
            </button>
          ) : (
            <button
              onClick={handleScoreStart}
              disabled={!scoreModel}
              className="press rounded-full border border-[rgb(var(--accent-rgb)/0.50)] bg-[var(--accent-soft)] px-3.5 py-1 text-xs font-medium text-[var(--accent)] disabled:opacity-40"
            >
              开始评分
            </button>
          )}

          <span className="ml-auto text-xs text-[var(--muted)]">
            {dist && (
              <>
                已打 <span className="numeric">{dist.scored}</span>/<span className="numeric">{dist.total}</span>
                {dist.pending > 0 && <> · 待筛 <span className="numeric">{dist.pending}</span></>}
                {' · '}
              </>
            )}
            {scoreRunning ? '运行中' : '打完去「打标」用 AI 预筛/难例/高分/低分'}
          </span>
        </div>

        {dist && dist.scored > 0 && (
          <div className="mt-3 flex items-end gap-1">
            {['<50%', '50-60%', '60-70%', '70-80%', '80-90%', '90-100%'].map(k => {
              const v = dist.buckets[k] ?? 0
              const maxV = Math.max(...Object.values(dist.buckets), 1)
              const pct = (v / maxV) * 100
              return (
                <div key={k} className="flex flex-1 flex-col items-center gap-0.5" title={`${k}: ${v}`} role="img" aria-label={`${k}: ${v} 张`}>
                  <span className="numeric min-h-[14px] text-[9px] text-[var(--muted)]">{v > 0 ? v : ''}</span>
                  <div
                    className={`w-full rounded-sm ${k === '90-100%' || k === '80-90%' ? 'bg-[rgb(var(--success-rgb)/0.70)]' : k === '<50%' ? 'bg-[rgb(var(--muted-rgb)/0.40)]' : 'bg-[rgb(var(--accent-rgb)/0.50)]'}`}
                    style={{ height: `${Math.max(3, pct * 0.68)}px` }}
                  />
                  <span className="text-[9px] text-[var(--muted)]">{k}</span>
                </div>
              )
            })}
          </div>
        )}

        {scoreRunning && scoreLog && (
          <pre className="mt-2 max-h-24 overflow-auto rounded-ed-sm bg-[var(--bg-soft)] p-2 font-mono text-[10px] leading-tight text-[var(--muted)]">
            {scoreLog}
          </pre>
        )}
      </div>

      {/* pool stats cards */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cards.map(c => (
          <div key={c.label} className="rounded-ed-md border border-[var(--line)] bg-ed-surface p-3">
            <div className="micro-label text-[var(--muted)]">{c.label}</div>
            <div className={`numeric mt-1 text-2xl font-semibold ${c.accent ?? 'text-[var(--text)]'}`}>{c.value}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 space-y-3 rounded-ed-md border border-[var(--line)] bg-ed-surface p-4">
        <div>
          <div className="micro-label mb-1 flex justify-between text-[var(--muted)]">
            <span>标注覆盖率</span>
            <span className="numeric">{coverage.toFixed(1)}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-soft)]">
            <div className="h-full bg-[var(--accent)]" style={{ width: `${coverage}%` }} />
          </div>
        </div>
        <div>
          <div className="micro-label mb-1 flex justify-between text-[var(--muted)]">
            <span>喜欢率 · liked / (liked + disliked)</span>
            <span className="numeric">{likeRate.toFixed(1)}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-soft)]">
            <div className="h-full bg-[var(--success)]" style={{ width: `${likeRate}%` }} />
          </div>
          <div className="numeric mt-1 text-[10px] text-[var(--muted)]">{stats.liked.toLocaleString()} / {likeDenom.toLocaleString()}（跳过不计入）</div>
        </div>
      </div>
    </div>
  )
}
