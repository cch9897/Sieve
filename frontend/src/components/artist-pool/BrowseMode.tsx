import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchArtistImages,
  fetchArtistWatchlist,
  type ArtistPoolImage,
  type ArtistWatchEntry,
} from '../../api'
import Spinner from '../Spinner'
import Lightbox from '../Lightbox'
import Pagination from '../Pagination'
import type { ImageItem } from '../../types'

type SortKey = 'newest' | 'oldest' | 'post_new' | 'post_old' | 'score' | 'score_asc' | 'size'
type VerdictFilter = '' | 'liked' | 'disliked' | 'skipped' | 'unlabeled'

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'newest', label: '入库最新' },
  { key: 'oldest', label: '入库最早' },
  { key: 'post_new', label: '发布最新' },
  { key: 'post_old', label: '发布最早' },
  { key: 'score', label: '模型分高→低' },
  { key: 'score_asc', label: '模型分低→高' },
  { key: 'size', label: '文件最大' },
]

const VERDICT_OPTIONS: { key: VerdictFilter; label: string }[] = [
  { key: '', label: '全部' },
  { key: 'unlabeled', label: '未标注' },
  { key: 'liked', label: '喜欢' },
  { key: 'disliked', label: '不喜欢' },
  { key: 'skipped', label: '跳过' },
]

const VERDICT_BADGE: Record<string, { label: string; cls: string }> = {
  liked: { label: '喜欢', cls: 'border-[rgb(var(--success-rgb)/0.35)] bg-[var(--success-soft)] text-[var(--success)]' },
  disliked: { label: '不喜欢', cls: 'border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] text-[var(--danger)]' },
  skipped: { label: '跳过', cls: 'border-[var(--line)] bg-ed-surface text-[var(--muted)]' },
}

/** Adapt an artist-pool image to the shared Lightbox's ImageItem shape.
 * The backend already exposes this `file_path` as the src URL
 * (`/api/artist/file/<id>`), which `mediaUrl` passes through untouched — unlike
 * the crawler filesystem paths the gallery and labeler produce. */
function toImageItem(img: ArtistPoolImage): ImageItem {
  return {
    id: img.id,
    source: img.source || 'artist-pool',
    source_id: img.source_id,
    file_path: img.file_path,
    url: img.url,
    created_at: img.ingested_at,
    date: img.ingested_at?.slice(0, 10) ?? null,
    subfolder: null,
    is_video: img.is_video,
    thumb_url: img.thumb_url,
  }
}

export default function BrowseMode() {
  const [artists, setArtists] = useState<ArtistWatchEntry[]>([])
  const [artist, setArtist] = useState('')
  const [verdict, setVerdict] = useState<VerdictFilter>('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [page, setPage] = useState(1)
  const [perPage] = useState(60)
  const [data, setData] = useState<{ items: ArtistPoolImage[]; total: number; pages: number }>({
    items: [], total: 0, pages: 1,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<ImageItem | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    fetchArtistWatchlist()
      .then(d => setArtists(d.artists))
      .catch(() => setArtists([]))
  }, [])

  const load = useCallback(async () => {
    // Abort the previous request so a slow superseded response can't overwrite
    // the newer page/filter.
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    try {
      const res = await fetchArtistImages({
        artist: artist || undefined,
        verdict: verdict || undefined,
        sort,
        page,
        per_page: perPage,
      }, controller.signal)
      if (controller.signal.aborted) return
      setData({ items: res.items, total: res.total, pages: res.pages })
      setError(null)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [artist, verdict, sort, page, perPage])

  useEffect(() => { load() }, [load])
  useEffect(() => () => abortRef.current?.abort(), [])

  // Stable identity: mapping on every render would re-trigger the Lightbox's
  // adjacent-image preload effect on unrelated state changes (e.g. opening
  // the lightbox itself).
  const lightboxImages = useMemo(() => data.items.map(toImageItem), [data.items])

  const changeFilter = (fn: () => void) => {
    setPage(1)
    fn()
  }

  const poolArtists = useMemo(
    () => artists.filter(a => a.pooled > 0),
    [artists],
  )

  return (
    <div>
      {/* Filter bar */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={artist}
          onChange={e => changeFilter(() => setArtist(e.target.value))}
          className="rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)]"
        >
          <option value="">全部画师 ({poolArtists.length} 有图)</option>
          {poolArtists.map(a => (
            <option key={a.name} value={a.name}>
              {a.name} ({a.pooled})
            </option>
          ))}
        </select>

        <select
          value={verdict}
          onChange={e => changeFilter(() => setVerdict(e.target.value as VerdictFilter))}
          className="rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)]"
        >
          {VERDICT_OPTIONS.map(o => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>

        <select
          value={sort}
          onChange={e => changeFilter(() => setSort(e.target.value as SortKey))}
          className="rounded-ed-sm border border-[var(--line)] bg-[var(--bg-soft)] px-2 py-1.5 text-sm text-[var(--text)]"
        >
          {SORT_OPTIONS.map(o => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>

        <span className="micro-label ml-auto text-[var(--muted)]">
          共 <span className="numeric">{data.total}</span> 张
        </span>
      </div>

      {/* Grid */}
      {loading ? (
        <div className="flex h-64 items-center justify-center"><Spinner /></div>
      ) : error ? (
        <div className="rounded-ed-md border border-[rgb(var(--danger-rgb)/0.40)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">{error}</div>
      ) : data.items.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center gap-2 text-[var(--muted)]">
          <p className="text-sm">池子还空着 —— 等 agent 通过 POST /api/artist/ingest 喂图</p>
          <p className="text-xs">或调整筛选条件</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {data.items.map(img => (
              <button
                key={img.id}
                onClick={() => setLightbox(toImageItem(img))}
                className="group relative aspect-square overflow-hidden rounded-ed-md border border-[var(--line)] bg-[var(--bg-soft)]"
              >
                {img.is_video ? (
                  <div className="flex h-full items-center justify-center text-xs text-[var(--muted)]">▶ 视频</div>
                ) : (
                  <img
                    src={img.thumb_url}
                    alt={img.artist}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                )}
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4">
                  <span className="truncate text-[10px] text-white/90">{img.artist}</span>
                  {img.verdict && (
                    <span className={`rounded-ed-sm border px-1 text-[9px] leading-tight ${VERDICT_BADGE[img.verdict]?.cls ?? ''}`}>
                      {VERDICT_BADGE[img.verdict]?.label}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>

          <div className="mt-4">
            <Pagination page={page} pages={data.pages} loading={loading} onPageChange={p => { setPage(p); window.scrollTo({ top: 0, behavior: 'auto' }) }} />
          </div>
        </>
      )}

      <Lightbox
        image={lightbox}
        images={lightboxImages}
        onClose={() => setLightbox(null)}
        onNavigate={setLightbox}
        disableMainPoolMeta
      />
    </div>
  )
}
