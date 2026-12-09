import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  fetchMossItems,
  fetchMossStats,
  fetchMossVlmStatus,
  pauseMossVlm,
  resumeMossVlm,
  type MossItemsParams,
} from '../api'
import type { MossItem, MossStatsResponse, MossVlmStatus } from '../types'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { copyTextToClipboard } from '../copySmallImage'
import Pagination from './Pagination'
import EmptyState from './EmptyState'
import SendToComfyButton from './comfyui/SendToComfyButton'

type StatusFilter = NonNullable<MossItemsParams['status']>
type AuditIssueFilter = NonNullable<MossItemsParams['audit_issue']>
type SortMode = NonNullable<MossItemsParams['sort']>
type RenderMode = 'raw' | 'lora' | 'sft'
type ViewMode = 'split' | 'grid'

const RATING_LABELS: Record<string, string> = {
  general: 'General',
  sensitive: 'Sensitive',
  questionable: 'Questionable',
  explicit: 'Explicit',
}

const POOL_LABELS: Record<string, string> = {
  crawler: '主库 (crawler)',
  artist: '画师池 (artist)',
  danbooru_liked: 'Danbooru 喜欢',
  candidates: '候选扩量',
}

const REASON_LABELS: Record<string, string> = {
  not_single_clean: '非单幅插画',
  'layout:comic_panels': '漫画分格',
  'layout:multi_view_sheet': '多视图/设定图',
  'layout:screenshot_or_ui': '含截图/UI',
  'layout:split_screen': '分屏拼图',
  'text_wm:heavy_text_or_watermark': '重文字/水印',
  'text_wm:speech_bubble': '对话气泡',
  'censor:mosaic': '马赛克',
  'censor:bar': '黑条/白条',
  'censor:light_beam': '圣光',
  'censor:other': '其他打码',
}

function formatReason(reason: string): string {
  return REASON_LABELS[reason] ?? reason
}

function renderCaptionText(
  item: MossItem,
  level: 'short' | 'medium' | 'long',
  mode: RenderMode,
): string {
  const base =
    level === 'short'
      ? item.caption_short
      : level === 'medium'
        ? item.caption_medium
        : item.caption_long
  if (!base) return ''
  if (mode !== 'sft') return base

  const artistPrefix = item.artists.length > 0 ? `by ${item.artists[0].replace(/_/g, ' ')}, ` : ''
  const styleTrim = item.style_desc.trim()
  const styleSuffix =
    level !== 'short' && styleTrim
      ? styleTrim.endsWith('.')
        ? ` ${styleTrim}`
        : ` ${styleTrim}.`
      : ''
  return `${artistPrefix}${base}${styleSuffix}`.trim()
}

function ratingBadgeClass(rating: string): string {
  switch (rating) {
    case 'explicit':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-400'
    case 'questionable':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-400'
    case 'sensitive':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-400'
    default:
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
  }
}

const NEW_MODEL_ID = 'qwen3.8-27b-think'
const OLD_MODEL_ID = 'gemma-4-31b'

function formatModelLabel(modelName: string): string {
  if (modelName === NEW_MODEL_ID) return '新版 v3 · qwen3.8-27b-think'
  if (modelName === OLD_MODEL_ID) return '旧版 v1 · gemma-4-31b'
  return modelName
}

export default function MossInspector() {
  const [stats, setStats] = useState<MossStatsResponse | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(false)

  const [items, setItems] = useState<MossItem[]>([])
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [modelFilter, setModelFilter] = useState<string>(NEW_MODEL_ID)
  const [status, setStatus] = useState<StatusFilter>('captioned')
  const [auditIssue, setAuditIssue] = useState<AuditIssueFilter>('')
  const [pool, setPool] = useState('')
  const [tier, setTier] = useState('')
  const [rating, setRating] = useState('')
  const [sort, setSort] = useState<SortMode>('recent')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')

  const [viewMode, setViewMode] = useState<ViewMode>('split')
  const [renderMode, setRenderMode] = useState<RenderMode>('raw')
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string>('')

  const [vlmStatus, setVlmStatus] = useState<MossVlmStatus | null>(null)
  const [vlmBusy, setVlmBusy] = useState(false)
  const [vlmError, setVlmError] = useState<string | null>(null)
  const [showVlmLog, setShowVlmLog] = useState(false)

  const perPage = viewMode === 'grid' ? 24 : 12

  // Load 5090 VLM worker status (also refreshes on reloadNonce)
  useEffect(() => {
    const ctrl = new AbortController()
    fetchMossVlmStatus(ctrl.signal)
      .then((res) => setVlmStatus(res))
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return
      })
    return () => ctrl.abort()
  }, [reloadNonce])

  // Poll every 2.5s while worker is transitioning (stopping / starting)
  useEffect(() => {
    if (!vlmStatus || (vlmStatus.state !== 'stopping' && vlmStatus.state !== 'starting')) return
    const id = setInterval(() => {
      fetchMossVlmStatus()
        .then((res) => {
          setVlmStatus(res)
          if (res.state !== 'stopping' && res.state !== 'starting') {
            setReloadNonce((n) => n + 1)
          }
        })
        .catch(() => { /* ignore transient poll error */ })
    }, 2500)
    return () => clearInterval(id)
  }, [vlmStatus])

  const handlePauseVlm = useCallback(async () => {
    setVlmBusy(true)
    setVlmError(null)
    try {
      const res = await pauseMossVlm()
      setVlmStatus(res)
    } catch (err) {
      setVlmError(err instanceof Error ? err.message : '暂停打标失败')
    } finally {
      setVlmBusy(false)
    }
  }, [])

  const handleResumeVlm = useCallback(async () => {
    setVlmBusy(true)
    setVlmError(null)
    try {
      const res = await resumeMossVlm()
      setVlmStatus(res)
      setReloadNonce((n) => n + 1)
    } catch (err) {
      setVlmError(err instanceof Error ? err.message : '继续打标失败')
    } finally {
      setVlmBusy(false)
    }
  }, [])

  // Debounce keyword search
  useEffect(() => {
    const id = setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(id)
  }, [searchInput])

  // Optional 15s auto-refresh for watching live 5090 captioning progress
  useEffect(() => {
    if (!autoRefresh) return
    const id = setInterval(() => setReloadNonce((n) => n + 1), 15_000)
    return () => clearInterval(id)
  }, [autoRefresh])

  // Load stats (scoped by selected model version, while stats.models always has global counts)
  useEffect(() => {
    const ctrl = new AbortController()
    setStatsLoading((prev) => prev && stats === null)
    setRefreshing(true)
    fetchMossStats(modelFilter, ctrl.signal)
      .then((res) => {
        setStats(res)
        setLastRefreshedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
        // If user hasn't chosen manually and the default new model has 0 rows yet while other models exist, fall back to all
        if (
          res.available &&
          modelFilter === NEW_MODEL_ID &&
          (res.captioned_ok ?? 0) === 0 &&
          (res.models ?? []).some((m) => m.status === 'ok' && m.count > 0)
        ) {
          setModelFilter('')
        }
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setError(err instanceof Error ? err.message : '加载统计失败')
      })
      .finally(() => {
        setStatsLoading(false)
        setRefreshing(false)
      })
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelFilter, reloadNonce])

  // Load items
  useEffect(() => {
    if (stats && !stats.available) {
      setLoading(false)
      return
    }
    const ctrl = new AbortController()
    setLoading(true)
    setError(null)
    fetchMossItems(
      {
        page,
        per_page: perPage,
        status,
        model: modelFilter,
        pool,
        tier,
        rating,
        audit_issue: auditIssue,
        q: debouncedQuery,
        sort,
      },
      ctrl.signal,
    )
      .then((res) => {
        setItems(res.items)
        setTotal(res.total)
        setPages(res.pages)
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setError(err instanceof Error ? err.message : '加载标注列表失败')
      })
      .finally(() => setLoading(false))
    return () => ctrl.abort()
  }, [stats?.available, page, perPage, status, modelFilter, pool, tier, rating, auditIssue, debouncedQuery, sort, reloadNonce])

  const selectedItem = selectedIndex !== null ? items[selectedIndex] ?? null : null

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1)
  }, [])

  const handleModelSwitch = useCallback((nextModel: string) => {
    setModelFilter(nextModel)
    setPage(1)
    setSelectedIndex(null)
  }, [])

  const resetFilters = useCallback(() => {
    setStatus('captioned')
    setAuditIssue('')
    setPool('')
    setTier('')
    setRating('')
    setSort('recent')
    setSearchInput('')
    setDebouncedQuery('')
    setPage(1)
  }, [])

  const modelSwitcherOptions = useMemo(() => {
    const okByModel = new Map<string, number>()
    let allOk = 0
    for (const m of stats?.models ?? []) {
      if (m.status === 'ok') {
        okByModel.set(m.model_name, (okByModel.get(m.model_name) ?? 0) + m.count)
        allOk += m.count
      }
    }
    const opts: { value: string; label: string; count: number; badge?: string }[] = [
      { value: NEW_MODEL_ID, label: '新版 v3', badge: 'qwen3.8-27b-think', count: okByModel.get(NEW_MODEL_ID) ?? 0 },
      { value: OLD_MODEL_ID, label: '旧版 v1', badge: 'gemma-4-31b', count: okByModel.get(OLD_MODEL_ID) ?? 0 },
    ]
    for (const [mname, cnt] of okByModel.entries()) {
      if (mname !== NEW_MODEL_ID && mname !== OLD_MODEL_ID && cnt > 0) {
        opts.push({ value: mname, label: mname, count: cnt })
      }
    }
    opts.push({ value: '', label: '全部版本', count: allOk })
    return opts
  }, [stats?.models])

  const applyQuickFilter = useCallback((nextStatus: StatusFilter, nextIssue: AuditIssueFilter = '') => {
    setStatus(nextStatus)
    setAuditIssue(nextIssue)
    setPage(1)
  }, [])

  const handlePageChange = useCallback((p: number) => {
    setPage(p)
    setSelectedIndex(null)
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const issueCounts = useMemo(() => {
    const layouts = stats?.layouts ?? {}
    const wms = stats?.watermarks ?? {}
    const censors = stats?.censors ?? {}
    const layoutBad = Object.entries(layouts)
      .filter(([k]) => k !== 'none')
      .reduce((acc, [, v]) => acc + v, 0)
    const wmBad = Object.entries(wms)
      .filter(([k]) => k !== 'none' && k !== 'minor_signature')
      .reduce((acc, [, v]) => acc + v, 0)
    const censorAny = Object.entries(censors)
      .filter(([k]) => k !== 'none' && k !== '' && k !== 'false')
      .reduce((acc, [, v]) => acc + v, 0)
    return { layoutBad, wmBad, censorAny }
  }, [stats])

  if (!statsLoading && stats && !stats.available) {
    return (
      <div className="mx-auto max-w-[1920px] px-4 py-10">
        <EmptyState
          title="尚未找到 MOSS 数据集索引"
          description={`未检测到 ${stats.db_path ?? 'dataset_index.sqlite'}，请先运行 MOSS 数据管线生成索引与 VLM 标注。`}
          action={(
            <button onClick={handleRefresh} className="btn btn-primary px-4 py-2 text-sm">
              重新检测
            </button>
          )}
        />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[1920px] space-y-4 px-3 py-4 pb-24 md:px-6 md:py-5 md:pb-10">
      {/* Top Progress & Audit Summary */}
      <section className="editorial-panel rounded-ed-xl p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="micro-label">MOSS-Image VLM Caption &amp; Audit</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="editorial-title text-xl font-semibold text-[var(--text)] md:text-2xl">
                图文标注对照
              </h1>
              {stats?.captioned_ok !== undefined && (
                <span className="text-sm text-[var(--muted)]">
                  已完成 <strong className="text-[var(--text)]">{stats.captioned_ok.toLocaleString()}</strong> 张有效标注
                  {stats.clean_single !== undefined && stats.captioned_ok > 0 && (
                    <> · 单幅干净率 <strong className="text-emerald-400">{((stats.clean_single / stats.captioned_ok) * 100).toFixed(1)}%</strong></>
                  )}
                  {stats.last_captioned_at && (
                    <> · 最新写入 <span className="font-mono text-xs">{stats.last_captioned_at}</span></>
                  )}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {vlmStatus?.available && (
              <>
                {vlmStatus.state === 'running' || vlmStatus.state === 'starting' ? (
                  <button
                    onClick={handlePauseVlm}
                    disabled={vlmBusy}
                    className="rounded-ed-md border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                    title="发送 SIGTERM，等当前在途图片写完落盘后优雅暂停 5090 打标"
                  >
                    {vlmBusy ? '正在暂停...' : '暂停打标'}
                  </button>
                ) : vlmStatus.state === 'stopping' ? (
                  <button
                    disabled
                    className="rounded-ed-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 opacity-80"
                    title="正在等待当前在途图片写完落盘"
                  >
                    正在暂停（等待落盘）...
                  </button>
                ) : (
                  <button
                    onClick={handleResumeVlm}
                    disabled={vlmBusy}
                    className="rounded-ed-md border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                    title="从断点继续启动 5090 4槽并发打标"
                  >
                    {vlmBusy ? '正在启动...' : '继续打标'}
                  </button>
                )}
              </>
            )}
            <button
              onClick={() => setAutoRefresh((v) => !v)}
              className={[
                'rounded-ed-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                autoRefresh
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                  : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
              ].join(' ')}
              title="每 15 秒自动刷新进度与最新标注"
            >
              {autoRefresh ? '● 自动刷新中 (15s)' : '自动刷新'}
            </button>
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="btn btn-primary px-3 py-1.5 text-xs font-medium disabled:opacity-60"
              title="立即刷新实时 VLM 打标进度与列表"
            >
              {refreshing ? '刷新中...' : '刷新进度'}
            </button>
          </div>
        </div>

        {/* 5090 VLM Worker Live Status Bar */}
        {vlmStatus?.available && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={[
                  'inline-flex items-center gap-1.5 font-medium',
                  vlmStatus.state === 'running'
                    ? 'text-emerald-400'
                    : vlmStatus.state === 'stopping' || vlmStatus.state === 'starting'
                      ? 'text-amber-300'
                      : vlmStatus.state === 'failed'
                        ? 'text-rose-400'
                        : 'text-[var(--muted)]',
                ].join(' ')}
              >
                <span
                  className={[
                    'h-2 w-2 rounded-full',
                    vlmStatus.state === 'running'
                      ? 'animate-pulse bg-emerald-400'
                      : vlmStatus.state === 'stopping' || vlmStatus.state === 'starting'
                        ? 'animate-pulse bg-amber-400'
                        : vlmStatus.state === 'failed'
                          ? 'bg-rose-400'
                          : 'bg-[var(--muted)]',
                  ].join(' ')}
                />
                {vlmStatus.state === 'running'
                  ? '5090 打标运行中'
                  : vlmStatus.state === 'stopping'
                    ? '5090 正在优雅暂停（等待当前在途 4 张落盘）'
                    : vlmStatus.state === 'starting'
                      ? '5090 打标启动中'
                      : vlmStatus.state === 'failed'
                        ? '5090 打标异常退出'
                        : '5090 打标已暂停'}
              </span>
              {vlmStatus.rate_img_per_min !== null && (
                <span className="font-mono text-[var(--text)]">
                  {vlmStatus.rate_img_per_min.toFixed(1)} 张/分
                </span>
              )}
              {vlmStatus.eta_hours !== null && (
                <span className="font-mono text-[var(--muted)]">
                  ETA {vlmStatus.eta_hours.toFixed(1)}h
                </span>
              )}
              {lastRefreshedAt && (
                <span className="font-mono text-[11px] text-[var(--muted)]">
                  · 刷新于 {lastRefreshedAt}
                </span>
              )}
              {vlmError && <span className="text-rose-400">{vlmError}</span>}
            </div>
            <button
              onClick={() => setShowVlmLog((v) => !v)}
              className="text-[11px] text-[var(--muted)] underline-offset-2 hover:text-[var(--text)] hover:underline"
            >
              {showVlmLog ? '收起日志' : '查看实时日志'}
            </button>
          </div>
        )}

        {showVlmLog && vlmStatus && vlmStatus.log_tail.length > 0 && (
          <pre className="mt-2 max-h-44 overflow-auto rounded-ed-md border border-[var(--line)] bg-black/40 p-2.5 font-mono text-[11px] leading-relaxed text-[var(--muted)]">
            {vlmStatus.log_tail.join('\n')}
          </pre>
        )}

        {/* Model Version Switcher (New v3 vs Old v1 vs All) */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
          <span className="micro-label mr-1">标注版本:</span>
          {modelSwitcherOptions.map((opt) => {
            const active = modelFilter === opt.value
            return (
              <button
                key={opt.value || '__all__'}
                onClick={() => handleModelSwitch(opt.value)}
                aria-pressed={active}
                className={[
                  'inline-flex items-center gap-1.5 rounded-ed-md border px-3 py-1.5 text-xs transition-colors',
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent)]/15 font-medium text-[var(--text)] shadow-sm'
                    : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
                ].join(' ')}
              >
                <span>{opt.label}</span>
                {opt.badge && (
                  <span className="hidden font-mono text-[11px] opacity-75 sm:inline">{opt.badge}</span>
                )}
                <span className="rounded-full bg-black/20 px-1.5 py-0.5 font-mono text-[11px]">
                  {opt.count.toLocaleString()}
                </span>
              </button>
            )
          })}
          {modelFilter && (
            <span className="ml-auto text-[11px] text-[var(--muted)]">
              下方进度条与列表仅统计 <strong className="text-[var(--text)]">{formatModelLabel(modelFilter)}</strong>
            </span>
          )}
        </div>

        {/* Recipe Progress Bars */}
        {stats?.recipes && stats.recipes.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {stats.recipes.map((r) => (
              <div
                key={r.name}
                className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5"
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-[var(--text)]">{r.label}</span>
                  <span className="font-mono text-[var(--muted)]">
                    {r.captioned.toLocaleString()} / {r.total.toLocaleString()} ({r.progress_pct}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                    style={{ width: `${Math.min(100, r.progress_pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Quick Audit Filter Chips */}
        {stats?.available && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="micro-label mr-1">快捷质检:</span>
            <QuickChip
              active={status === 'captioned' && !auditIssue}
              onClick={() => applyQuickFilter('captioned', '')}
              label={`全部已标 (${stats.captioned_ok ?? 0})`}
            />
            <QuickChip
              active={status === 'clean' && !auditIssue}
              onClick={() => applyQuickFilter('clean', '')}
              label={`质检通过 (${(stats.captioned_ok ?? 0) - (stats.flagged_sft ?? 0)})`}
            />
            <QuickChip
              active={status === 'flagged' && !auditIssue}
              onClick={() => applyQuickFilter('flagged', '')}
              tone="warn"
              label={`全部审计异常/有码 (${stats.flagged_lora ?? 0})`}
            />
            <QuickChip
              active={auditIssue === 'watermark'}
              onClick={() => applyQuickFilter('captioned', 'watermark')}
              tone="warn"
              label={`重水印/文字 (${issueCounts.wmBad})`}
            />
            <QuickChip
              active={auditIssue === 'layout'}
              onClick={() => applyQuickFilter('captioned', 'layout')}
              tone="warn"
              label={`漫画/多视图/UI (${issueCounts.layoutBad})`}
            />
            <QuickChip
              active={auditIssue === 'censor'}
              onClick={() => applyQuickFilter('captioned', 'censor')}
              tone="info"
              label={`有码标注 (${issueCounts.censorAny})`}
            />
            {(stats.captioned_failed ?? 0) > 0 && (
              <QuickChip
                active={status === 'failed'}
                onClick={() => applyQuickFilter('failed', '')}
                tone="danger"
                label={`拒答/失败 (${stats.captioned_failed})`}
              />
            )}
          </div>
        )}
      </section>

      {/* Filter & Display Toolbar */}
      <section className="editorial-panel rounded-ed-xl p-3 md:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜画师、角色、英文标注词或 UID..."
            aria-label="搜索标注"
            className="min-w-[200px] flex-1 rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
          />

          <select
            value={pool}
            onChange={(e) => { setPool(e.target.value); setPage(1) }}
            aria-label="来源池"
            className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="">全部来源池</option>
            {(stats?.pools ?? []).map((p) => (
              <option key={p.pool} value={p.pool}>
                {POOL_LABELS[p.pool] ?? p.pool} ({p.count})
              </option>
            ))}
          </select>

          <select
            value={tier}
            onChange={(e) => { setTier(e.target.value); setPage(1) }}
            aria-label="分层"
            className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="">全部分层</option>
            {(stats?.tiers ?? []).map((t) => (
              <option key={t.tier} value={t.tier}>
                {t.tier} ({t.count})
              </option>
            ))}
          </select>

          <select
            value={rating}
            onChange={(e) => { setRating(e.target.value); setPage(1) }}
            aria-label="分级"
            className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="">全部分级</option>
            {(['general', 'sensitive', 'questionable', 'explicit'] as const).map((r) => (
              <option key={r} value={r}>
                {RATING_LABELS[r]} ({stats?.ratings?.[r] ?? 0})
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) => { setSort(e.target.value as SortMode); setPage(1) }}
            aria-label="排序"
            className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="recent">最新打标</option>
            <option value="pref_desc">偏好分高→低</option>
            <option value="ae_desc">美学分高→低</option>
            <option value="random">随机抽查</option>
          </select>

          {sort === 'random' && (
            <button
              onClick={handleRefresh}
              className="btn px-2.5 py-1.5 text-xs"
              title="重新随机抽一组"
            >
              换一批
            </button>
          )}

          <button onClick={resetFilters} className="btn px-2.5 py-1.5 text-xs text-[var(--muted)]">
            重置
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--muted)]">
              当前匹配 <strong className="text-[var(--text)]">{total.toLocaleString()}</strong> 张
            </span>
            <span className="text-[var(--line-strong)]">|</span>
            <span className="text-[var(--muted)]">文本预览口径:</span>
            {([
              ['raw', '原始分段'],
              ['lora', 'LoRA 导出'],
              ['sft', 'SFT 导出 (含画师+画风)'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setRenderMode(key)}
                className={[
                  'rounded-ed-sm border px-2 py-0.5 transition-colors',
                  renderMode === key
                    ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)] font-medium'
                    : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
                ].join(' ')}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => { setViewMode('split'); setPage(1) }}
              className={[
                'rounded-ed-sm border px-2.5 py-1 transition-colors',
                viewMode === 'split'
                  ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)] font-medium'
                  : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              左右对照
            </button>
            <button
              onClick={() => { setViewMode('grid'); setPage(1) }}
              className={[
                'rounded-ed-sm border px-2.5 py-1 transition-colors',
                viewMode === 'grid'
                  ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)] font-medium'
                  : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              网格总览
            </button>
          </div>
        </div>
      </section>

      {/* Content */}
      {error ? (
        <EmptyState
          title="加载失败"
          description={error}
          action={<button onClick={handleRefresh} className="btn btn-primary px-4 py-2 text-sm">重试</button>}
        />
      ) : loading ? (
        <div className="flex h-64 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--spinner-base)] border-t-[var(--spinner-accent)]" role="status" aria-label="加载中" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="当前筛选下没有匹配的标注样本"
          description="可以放宽筛选条件或清空搜索词试试。"
          action={<button onClick={resetFilters} className="btn btn-primary px-4 py-2 text-sm">清空筛选</button>}
        />
      ) : viewMode === 'split' ? (
        <div className="space-y-4">
          {items.map((item, idx) => (
            <SplitCompareCard
              key={item.uid}
              item={item}
              renderMode={renderMode}
              onOpenDetail={() => setSelectedIndex(idx)}
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {items.map((item, idx) => (
            <button
              key={item.uid}
              onClick={() => setSelectedIndex(idx)}
              className="editorial-panel group flex flex-col overflow-hidden rounded-ed-lg text-left transition-transform duration-150 hover:-translate-y-0.5"
            >
              <div className="relative aspect-[3/4] w-full overflow-hidden bg-[var(--surface)]">
                <img
                  src={item.thumb_url}
                  alt={item.caption_short || item.uid}
                  loading="lazy"
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />
                <div className="absolute left-1.5 top-1.5 flex flex-wrap gap-1">
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium backdrop-blur-sm ${ratingBadgeClass(item.rating)}`}>
                    {item.rating || '?'}
                  </span>
                  {!item.audit_passed_sft && (
                    <span className="rounded border border-rose-500/50 bg-rose-950/80 px-1.5 py-0.5 text-[10px] text-rose-200">
                      拦截
                    </span>
                  )}
                  {item.audit_passed_sft && !item.audit_passed_lora && (
                    <span className="rounded border border-amber-500/50 bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-200">
                      有码
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-1 flex-col gap-1 p-2.5">
                <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--muted)]">
                  <span className="truncate font-mono">{item.primary_artist || item.uid}</span>
                  <span className="shrink-0">{item.tier}</span>
                </div>
                <p className="line-clamp-3 text-xs leading-relaxed text-[var(--text)]">
                  {renderCaptionText(item, 'short', renderMode) || '(未打标)'}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}

      {pages > 1 && (
        <Pagination page={page} pages={pages} onPageChange={handlePageChange} loading={loading} />
      )}

      {selectedItem && selectedIndex !== null && (
        <MossDetailModal
          item={selectedItem}
          index={selectedIndex}
          totalInPage={items.length}
          renderMode={renderMode}
          onRenderModeChange={setRenderMode}
          onClose={() => setSelectedIndex(null)}
          onNavigate={(nextIdx) => setSelectedIndex(nextIdx)}
        />
      )}
    </div>
  )
}

function QuickChip({
  active,
  label,
  onClick,
  tone = 'default',
}: {
  active: boolean
  label: string
  onClick: () => void
  tone?: 'default' | 'warn' | 'info' | 'danger'
}) {
  const activeStyle =
    tone === 'warn'
      ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
      : tone === 'danger'
        ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
        : tone === 'info'
          ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
          : 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)]'
  return (
    <button
      onClick={onClick}
      className={[
        'rounded-full border px-2.5 py-1 transition-colors',
        active
          ? `${activeStyle} font-medium`
          : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]',
      ].join(' ')}
    >
      {label}
    </button>
  )
}

function SplitCompareCard({
  item,
  renderMode,
  onOpenDetail,
}: {
  item: MossItem
  renderMode: RenderMode
  onOpenDetail: () => void
}) {
  const shortText = renderCaptionText(item, 'short', renderMode)
  const medText = renderCaptionText(item, 'medium', renderMode)
  const longText = renderCaptionText(item, 'long', renderMode)

  return (
    <article className="editorial-panel overflow-hidden rounded-ed-xl">
      <div className="grid grid-cols-1 gap-0 lg:grid-cols-[340px_1fr] xl:grid-cols-[400px_1fr]">
        {/* Left: Image */}
        <div className="relative flex flex-col items-center justify-center border-b border-[var(--line)] bg-[var(--surface)] p-3 lg:border-b-0 lg:border-r">
          <button
            onClick={onOpenDetail}
            className="group relative flex w-full items-center justify-center overflow-hidden rounded-ed-md"
            title="点击查看高清原图与完整对照"
          >
            <img
              src={item.thumb_url}
              alt={shortText || item.uid}
              loading="lazy"
              className="max-h-[460px] w-auto max-w-full rounded-ed-md object-contain transition-transform duration-200 group-hover:scale-[1.01]"
            />
          </button>
          <div className="mt-2 flex w-full flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--muted)]">
            <span className="font-mono">{item.uid}</span>
            <span>
              {item.width}×{item.height}
              {item.pref_score !== null && ` · pref ${item.pref_score.toFixed(3)}`}
              {item.ae_exp !== null && ` · ae ${item.ae_exp.toFixed(2)}`}
            </span>
          </div>
        </div>

        {/* Right: Structured Captions & Audit */}
        <div className="flex flex-col gap-3 p-4">
          {/* Meta Badges */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className={`rounded border px-2 py-0.5 font-medium ${ratingBadgeClass(item.rating)}`}>
              {item.rating || 'unknown'}
            </span>
            <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">
              {item.tier}
            </span>
            <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[var(--muted)]">
              {item.pool}
            </span>
            {item.primary_artist && (
              <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[var(--text)]">
                artist: {item.primary_artist}
              </span>
            )}
            {item.vlm_status === 'ok' ? (
              <>
                <span
                  className={[
                    'rounded border px-2 py-0.5 font-medium',
                    item.audit_passed_lora
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-400',
                  ].join(' ')}
                >
                  LoRA {item.audit_passed_lora ? '✓' : '✕'}
                </span>
                <span
                  className={[
                    'rounded border px-2 py-0.5 font-medium',
                    item.audit_passed_sft
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-400',
                  ].join(' ')}
                >
                  SFT {item.audit_passed_sft ? '✓' : '✕'}
                </span>
              </>
            ) : (
              <span className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-rose-400">
                VLM: {item.vlm_status}
              </span>
            )}
            {item.audit_reject_reasons.map((r) => (
              <span
                key={r}
                className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-rose-300"
              >
                {formatReason(r)}
              </span>
            ))}
            {item.audit.text_or_watermark === 'minor_signature' && (
              <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[var(--muted)]">
                轻微签名
              </span>
            )}
            {item.vlm_model && (
              <span className="ml-auto font-mono text-[11px] text-[var(--muted)]">
                {item.vlm_model}
              </span>
            )}
          </div>

          {/* Caption Blocks */}
          <div className="space-y-2.5">
            <CaptionRow label="SHORT" text={shortText} />
            <CaptionRow label="MEDIUM" text={medText} />
            <CaptionRow label="LONG" text={longText} emphasize />
            {item.style_desc && (
              <CaptionRow
                label={renderMode === 'lora' ? 'STYLE (LoRA 模式已自动剥离)' : 'STYLE'}
                text={item.style_desc}
                muted={renderMode === 'lora'}
              />
            )}
          </div>

          {/* Audit Note & Booru Tag Reference */}
          {(item.audit.audit_note || item.characters.length > 0 || item.general_tags.length > 0) && (
            <div className="mt-auto space-y-1.5 border-t border-[var(--line)] pt-2.5 text-xs">
              {item.audit.audit_note && (
                <div className="text-amber-300">
                  <span className="micro-label mr-1.5">Audit Note:</span>
                  {item.audit.audit_note}
                </div>
              )}
              {item.characters.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="micro-label mr-1">角色:</span>
                  {item.characters.map((c) => (
                    <span key={c} className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[11px] text-violet-300">
                      {c}
                    </span>
                  ))}
                </div>
              )}
              {item.general_tags.length > 0 && (
                <div className="line-clamp-2 text-[11px] text-[var(--muted)]">
                  <span className="micro-label mr-1.5">参考 Booru Tags:</span>
                  {item.general_tags.join(', ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  )
}

function CaptionRow({
  label,
  text,
  emphasize = false,
  muted = false,
}: {
  label: string
  text: string
  emphasize?: boolean
  muted?: boolean
}) {
  const textRef = useRef<HTMLParagraphElement>(null)
  return (
    <div
      className={[
        'rounded-ed-md border px-3 py-2',
        emphasize
          ? 'border-[var(--line-strong)] bg-[var(--surface)]'
          : 'border-[var(--line)] bg-[var(--surface)]/60',
      ].join(' ')}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="micro-label">{label}</span>
        {text && <CopyTextButton text={text} selectTarget={textRef} />}
      </div>
      <p
        ref={textRef}
        className={`text-sm leading-relaxed ${muted ? 'text-[var(--muted)]' : 'text-[var(--text)]'}`}
      >
        {text || <span className="italic text-[var(--muted)]">(空)</span>}
      </p>
    </div>
  )
}

type CopyStatus = 'idle' | 'copied' | 'error'

/**
 * Clipboard copy that also works on plain-HTTP LAN origins, where
 * `navigator.clipboard` is undefined (not a secure context). Falls back to
 * `document.execCommand('copy')`, and if that is blocked too, selects the
 * caption text so the user can press Ctrl+C manually.
 */
function CopyTextButton({
  text,
  selectTarget,
}: {
  text: string
  selectTarget?: RefObject<HTMLElement | null>
}) {
  const [status, setStatus] = useState<CopyStatus>('idle')
  const timerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleClick = useCallback(async () => {
    if (!text) return
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const ok = await copyTextToClipboard(text)
    if (!mountedRef.current) return
    setStatus(ok ? 'copied' : 'error')
    if (!ok && selectTarget?.current) {
      // Last-resort manual fallback: pre-select the text for Ctrl+C.
      const selection = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(selectTarget.current)
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    timerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setStatus('idle')
    }, ok ? 1500 : 3000)
  }, [text, selectTarget])

  return (
    <button
      type="button"
      data-testid="moss-caption-copy"
      onClick={handleClick}
      aria-live="polite"
      title={status === 'error' ? '浏览器阻止了剪贴板写入，已选中文本，可手动 Ctrl+C' : '复制该段标注文本'}
      className={[
        'rounded-ed-sm px-1 text-[11px] transition-colors',
        status === 'copied'
          ? 'text-emerald-400'
          : status === 'error'
            ? 'text-rose-400'
            : 'text-[var(--muted)] hover:text-[var(--text)]',
      ].join(' ')}
    >
      {status === 'copied' ? '已复制 ✓' : status === 'error' ? '复制失败，请手动 Ctrl+C' : '复制'}
    </button>
  )
}

function MossDetailModal({
  item,
  index,
  totalInPage,
  renderMode,
  onRenderModeChange,
  onClose,
  onNavigate,
}: {
  item: MossItem
  index: number
  totalInPage: number
  renderMode: RenderMode
  onRenderModeChange: (m: RenderMode) => void
  onClose: () => void
  onNavigate: (nextIdx: number) => void
}) {
  const trapRef = useFocusTrap(true)
  const hasPrev = index > 0
  const hasNext = index < totalInPage - 1
  const navRef = useRef({ hasPrev, hasNext, index, onNavigate, onClose })
  navRef.current = { hasPrev, hasNext, index, onNavigate, onClose }

  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[data-comfy-modal="true"]')) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        navRef.current.onClose()
      } else if (e.key === 'ArrowLeft' && navRef.current.hasPrev) {
        e.preventDefault()
        navRef.current.onNavigate(navRef.current.index - 1)
      } else if (e.key === 'ArrowRight' && navRef.current.hasNext) {
        e.preventDefault()
        navRef.current.onNavigate(navRef.current.index + 1)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const shortText = renderCaptionText(item, 'short', renderMode)
  const medText = renderCaptionText(item, 'medium', renderMode)
  const longText = renderCaptionText(item, 'long', renderMode)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`MOSS 标注详情 ${item.uid}`}
      onClick={onClose}
    >
      <div
        ref={trapRef}
        className="editorial-panel flex max-h-[92vh] w-full max-w-[1600px] flex-col overflow-hidden rounded-ed-xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-medium text-[var(--text)]">{item.uid}</span>
            <span className="text-[var(--muted)]">
              ({index + 1} / {totalInPage}) · {item.width}×{item.height}
            </span>
            <span className={`rounded border px-1.5 py-0.5 ${ratingBadgeClass(item.rating)}`}>
              {item.rating}
            </span>
            <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-1.5 py-0.5 text-[var(--muted)]">
              {item.tier}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {([
              ['raw', '原始'],
              ['lora', 'LoRA'],
              ['sft', 'SFT'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => onRenderModeChange(key)}
                className={[
                  'rounded-ed-sm border px-2 py-1 text-xs',
                  renderMode === key
                    ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text)]'
                    : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]',
                ].join(' ')}
              >
                {label}
              </button>
            ))}
            <button
              disabled={!hasPrev}
              onClick={() => onNavigate(index - 1)}
              className="btn px-2.5 py-1 text-xs disabled:opacity-40"
            >
              ← 上一张
            </button>
            <button
              disabled={!hasNext}
              onClick={() => onNavigate(index + 1)}
              className="btn px-2.5 py-1 text-xs disabled:opacity-40"
            >
              下一张 →
            </button>
            <SendToComfyButton
              variant="compact"
              imageSource={{ kind: 'moss', moss_uid: item.uid }}
              previewUrl={item.image_url}
              sourceLabel={`MOSS · ${item.uid}`}
              prompt={longText || medText || shortText || item.general_tags.join(', ')}
              label="发送到 ComfyUI"
            />
            <a
              href={item.image_url}
              target="_blank"
              rel="noreferrer"
              className="btn px-2.5 py-1 text-xs"
            >
              新窗口看原图
            </a>
            <button onClick={onClose} className="btn px-2.5 py-1 text-xs">
              关闭
            </button>
          </div>
        </div>

        {/* Split Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-2 lg:overflow-hidden">
          <div className="flex items-center justify-center bg-black/40 p-4 lg:overflow-auto">
            <img
              src={item.image_url}
              alt={shortText || item.uid}
              className="max-h-[78vh] max-w-full rounded-ed-md object-contain"
            />
          </div>

          <div className="space-y-3 p-4 lg:overflow-y-auto">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {item.primary_artist && (
                <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono">
                  artist: {item.primary_artist}
                </span>
              )}
              {item.pref_score !== null && (
                <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[var(--muted)]">
                  joint_v5: {item.pref_score.toFixed(4)}
                </span>
              )}
              {item.ae_exp !== null && (
                <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[var(--muted)]">
                  aesthetic: {item.ae_exp.toFixed(3)} ({item.ae_label})
                </span>
              )}
              {item.audit.anatomy_quality !== undefined && (
                <span className="rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[var(--muted)]">
                  anatomy: {item.audit.anatomy_quality}/5
                </span>
              )}
              {item.audit_reject_reasons.map((r) => (
                <span key={r} className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-rose-300">
                  {formatReason(r)}
                </span>
              ))}
            </div>

            <CaptionRow label="SHORT" text={shortText} />
            <CaptionRow label="MEDIUM" text={medText} />
            <CaptionRow label="LONG" text={longText} emphasize />
            {item.style_desc && <CaptionRow label="STYLE" text={item.style_desc} />}

            <div className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)]/60 p-3 text-xs">
              <div className="micro-label mb-1.5">VLM Audit JSON</div>
              <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--muted)]">
                {JSON.stringify(item.audit, null, 2)}
              </pre>
            </div>

            {(item.characters.length > 0 || item.general_tags.length > 0) && (
              <div className="rounded-ed-md border border-[var(--line)] bg-[var(--surface)]/60 p-3 text-xs">
                <div className="micro-label mb-1.5">Tag-Grounding 原始参考标签</div>
                {item.characters.length > 0 && (
                  <p className="mb-1 text-violet-300">
                    <strong>Characters:</strong> {item.characters.join(', ')}
                  </p>
                )}
                {item.general_tags.length > 0 && (
                  <p className="leading-relaxed text-[var(--muted)]">{item.general_tags.join(', ')}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
