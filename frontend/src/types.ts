export type View = 'gallery' | 'novels' | 'labeler' | 'danbooru' | 'artists' | 'moss' | 'stats'
export type GalleryMode = 'infinite' | 'paged'
export type MediaFilter = '' | 'image' | 'video'
export type LabelerTab = 'review' | 'pair' | 'history' | 'stats'
export type DanbooruLabelerTab = 'review' | 'history' | 'stats' | 'recommended'

export interface ImageItem {
  id: number
  source: string
  source_id: string
  file_path: string
  url: string
  created_at: string
  date: string | null
  subfolder: string | null
  is_video: boolean
  is_animation?: boolean
  thumb_url: string
  vision_score?: number | null
  vision_scores?: Record<string, number>
}

export interface ImageDetail extends ImageItem {
  phash: string
}

export interface ImageListResponse {
  images: ImageItem[]
  total: number
  page: number
  per_page: number
  pages: number
}

export interface Stats {
  total: number
  total_db: number
  total_novels: number
  by_source: Record<string, number>
  by_date: Record<string, number>
  by_date_source: Record<string, Record<string, number>>
}

export interface NovelItem {
  id: number
  source: string
  source_id: string
  title: string
  author: string
  date: string | null
  url: string
  created_at: string
  text_length: number
  total_bookmarks: number
  total_view: number
  tags: string[]
  series_title: string | null
  r18: boolean
}

export interface NovelDetail extends NovelItem {
  text: string
  series_id: string | null
  caption: string
}

export interface NovelListResponse {
  novels: NovelItem[]
  total: number
  page: number
  per_page: number
  pages: number
}

// ---------------------------------------------------------------------------
// Labeler types (shared between local-gallery labeler and Danbooru labeler)
// ---------------------------------------------------------------------------

/**
 * Verdict values are the same on both labelers (matches backend regex
 * `^(liked|disliked|skipped)$`).
 */
export type LabelVerdict = 'liked' | 'disliked' | 'skipped'

export interface TagCount {
  tag: string
  count: number
}

/**
 * Generic paginated history response. Component code uses the concrete
 * specializations below; the generic exists so we don't repeat the
 * pagination shape twice.
 */
export interface PaginatedHistory<T> {
  images: T[]
  total: number
  page: number
  per_page: number
  pages: number
}

/**
 * Common labeler-stats fields. Concrete `LabelerStats` and
 * `DanbooruLabelerStats` extend this with their domain-specific buckets
 * (by_source vs by_rating, etc.) — those buckets are what the Stats UIs
 * actually visualize, so we keep two distinct types instead of forcing
 * a generic.
 */
export interface LabelerStatsBase {
  total_images: number
  liked: number
  disliked: number
  skipped: number
  total_labeled: number
  remaining: number
  top_tags: TagCount[]
}

// --- Local-gallery labeler ---------------------------------------------------

/**
 * Image payload returned by `/api/labeler/next`. Mirrors a subset of
 * `ImageItem` plus the labeler's lifecycle fields.
 */
export interface LabelerImage {
  id: number
  source: string
  source_id: string
  file_path: string
  url: string
  created_at: string
  date: string | null
  is_video: boolean
  is_animation?: boolean
  thumb_url: string
  vision_score: number | null
  vision_scores?: Record<string, number>
  score_model?: string
}

export interface LabelerNextResponse {
  image: LabelerImage | null
  remaining: number
  total_labeled: number
  strategy?: 'random' | 'uncertain' | 'high' | 'low'
}

export interface PairNextResponse {
  pair: { a: LabelerImage; b: LabelerImage } | null
  total_pairs: number
  detail?: string
}

export interface LabelerStats extends LabelerStatsBase {
  liked_by_source: Record<string, number>
  total_by_source: Record<string, number>
  labeled_by_source: Record<string, number>
  liked_top_auto_tags: TagCount[]
}

export interface LabeledImage extends LabelerImage {
  verdict: string
  tags: string[]
}

export type LabelerHistoryResponse = PaginatedHistory<LabeledImage>

// --- Danbooru labeler --------------------------------------------------------

export interface DanbooruImage {
  id: number
  ext: string
  score: number
  rating: string
  created_at: string
  file_size: number
  tags: string
  tag_categories: Record<string, string[]>
  is_video: boolean
  thumb_url: string
  preview_url: string
  video_url: string | null
  preference_score?: number | null
  aesthetic_score?: number | null
  tag_score?: number | null
}

export interface DanbooruLabelerNextResponse {
  image: DanbooruImage | null
  remaining: number
  total_labeled: number
}

export interface DanbooruLabelerStats extends LabelerStatsBase {
  liked_by_rating: Record<string, number>
  labeled_by_rating: Record<string, number>
  rating_distribution: Record<string, Record<string, number>>
  liked_top_danbooru_tags: TagCount[]
}

/**
 * Danbooru's labeled-image schema is intentionally *not* a structural
 * extension of `LabeledImage` — the storage shape differs (no source/url,
 * has ext/score/rating/preview_url/video_url, no vision_scores map).
 * Keeping a separate type preserves accuracy at the call sites.
 */
export interface DanbooruLabeledImage {
  id: number
  ext: string
  score: number
  rating: string
  danbooru_tags: string
  is_video: boolean
  thumb_url: string
  preview_url: string
  video_url: string | null
  verdict: string
  updated_at: string
  tags: string[]
  vision_score?: number | null
}

export type DanbooruLabelerHistoryResponse = PaginatedHistory<DanbooruLabeledImage>

export interface DanbooruRecommendedResponse extends PaginatedHistory<DanbooruLabeledImage & { preference_score: number }> {
  model_info: { auc: number; n_samples: number; model_type: string }
}

// ---------------------------------------------------------------------------
// MOSS-Image Dataset & VLM Caption Inspector types
// ---------------------------------------------------------------------------

export interface MossAudit {
  rating?: string
  is_single_clean_illustration?: boolean
  layout_issue?: string
  text_or_watermark?: string
  censor_type?: string
  anatomy_quality?: number
  audit_note?: string
}

export interface MossItem {
  uid: string
  pool: string
  source: string
  source_id: string
  tier: string
  width: number
  height: number
  aspect_ratio: number
  human_verdict: string
  pref_score: number | null
  ae_exp: number | null
  ae_label: string
  rating: string
  primary_artist: string
  artists: string[]
  characters: string[]
  general_tags: string[]
  vlm_model: string
  vlm_status: string
  caption_short: string
  caption_medium: string
  caption_long: string
  style_desc: string
  audit: MossAudit
  audit_passed_lora: boolean
  audit_passed_sft: boolean
  audit_reject_reasons: string[]
  created_at: string | null
  thumb_url: string
  image_url: string
}

export interface MossItemsResponse {
  items: MossItem[]
  total: number
  page: number
  per_page: number
  pages: number
}

export interface MossRecipeProgress {
  name: string
  label: string
  captioned: number
  total: number
  progress_pct: number
}

export interface MossStatsResponse {
  available: boolean
  db_path?: string
  total_items?: number
  captioned_ok?: number
  captioned_failed?: number
  clean_single?: number
  flagged_sft?: number
  flagged_lora?: number
  last_captioned_at?: string | null
  models?: { model_name: string; status: string; count: number }[]
  ratings?: Record<string, number>
  layouts?: Record<string, number>
  watermarks?: Record<string, number>
  censors?: Record<string, number>
  pools?: { pool: string; count: number }[]
  tiers?: { tier: string; count: number }[]
  recipes?: MossRecipeProgress[]
}

export interface MossVlmStatus {
  unit: string
  available: boolean
  state: 'running' | 'stopping' | 'starting' | 'stopped' | 'failed' | 'unavailable'
  active_state: string
  sub_state: string
  running: boolean
  stopping: boolean
  pid: number | null
  started_at: string | null
  default_model: string
  default_workers: number
  rate_img_per_min: number | null
  eta_hours: number | null
  last_log_line: string
  log_tail: string[]
  action?: string
}
