import { useState, useEffect, useCallback } from 'react'
import Spinner from '../Spinner'
import EmptyState from '../EmptyState'
import {
  fetchDanbooruLabelerStats,
  getDanbooruExportUrl,
  type DanbooruLabelerStats,
} from '../../api'
import { getRatingMeta } from './shared'
import { IconImage, IconPackage, IconThumbsUp } from '../icons'
import AiScreeningCard from './AiScreeningCard'

export default function StatsMode() {
  const [stats, setStats] = useState<DanbooruLabelerStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    fetchDanbooruLabelerStats()
      .then(setStats)
      .catch(e => {
        console.error('fetch stats failed:', e)
        setError(e instanceof Error ? e.message : '加载失败')
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Spinner size="sm" />
      </div>
    )
  }

  // Without an error branch a failed fetch left the spinner up forever.
  if (error || !stats) {
    return (
      <EmptyState
        title="统计加载失败"
        description={error ?? undefined}
        action={<button onClick={load} className="btn btn-primary px-4 py-2 text-sm">重试</button>}
      />
    )
  }

  const statCards = [
    { label: '数据库总量', value: stats.total_images, color: 'text-[var(--text)]' },
    { label: '已标注', value: stats.total_labeled, color: 'text-ed-info' },
    { label: '喜欢', value: stats.liked, color: 'text-ed-success' },
    { label: '不喜欢', value: stats.disliked, color: 'text-ed-danger' },
    { label: '跳过', value: stats.skipped, color: 'text-[var(--muted)]' },
    { label: '剩余', value: stats.remaining, color: 'text-ed-warning' },
  ]

  const likeRate = stats.total_labeled > 0
    ? ((stats.liked / (stats.liked + stats.disliked || 1)) * 100).toFixed(1)
    : '0'

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {statCards.map(s => (
          <div key={s.label} className="card p-4 text-center">
            <div className={`numeric editorial-title text-2xl md:text-3xl ${s.color}`}>{s.value.toLocaleString()}</div>
            <div className="mt-1 micro-label">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="editorial-panel rounded-ed-xl p-5">
        <div className="mb-3 micro-label">喜欢率</div>
        <div className="flex items-end gap-3">
          <span className="numeric editorial-title text-3xl text-ed-success">{likeRate}%</span>
          <span className="numeric mb-1 text-sm text-[var(--muted)]">
            ({stats.liked} / {stats.liked + stats.disliked})
          </span>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-ed-surface">
          <div className="h-full rounded-full bg-ed-success progress-bar-fill" style={{ transform: `scaleX(${Number(likeRate) / 100})` }} />
        </div>
      </div>

      <div className="editorial-panel rounded-ed-xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="micro-label">标注进度</span>
          <span className="numeric text-xs text-[var(--muted)]">
            已标注 <span className="text-[var(--text)]">{stats.total_labeled.toLocaleString()}</span> / {stats.total_images.toLocaleString()} ({(stats.total_images > 0 ? stats.total_labeled / stats.total_images * 100 : 0).toFixed(1)}%)
          </span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-ed-surface">
          <div
            className="flex h-full"
            style={{ width: `${stats.total_images > 0 ? (stats.total_labeled / stats.total_images * 100) : 0}%` }}
          >
            <div className="h-full bg-ed-success" style={{ width: `${stats.liked / (stats.total_labeled || 1) * 100}%` }} />
            <div className="h-full bg-ed-danger" style={{ width: `${stats.disliked / (stats.total_labeled || 1) * 100}%` }} />
            <div className="h-full bg-[rgb(var(--muted-rgb)/0.30)]" style={{ width: `${stats.skipped / (stats.total_labeled || 1) * 100}%` }} />
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[var(--muted)]">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-ed-success" aria-hidden="true" />喜欢</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-ed-danger" aria-hidden="true" />不喜欢</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[rgb(var(--muted-rgb)/0.30)]" aria-hidden="true" />跳过</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-ed-surface ring-1 ring-[var(--line)]" aria-hidden="true" />未标注</span>
        </div>
      </div>

      <AiScreeningCard />

      {stats.liked > 0 && Object.keys(stats.liked_by_rating || {}).length > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="editorial-panel rounded-ed-xl p-5">
            <div className="mb-1 flex items-center gap-1.5 micro-label"><IconThumbsUp className="h-4 w-4" />喜欢 Rating 占比</div>
            <p className="mb-4 text-xs text-[var(--muted)]">喜欢的图片中，各 Rating 贡献了多少。</p>
            <div className="space-y-3">
              {Object.entries(stats.liked_by_rating)
                .sort(([, a], [, b]) => b - a)
                .map(([rating, count]) => {
                  const meta = getRatingMeta(rating)
                  const pct = ((count / stats.liked) * 100).toFixed(1)
                  return (
                    <div key={rating} className="group rounded-ed-md border border-[var(--line)] bg-[var(--panel-strong)] p-3 transition-colors hover:border-[var(--line-strong)]">
                      <div className="mb-2 flex items-center justify-between text-sm">
                        <div className="flex items-center gap-2 text-[var(--text)]">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden="true" />
                          <span>{meta.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="numeric text-xs text-[var(--muted)]">{pct}%</span>
                          <span className="numeric text-[var(--muted)]">{count.toLocaleString()}</span>
                        </div>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-ed-surface">
                        <div
                          className="h-full rounded-full transition-colors duration-500 group-hover:brightness-110"
                          style={{ width: `${(count / stats.liked) * 100}%`, backgroundColor: meta.color }}
                        />
                      </div>
                    </div>
                  )
                })}
            </div>
          </div>

          <div className="editorial-panel rounded-ed-xl p-5">
            <div className="mb-1 micro-label">Rating 喜欢率</div>
            <p className="mb-4 text-xs text-[var(--muted)]">各 Rating 已审阅图片中，被喜欢的比例。</p>
            <div className="space-y-3">
              {Object.entries(stats.liked_by_rating)
                .map(([rating, likedCount]) => {
                  const labeledCount = (stats.labeled_by_rating || {})[rating] || 0
                  const rate = labeledCount > 0 ? (likedCount / labeledCount) * 100 : 0
                  return { rating, likedCount, labeledCount, rate }
                })
                .sort((a, b) => b.rate - a.rate)
                .map(({ rating, likedCount, labeledCount, rate }) => {
                  const meta = getRatingMeta(rating)
                  return (
                    <div key={rating} className="group rounded-ed-md border border-[var(--line)] bg-[var(--panel-strong)] p-3 transition-colors hover:border-[var(--line-strong)]">
                      <div className="mb-2 flex items-center justify-between text-sm">
                        <div className="flex items-center gap-2 text-[var(--text)]">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden="true" />
                          <span>{meta.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="numeric text-xs font-semibold" style={{ color: meta.color }}>{rate.toFixed(1)}%</span>
                          <span className="numeric text-xs text-[var(--muted)]">{likedCount}/{labeledCount}</span>
                        </div>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-ed-surface">
                        <div
                          className="h-full rounded-full transition-colors duration-500 group-hover:brightness-110"
                          style={{ width: `${rate}%`, backgroundColor: meta.color }}
                        />
                      </div>
                    </div>
                  )
                })}
            </div>
          </div>
        </div>
      )}

      {(stats.liked_top_danbooru_tags || []).length > 0 && (() => {
        const tags = stats.liked_top_danbooru_tags.slice(0, 30)
        const maxCount = tags[0]?.count || 1
        return (
          <div className="editorial-panel rounded-ed-xl p-5">
            <div className="mb-1 flex items-center gap-1.5 micro-label"><IconThumbsUp className="h-4 w-4" />喜欢标签排名</div>
            <p className="mb-4 text-xs text-[var(--muted)]">标记为喜欢的图片中，Danbooru 标签出现频率 Top 30。</p>
            <div className="space-y-1.5">
              {tags.map((t, i) => {
                const barPct = (t.count / maxCount) * 100
                const opacity = Math.max(0.3, 1 - i * 0.023)
                return (
                  <div key={t.tag} className="group flex items-center gap-2">
                    <span className="numeric w-5 shrink-0 text-right text-[10px] text-[rgb(var(--muted-rgb)/0.50)]">{i + 1}</span>
                    <div className="relative flex-1 h-7 rounded-ed-sm overflow-hidden bg-ed-surface">
                      <div
                        className="absolute inset-y-0 left-0 rounded-ed-sm transition-[width] duration-[var(--dur-3)] [transition-timing-function:var(--ease-emph)] group-hover:brightness-125"
                        style={{
                          width: `${Math.max(barPct, 2)}%`,
                          backgroundColor: `color-mix(in srgb, var(--info) ${Math.round(opacity * 100)}%, transparent)`,
                        }}
                      />
                      <div className="relative flex h-full items-center justify-between px-2.5">
                        <span className="min-w-0 truncate pr-2 text-xs text-[var(--text)] drop-shadow-sm">{t.tag.replace(/_/g, ' ')}</span>
                        <span className="numeric shrink-0 text-[11px] text-[var(--text)]">{t.count}</span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })()}

      {stats.top_tags.length > 0 && (
        <div className="editorial-panel rounded-ed-xl p-5">
          <div className="mb-3 micro-label">常用自定义标签</div>
          <div className="flex flex-wrap gap-2">
            {stats.top_tags.map(t => (
              <span
                key={t.tag}
                className="rounded-full border border-[var(--line)] bg-[var(--accent-soft)] px-3 py-1.5 text-sm text-[var(--text)]"
              >
                {t.tag} <span className="numeric text-[var(--muted)]">×{t.count}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {(stats.liked > 0 || stats.disliked > 0) && (
        <div className="flex justify-center gap-3 flex-wrap">
          {stats.liked > 0 && (
            <a
              href={getDanbooruExportUrl('liked')}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] px-6 py-3 text-sm font-medium text-[var(--success)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--success-rgb)/0.60)]"
            >
              <IconPackage className="h-4 w-4" /> 导出喜欢 (<span className="numeric">{stats.liked}</span> 张)
            </a>
          )}
          {stats.liked > 0 && (
            <a
              href={getDanbooruExportUrl('liked', undefined, 0)}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] px-6 py-3 text-sm font-medium text-[var(--info)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--info-rgb)/0.60)]"
            >
              <IconImage className="h-4 w-4" /> 喜欢原图
            </a>
          )}
          {stats.disliked > 0 && (
            <a
              href={getDanbooruExportUrl('disliked')}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--danger-rgb)/0.30)] bg-[var(--danger-soft)] px-6 py-3 text-sm font-medium text-[var(--danger)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--danger-rgb)/0.60)]"
            >
              <IconPackage className="h-4 w-4" /> 导出不喜欢 (<span className="numeric">{stats.disliked}</span> 张)
            </a>
          )}
          {stats.disliked > 0 && (
            <a
              href={getDanbooruExportUrl('disliked', undefined, 0)}
              className="press inline-flex items-center gap-1.5 rounded-ed-md border border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] px-6 py-3 text-sm font-medium text-[var(--info)] transition-colors duration-[var(--dur-2)] hover:border-[rgb(var(--info-rgb)/0.60)]"
            >
              <IconImage className="h-4 w-4" /> 不喜欢原图
            </a>
          )}
        </div>
      )}
    </div>
  )
}
