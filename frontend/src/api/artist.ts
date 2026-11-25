// Artist-targeted crawl pool API client (independent pool fed by the agent).

import { BASE, buildQuery, buildExportUrl, apiFetch, apiPost, apiDelete, apiRequest, dedup } from './core'

export interface ArtistWatchEntry {
  name: string
  liked_count: number
  enabled: number
  note: string
  created_at: string
  pooled: number
  pool_liked: number
  last_ingested: string | null
  cover_thumb_url: string | null
}

export interface ArtistPoolImage {
  id: number
  artist: string
  source: string
  source_id: string
  ext: string
  width: number
  height: number
  file_size: number
  rating: string
  score: number | null
  tags?: string
  post_created_at: string
  ingested_at: string
  url: string
  verdict: 'liked' | 'disliked' | 'skipped' | null
  is_video: boolean
  /** file_path IS the src URL (/api/artist/file/<id>) — `mediaUrl` passes it through */
  file_path: string
  thumb_url: string
  file_url: string
  model_score?: number
  score_model?: string
  labeled_at?: string
}

export interface ArtistImagesResponse {
  items: ArtistPoolImage[]
  total: number
  page: number
  per_page: number
  pages: number
}

export interface ArtistLabelerNextResponse {
  image: ArtistPoolImage | null
  remaining: number
  total_labeled: number
}

export interface ArtistLabelerStats {
  liked: number
  disliked: number
  skipped: number
  total_images: number
  artists_with_images: number
  unlabeled: number
}

export function fetchArtistWatchlist(signal?: AbortSignal): Promise<{ artists: ArtistWatchEntry[]; total: number }> {
  return dedup('artist-watchlist', () => apiFetch(`${BASE}/api/artist/artists`, signal))
}

export function addArtist(name: string, likedCount = 0, note = ''): Promise<{ ok: boolean }> {
  return apiPost(`${BASE}/api/artist/artists`, { name, liked_count: likedCount, note, enabled: true })
}

export function patchArtist(name: string, patch: { enabled?: boolean; liked_count?: number; note?: string }): Promise<{ ok: boolean }> {
  return apiRequest('PATCH', `${BASE}/api/artist/artists/${encodeURIComponent(name)}`, { body: patch })
}

export function deleteArtist(name: string): Promise<{ ok: boolean }> {
  return apiDelete(`${BASE}/api/artist/artists/${encodeURIComponent(name)}`)
}

export function importArtists(csvText: string): Promise<{ ok: boolean; imported: number }> {
  return apiPost(`${BASE}/api/artist/artists/import`, { csv_text: csvText })
}

export function fetchArtistImages(params?: {
  artist?: string
  verdict?: string
  sort?: string
  page?: number
  per_page?: number
  model?: string
}, signal?: AbortSignal): Promise<ArtistImagesResponse> {
  const qs = buildQuery(params)
  return apiFetch(`${BASE}/api/artist/images${qs ? '?' + qs : ''}`, signal)
}

export function fetchArtistLabelerNext(params?: {
  artist?: string
  strategy?: string
  model?: string
}, signal?: AbortSignal): Promise<ArtistLabelerNextResponse> {
  const qs = buildQuery(params)
  return apiFetch(`${BASE}/api/artist/labeler/next${qs ? '?' + qs : ''}`, signal)
}

export function fetchArtistCandidateNext(params?: {
  min_score?: number
  artist?: string
  model?: string
}, signal?: AbortSignal): Promise<ArtistLabelerNextResponse & { model?: string }> {
  const qs = buildQuery(params)
  return apiFetch(`${BASE}/api/artist/candidates/next${qs ? '?' + qs : ''}`, signal)
}

export function artistLabelImage(imageId: number, verdict: string): Promise<{ ok: boolean }> {
  return apiPost(`${BASE}/api/artist/labeler/${imageId}`, { verdict })
}

export function artistUnlabelImage(imageId: number): Promise<{ ok: boolean }> {
  return apiDelete(`${BASE}/api/artist/labeler/${imageId}`)
}

export function fetchArtistLabelerStats(signal?: AbortSignal): Promise<ArtistLabelerStats> {
  return dedup('artist-labeler-stats', () => apiFetch(`${BASE}/api/artist/labeler/stats`, signal))
}

export function fetchArtistLabelerHistory(params?: {
  verdict?: string
  page?: number
  per_page?: number
}, signal?: AbortSignal): Promise<ArtistImagesResponse> {
  const qs = buildQuery(params)
  return apiFetch(`${BASE}/api/artist/labeler/history?${qs}`, signal)
}

export function getArtistExportUrl(verdict: string): string {
  return buildExportUrl('/api/artist/labeler/export', { verdict })
}

// --- Vision pre-scoring (score_crawler.py --pool artist subprocess) ---------

export interface ArtistScoreStatus {
  running: boolean
  finished: boolean
  exit_code: number | null
  log: string
}

export function startArtistScoring(model?: string): Promise<{ status: string; model?: string; error?: string }> {
  return apiPost(`${BASE}/api/artist/score/start`, model ? { model } : {})
}

export function fetchArtistScoreStatus(signal?: AbortSignal): Promise<ArtistScoreStatus> {
  return apiFetch(`${BASE}/api/artist/score/status`, signal)
}

export function stopArtistScoring(): Promise<{ stopped: boolean }> {
  return apiPost(`${BASE}/api/artist/score/stop`)
}

export interface ArtistScoreDistribution {
  model: string
  total_images: number
  scored: number
  pending_scored: number
  distribution: Record<string, number>
}

export function fetchArtistScoreDistribution(model?: string, signal?: AbortSignal): Promise<ArtistScoreDistribution> {
  const qs = buildQuery({ model })
  return apiFetch(`${BASE}/api/artist/score/distribution${qs ? '?' + qs : ''}`, signal)
}
