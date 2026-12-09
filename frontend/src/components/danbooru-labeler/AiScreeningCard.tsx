import { useState, useEffect, useRef } from 'react'
import Spinner from '../Spinner'
import {
  fetchDanbooruCandidatesStats,
  fetchPrefetchStatus,
  fetchRescoreStatus,
  startPrefetch,
  stopPrefetch,
  clearDanbooruCandidates,
  fetchVisionModels,
  setActiveModel,
  startCandidatesRescore,
  type DanbooruCandidatesStats,
  type PrefetchMode,
} from '../../api'
import { getRatingMeta } from './shared'
import { IconBolt, IconEye, IconTag, IconTrash } from '../icons'
import GpuSettingsPanel from './GpuSettingsPanel'
import { useToast } from '../../hooks/useToast'
import ScoreHistogram from './ScoreHistogram'

export default function AiScreeningCard() {
  const [stats, setStats] = useState<DanbooruCandidatesStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [prefetchRunning, setPrefetchRunning] = useState(false)
  const [prefetchLoading, setPrefetchLoading] = useState(false)
  const [prefetchMsg, setPrefetchMsg] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [prefetchMode, setPrefetchMode] = useState<PrefetchMode>('tag+vision')
  const [prefetchThreshold, setPrefetchThreshold] = useState(55)
  const [rescoreRunning, setRescoreRunning] = useState(false)
  const [rescoreLog, setRescoreLog] = useState('')
  const { toast } = useToast()
  const prevPrefetchRunning = useRef(prefetchRunning)
  const prevRescoreRunning = useRef(rescoreRunning)

  useEffect(() => {
    Promise.all([
      fetchDanbooruCandidatesStats().then(setStats).catch(() => {}),
      fetchPrefetchStatus().then(s => setPrefetchRunning(s.running)).catch(() => {}),
      fetchRescoreStatus().then(s => setRescoreRunning(s.running)).catch(() => {}),
    ]).finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    if (prevPrefetchRunning.current && !prefetchRunning) {
      toast('预筛选完成', 'success')
    }
    prevPrefetchRunning.current = prefetchRunning
  }, [prefetchRunning, toast])

  useEffect(() => {
    if (prevRescoreRunning.current && !rescoreRunning) {
      toast('重评分完成', 'success')
    }
    prevRescoreRunning.current = rescoreRunning
  }, [rescoreRunning, toast])

  useEffect(() => {
    if (!prefetchRunning) return
    const id = setInterval(() => {
      fetchPrefetchStatus().then(s => setPrefetchRunning(s.running)).catch(() => {})
      fetchDanbooruCandidatesStats().then(setStats).catch(() => {})
    }, 8000)
    return () => clearInterval(id)
  }, [prefetchRunning])

  useEffect(() => {
    if (!rescoreRunning) return
    const id = setInterval(async () => {
      try {
        const s = await fetchRescoreStatus()
        setRescoreLog(s.log || '')
        if (!s.running) {
          setRescoreRunning(false)
          fetchDanbooruCandidatesStats().then(setStats).catch(() => {})
        }
      } catch { /* ignore */ }
    }, 3000)
    return () => clearInterval(id)
  }, [rescoreRunning])

  const handleToggle = async () => {
    setPrefetchLoading(true)
    setPrefetchMsg(null)
    try {
      if (prefetchRunning) {
        const res = await stopPrefetch()
        setPrefetchRunning(res.running)
      } else {
        let activeModel: string | undefined
        try {
          const models = await fetchVisionModels()
          activeModel = models.active_model || undefined
        } catch { /* fallback to server default */ }
        const res = await startPrefetch(prefetchMode, prefetchThreshold / 100, activeModel)
        setPrefetchRunning(res.running)
        if (res.running) {
          // Surface the model the backend ACTUALLY launched with.
          toast(`预筛选已启动 (${res.model ?? activeModel ?? 'default'})`, 'success')
        }
        if (!res.running && res.message) {
          setPrefetchMsg(res.message)
          setTimeout(() => setPrefetchMsg(null), 4000)
        }
      }
    } catch {
      toast('预筛选操作失败，请重试', 'error')
    }
    setPrefetchLoading(false)
  }

  const prefetchControls = (
    <div className="flex flex-wrap items-center gap-2">
      {!prefetchRunning && (
        <div className="flex rounded-full border border-[var(--line)] bg-[var(--surface)] text-[11px]" role="radiogroup" aria-label="预筛选模式">
          <button
            onClick={() => setPrefetchMode('tag+vision')}
            aria-checked={prefetchMode === 'tag+vision'}
            role="radio"
            className={`rounded-l-full px-2.5 py-1 transition-colors duration-[var(--dur-2)] ${
              prefetchMode === 'tag+vision'
                ? 'bg-ed-purple-soft text-ed-purple'
                : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >Tag+Vision</button>
          <button
            onClick={() => setPrefetchMode('vision-only')}
            aria-checked={prefetchMode === 'vision-only'}
            role="radio"
            className={`rounded-r-full px-2.5 py-1 transition-colors duration-[var(--dur-2)] ${
              prefetchMode === 'vision-only'
                ? 'bg-ed-info-soft text-ed-info'
                : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >Vision Only</button>
        </div>
      )}
      {!prefetchRunning && (
        <div className="flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5">
          <label className="text-[10px] text-[var(--muted)]" htmlFor="prefetch-threshold">阈值</label>
          <input
            id="prefetch-threshold"
            type="number"
            min={0} max={100} step={5}
            value={prefetchThreshold}
            onChange={e => setPrefetchThreshold(Math.max(0, Math.min(100, Number(e.target.value))))}
            className="numeric w-10 bg-transparent text-center text-[11px] text-ed-purple outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <span className="text-[10px] text-[var(--muted)]">%</span>
        </div>
      )}
      {prefetchRunning && (
        <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
          {prefetchMode === 'vision-only'
            ? <span className="inline-flex items-center gap-1"><IconEye className="h-3.5 w-3.5" />Vision Only</span>
            : <span className="inline-flex items-center gap-1"><IconTag className="h-3.5 w-3.5" />Tag+Vision</span>}
        </span>
      )}
      <button
        onClick={handleToggle}
        disabled={prefetchLoading}
        className={`
          press flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium
          transition-all duration-[var(--dur-2)] disabled:opacity-50
          ${prefetchRunning
            ? 'border border-ed-danger bg-ed-danger-soft text-ed-danger hover:brightness-110'
            : 'border border-ed-purple bg-ed-purple-soft text-ed-purple hover:brightness-110'
          }
        `}
        aria-pressed={prefetchRunning}
      >
        {prefetchLoading ? (
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
        ) : prefetchRunning ? (
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ed-danger opacity-75" aria-hidden="true" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-ed-danger" aria-hidden="true" />
          </span>
        ) : (
          <span className="h-2 w-2 rounded-full bg-ed-purple" aria-hidden="true" />
        )}
        {prefetchRunning ? '停止预筛选' : '开始预筛选'}
      </button>
    </div>
  )

  if (loading) {
    return (
      <div className="editorial-panel rounded-ed-xl p-5">
        <div className="flex h-20 items-center justify-center">
          <Spinner size="sm" />
        </div>
      </div>
    )
  }

  if (!stats || stats.total === 0) {
    return (
      <div className="editorial-panel rounded-ed-xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm text-[var(--text)]">
            <IconBolt className="h-3.5 w-3.5" /> AI 预筛选
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {prefetchControls}
          </div>
        </div>
        <p className="text-xs text-[var(--muted)]">
          {prefetchRunning ? '预筛选正在运行中，候选图片即将出现…' : '尚未运行预筛选，或候选列表为空。'}
        </p>
        {prefetchMsg && (
          <div className="mt-2 text-xs text-ed-warning">{prefetchMsg}</div>
        )}
        <GpuSettingsPanel prefetchRunning={prefetchRunning} />
      </div>
    )
  }

  const scoreBuckets = Object.entries(stats.score_distribution).sort((a, b) => {
    const order = ['90-100%', '80-90%', '70-80%', '60-70%', '50-60%', '<50%']
    return order.indexOf(a[0]) - order.indexOf(b[0])
  })
  const maxBucket = Math.max(...scoreBuckets.map(([, v]) => v), 1)

  const bucketColors: Record<string, string> = {
    '90-100%': 'color-mix(in srgb, var(--success) 80%, transparent)',
    '80-90%': 'color-mix(in srgb, var(--success) 60%, transparent)',
    '70-80%': 'color-mix(in srgb, var(--info) 70%, transparent)',
    '60-70%': 'color-mix(in srgb, var(--warning) 60%, transparent)',
    '50-60%': 'color-mix(in srgb, var(--warning) 40%, transparent)',
    '<50%': 'color-mix(in srgb, var(--danger) 50%, transparent)',
  }

  return (
    <div className="editorial-panel rounded-ed-xl border-ed-purple p-5">
      {/* Two-row toolbar: title + model selector on top, actions below — a
          single row overflows on narrow desktop / tablet / phone widths. */}
      <div className="mb-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-sm text-[var(--text)]">
            <IconBolt className="h-3.5 w-3.5" /> AI 预筛选进度
          </div>
          {stats.vision_models && Object.keys(stats.vision_models).length > 0 && (
            <div className="relative min-w-0 max-w-full sm:max-w-[260px]">
              <select
                className="w-full appearance-none truncate rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] py-1 pl-2 pr-7 text-[11px] text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                aria-label="视觉模型"
                value={stats.active_model || ''}
                onChange={async (e) => {
                  try {
                    await setActiveModel(e.target.value)
                    const updated = await fetchDanbooruCandidatesStats()
                    setStats(updated)
                  } catch {
                    toast('切换模型失败，请重试', 'error')
                  }
                }}
              >
                {Object.entries(stats.vision_models).map(([key, info]) => (
                  <option key={key} value={key}>
                    {key} — {info.model_class} (AUC: {info.cv_auc ? (info.cv_auc * 100).toFixed(1) : 'N/A'}%)
                  </option>
                ))}
              </select>
              <svg className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--muted)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
              </svg>
            </div>
          )}
          {stats.model_loaded && (
            <span className="badge-overlay numeric rounded-ed-sm border border-ed-purple px-2 py-0.5 text-xs text-ed-purple">
              XGB AUC {(stats.model_auc * 100).toFixed(1)}%
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {prefetchControls}
          <button
            onClick={async () => {
              if (!confirm(`确定清空全部 ${stats.total.toLocaleString()} 条候选记录？扫描位置也会重置。`)) return
              setClearing(true)
              try {
                await clearDanbooruCandidates()
                setStats(await fetchDanbooruCandidatesStats())
              } catch {
                toast('清空失败，请重试', 'error')
              }
              setClearing(false)
            }}
            disabled={clearing || prefetchRunning}
            className="press flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)] transition-all duration-[var(--dur-2)] hover:border-ed-danger hover:bg-ed-danger-soft hover:text-ed-danger disabled:opacity-40"
            title={prefetchRunning ? '请先停止预筛选' : '清空所有候选并重置扫描位置'}
          >
            {clearing ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
            ) : (
              <IconTrash className="h-3 w-3" />
            )}
            清空
          </button>
          <button
            onClick={async () => {
              try {
                const res = await startCandidatesRescore()
                if (res.status === 'started' || res.status === 'already_running') {
                  setRescoreRunning(true)
                  toast(
                    res.status === 'started'
                      ? `重新评分已启动 (${res.model ?? 'default'})`
                      : '重新评分任务已在运行',
                    'success',
                  )
                } else {
                  toast('重新评分启动失败', 'error')
                }
              } catch {
                toast('重新评分启动失败', 'error')
              }
            }}
            disabled={rescoreRunning || prefetchRunning}
            className="press flex items-center gap-1.5 rounded-full border border-ed-info bg-ed-info-soft px-3 py-1.5 text-xs text-ed-info transition-all duration-[var(--dur-2)] hover:brightness-110 disabled:opacity-40"
            title="用当前模型重新评分所有候选"
          >
            {rescoreRunning ? (
              <>
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
                重评中...
              </>
            ) : (
              <><IconEye className="h-3 w-3" /> 重新评分</>
            )}
          </button>
        </div>
      </div>
      {prefetchMsg && (
        <div className="mb-3 text-xs text-ed-warning">{prefetchMsg}</div>
      )}
      {rescoreLog && (() => {
        const lines = rescoreLog.trim().split('\n').slice(-2)
        return lines.length > 0 ? (
          <div className="mb-3 rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] p-3 font-mono text-xs text-[var(--muted)]">
            {lines.map((l, i) => <div key={i}>{l || '\u00A0'}</div>)}
          </div>
        ) : null
      })()}

      <GpuSettingsPanel prefetchRunning={prefetchRunning} />

      <div className="mb-4 mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card p-3 text-center">
          <div className="numeric text-xl font-bold text-ed-purple">{stats.total.toLocaleString()}</div>
          <div className="mt-0.5 micro-label">已筛选</div>
        </div>
        <div className="card p-3 text-center">
          <div className="numeric text-xl font-bold text-ed-success">{stats.pending.toLocaleString()}</div>
          <div className="mt-0.5 micro-label">待标注</div>
        </div>
        <div className="card p-3 text-center">
          <div className="numeric text-xl font-bold text-ed-info">{(stats.avg_score * 100).toFixed(0)}%</div>
          <div className="mt-0.5 micro-label">平均分</div>
        </div>
        <div className="card p-3 text-center">
          <div className="numeric text-xl font-bold text-ed-warning">{(stats.top_score * 100).toFixed(0)}%</div>
          <div className="mt-0.5 micro-label">最高分</div>
        </div>
      </div>

      {scoreBuckets.length > 0 && (
        <div className="mb-4">
          <div className="mb-2 micro-label">分数分布</div>
          <div className="space-y-1.5">
            {scoreBuckets.map(([label, count]) => (
              <div key={label} className="group flex items-center gap-2">
                <span className="numeric w-16 shrink-0 text-right text-[11px] text-[var(--muted)]">{label}</span>
                <div className="relative h-6 flex-1 overflow-hidden rounded-ed-sm bg-ed-surface">
                  <div
                    className="absolute inset-y-0 left-0 rounded-ed-sm transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)]"
                    style={{
                      width: `${Math.max((count / maxBucket) * 100, 2)}%`,
                      backgroundColor: bucketColors[label] || 'color-mix(in srgb, var(--muted) 50%, transparent)',
                    }}
                  />
                  <div className="relative flex h-full items-center justify-end px-2">
                    <span className="numeric text-[11px] text-[var(--muted)]">{count.toLocaleString()}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {stats.histogram && stats.histogram.length > 0 && stats.ci_stats && (
        <ScoreHistogram histogram={stats.histogram} ci={stats.ci_stats} />
      )}

      {Object.keys(stats.rating_distribution).length > 0 && (
        <div>
          <div className="mb-2 micro-label">Rating 分布</div>
          <div className="flex flex-wrap gap-2">
            {Object.entries(stats.rating_distribution)
              .sort(([, a], [, b]) => b - a)
              .map(([rating, count]) => {
                const meta = getRatingMeta(rating)
                return (
                  <span
                    key={rating}
                    className="flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--chip-bg)] px-2.5 py-1 text-xs"
                  >
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden="true" />
                    <span className="text-[var(--text)]">{meta.label}</span>
                    <span className="numeric text-[var(--muted)]">{count.toLocaleString()}</span>
                  </span>
                )
              })}
          </div>
        </div>
      )}
    </div>
  )
}
