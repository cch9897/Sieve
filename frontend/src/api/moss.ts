import { apiFetch, apiPost, buildQuery } from './core'
import type { MossItemsResponse, MossStatsResponse, MossVlmStatus } from '../types'

export interface MossItemsParams {
  page?: number
  per_page?: number
  status?: 'captioned' | 'clean' | 'flagged' | 'failed' | 'all'
  model?: string
  pool?: string
  tier?: string
  rating?: string
  audit_issue?: '' | 'layout' | 'watermark' | 'censor' | 'low_anatomy'
  q?: string
  sort?: 'recent' | 'pref_desc' | 'ae_desc' | 'random'
}

export function fetchMossStats(model = '', signal?: AbortSignal): Promise<MossStatsResponse> {
  const qs = buildQuery({ model })
  const url = qs ? `/api/moss/stats?${qs}` : '/api/moss/stats'
  return apiFetch<MossStatsResponse>(url, signal)
}

export function fetchMossItems(
  params: MossItemsParams = {},
  signal?: AbortSignal,
): Promise<MossItemsResponse> {
  const qs = buildQuery({
    page: params.page ?? 1,
    per_page: params.per_page ?? 20,
    status: params.status ?? 'captioned',
    model: params.model,
    pool: params.pool,
    tier: params.tier,
    rating: params.rating,
    audit_issue: params.audit_issue,
    q: params.q,
    sort: params.sort ?? 'recent',
  })
  return apiFetch<MossItemsResponse>(`/api/moss/items?${qs}`, signal)
}

export function fetchMossVlmStatus(signal?: AbortSignal): Promise<MossVlmStatus> {
  return apiFetch<MossVlmStatus>('/api/moss/vlm/status', signal)
}

export function pauseMossVlm(): Promise<MossVlmStatus> {
  return apiPost<MossVlmStatus>('/api/moss/vlm/pause', {})
}

export function resumeMossVlm(params?: {
  model?: string
  workers?: number
  recipe?: string
  force_model?: boolean
}): Promise<MossVlmStatus> {
  return apiPost<MossVlmStatus>('/api/moss/vlm/resume', params ?? {})
}
