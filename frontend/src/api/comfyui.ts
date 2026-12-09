import { BASE, apiDelete, apiFetch, apiPost } from './core'

export type ComfyEndpointScope = 'local' | 'lan' | 'remote'

export interface ComfyEndpoint {
  id: string
  name: string
  url: string
  scope: ComfyEndpointScope
}

export interface ComfyWorkflowMeta {
  node_count: number
  placeholders: string[]
  has_load_image: boolean
  has_ksampler: boolean
}

export interface ComfyWorkflowDef {
  id: string
  name: string
  description: string
  mode: 'img2img' | 'txt2img' | 'upscale'
  builtin: boolean
  requires_image: boolean
  auto_patch?: boolean
  defaults?: {
    steps?: number
    cfg?: number
    denoise?: number
    width?: number
    height?: number
    sampler?: string
    scheduler?: string
    batch_size?: number
    upscale_by?: number
    upscale_model?: string
  }
  workflow_json?: Record<string, unknown>
  meta?: ComfyWorkflowMeta
}

export interface ComfyConfig {
  active_endpoint_id: string
  endpoints: ComfyEndpoint[]
  default_workflow_id: string
  default_checkpoint: string
  default_upscale_model: string
  default_negative_prompt: string
  builtin_workflows: ComfyWorkflowDef[]
  custom_workflows: ComfyWorkflowDef[]
}

export interface ComfyConfigUpdatePayload {
  active_endpoint_id?: string
  endpoints?: { id: string; name: string; url: string }[]
  default_workflow_id?: string
  default_checkpoint?: string
  default_upscale_model?: string
  default_negative_prompt?: string
}

export interface ComfyTestResult {
  ok: boolean
  endpoint_id: string
  url: string
  scope?: ComfyEndpointScope
  comfyui_version?: string
  device_name?: string
  vram_total_mb?: number | null
  vram_free_mb?: number | null
  queue_running?: number
  queue_pending?: number
  error?: string
}

export interface ComfyModelsResponse {
  ok: boolean
  endpoint_id: string
  url: string
  error?: string
  checkpoints: string[]
  samplers: string[]
  schedulers: string[]
  upscale_models: string[]
}

export interface ComfyImageSource {
  kind: 'crawler' | 'artist' | 'moss' | 'danbooru'
  file_path?: string
  artist_image_id?: number
  moss_uid?: string
  danbooru_id?: number
  ext?: string
}

export interface ComfyGeneratePayload {
  endpoint_id?: string
  endpoint_url?: string
  workflow_id: string
  prompt: string
  negative_prompt?: string
  checkpoint?: string
  upscale_model?: string
  steps?: number
  cfg?: number
  denoise?: number
  width?: number
  height?: number
  sampler?: string
  scheduler?: string
  seed?: number
  batch_size?: number
  upscale_by?: number
  image_source?: ComfyImageSource | null
  source_label?: string
}

export interface ComfyJobOutput {
  filename: string
  subfolder: string
  type: string
  view_url: string
}

export interface ComfyJob {
  prompt_id: string
  endpoint_id: string
  endpoint_url: string
  workflow_id: string
  workflow_name: string
  prompt: string
  source_label: string
  seed: number
  checkpoint: string
  uploaded_image: string | null
  status: 'queued' | 'running' | 'completed' | 'error' | 'cancelled'
  queue_position: number | null
  outputs: ComfyJobOutput[]
  error: string | null
  created_at: number
  poll_error?: string
}

export interface CustomWorkflowSavePayload {
  id?: string
  name: string
  description?: string
  mode: 'img2img' | 'txt2img' | 'upscale'
  requires_image?: boolean | null
  auto_patch?: boolean
  workflow_json: Record<string, unknown>
}

export async function fetchComfyConfig(signal?: AbortSignal): Promise<ComfyConfig> {
  return apiFetch(`${BASE}/api/comfyui/config`, signal)
}

export async function updateComfyConfig(payload: ComfyConfigUpdatePayload): Promise<ComfyConfig> {
  return apiPost(`${BASE}/api/comfyui/config`, payload)
}

export async function testComfyConnection(payload?: { endpoint_id?: string; url?: string }): Promise<ComfyTestResult> {
  return apiPost(`${BASE}/api/comfyui/test`, payload ?? {})
}

export async function fetchComfyModels(endpointId?: string, signal?: AbortSignal): Promise<ComfyModelsResponse> {
  const qs = endpointId ? `?endpoint_id=${encodeURIComponent(endpointId)}` : ''
  return apiFetch(`${BASE}/api/comfyui/models${qs}`, signal)
}

export async function saveComfyWorkflow(
  payload: CustomWorkflowSavePayload,
): Promise<{ workflow: ComfyWorkflowDef; config: ComfyConfig }> {
  return apiPost(`${BASE}/api/comfyui/workflows`, payload)
}

export async function deleteComfyWorkflow(
  workflowId: string,
): Promise<{ deleted: string; config: ComfyConfig }> {
  return apiDelete(`${BASE}/api/comfyui/workflows/${encodeURIComponent(workflowId)}`)
}

export async function generateWithComfy(payload: ComfyGeneratePayload): Promise<ComfyJob> {
  return apiPost(`${BASE}/api/comfyui/generate`, payload)
}

export async function fetchComfyJobs(signal?: AbortSignal): Promise<{ jobs: ComfyJob[] }> {
  return apiFetch(`${BASE}/api/comfyui/jobs`, signal)
}

export async function fetchComfyJobStatus(promptId: string, signal?: AbortSignal): Promise<ComfyJob> {
  return apiFetch(`${BASE}/api/comfyui/jobs/${encodeURIComponent(promptId)}`, signal)
}

export async function cancelComfyJob(promptId: string): Promise<ComfyJob> {
  return apiPost(`${BASE}/api/comfyui/jobs/${encodeURIComponent(promptId)}/cancel`)
}
