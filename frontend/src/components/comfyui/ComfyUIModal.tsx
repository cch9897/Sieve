import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  cancelComfyJob,
  fetchComfyModels,
  generateWithComfy,
  testComfyConnection,
  updateComfyConfig,
  type ComfyEndpointScope,
  type ComfyModelsResponse,
  type ComfyTestResult,
  type ComfyWorkflowDef,
} from '../../api'
import { useComfyUI, type ComfyModalTab } from '../../hooks/useComfyUI'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { ToastContext } from '../../hooks/useToast'
import Spinner from '../Spinner'
import {
  IconBolt,
  IconExternalLink,
  IconRefresh,
  IconServer,
  IconSparkles,
  IconWorkflow,
} from '../icons'
import JobsTab from './JobsTab'
import ServersTab from './ServersTab'
import WorkflowsTab from './WorkflowsTab'

const RESOLUTION_PRESETS = [
  { label: '832×1216 竖图', w: 832, h: 1216 },
  { label: '1216×832 横图', w: 1216, h: 832 },
  { label: '1024×1024 方图', w: 1024, h: 1024 },
  { label: '768×1152 竖图', w: 768, h: 1152 },
]

const SCOPE_LABELS: Record<ComfyEndpointScope, string> = {
  local: '本机',
  lan: '内网',
  remote: '远程',
}

export default function ComfyUIModal() {
  const comfy = useComfyUI()
  const toastCtx = useContext(ToastContext)
  const isOpen = comfy?.isOpen ?? false
  const trapRef = useFocusTrap(isOpen)

  const [tab, setTab] = useState<ComfyModalTab>('generate')
  const [selectedEndpointId, setSelectedEndpointId] = useState<string>('')
  const [workflowId, setWorkflowId] = useState<string>('img2img')
  const [prompt, setPrompt] = useState<string>('')
  const [negativePrompt, setNegativePrompt] = useState<string>('')
  const [checkpoint, setCheckpoint] = useState<string>('')
  const [upscaleModel, setUpscaleModel] = useState<string>('')
  const [steps, setSteps] = useState<number>(24)
  const [cfgScale, setCfgScale] = useState<number>(6.5)
  const [denoise, setDenoise] = useState<number>(0.55)
  const [width, setWidth] = useState<number>(832)
  const [height, setHeight] = useState<number>(1216)
  const [sampler, setSampler] = useState<string>('euler_ancestral')
  const [scheduler, setScheduler] = useState<string>('normal')
  const [seed, setSeed] = useState<number>(-1)
  const [batchSize, setBatchSize] = useState<number>(1)
  const [upscaleBy, setUpscaleBy] = useState<number>(1.5)

  const [modelsInfo, setModelsInfo] = useState<ComfyModelsResponse | null>(null)
  const [modelsLoading, setModelsLoading] = useState(false)
  const [quickTest, setQuickTest] = useState<ComfyTestResult | null>(null)
  const [testingConn, setTestingConn] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [lastPromptId, setLastPromptId] = useState<string | null>(null)

  const showToast = useCallback(
    (msg: string, kind: 'success' | 'error' | 'info' | 'warning' = 'info') => {
      toastCtx?.toast(msg, kind)
    },
    [toastCtx],
  )

  const config = comfy?.config ?? null
  const payload = comfy?.payload ?? null
  const jobs = comfy?.jobs ?? []

  const allWorkflows = useMemo<ComfyWorkflowDef[]>(() => {
    if (!config) return []
    return [...config.builtin_workflows, ...config.custom_workflows]
  }, [config])

  const activeWorkflow = useMemo(
    () => allWorkflows.find(w => w.id === workflowId) ?? allWorkflows[0] ?? null,
    [allWorkflows, workflowId],
  )

  // Apply workflow defaults when switching built-in workflows
  const applyWorkflowDefaults = useCallback((wf: ComfyWorkflowDef) => {
    setWorkflowId(wf.id)
    setSubmitError(null)
    if (wf.defaults) {
      if (wf.defaults.steps !== undefined) setSteps(wf.defaults.steps)
      if (wf.defaults.cfg !== undefined) setCfgScale(wf.defaults.cfg)
      if (wf.defaults.denoise !== undefined) setDenoise(wf.defaults.denoise)
      if (wf.defaults.width !== undefined) setWidth(wf.defaults.width)
      if (wf.defaults.height !== undefined) setHeight(wf.defaults.height)
      if (wf.defaults.sampler !== undefined) setSampler(wf.defaults.sampler)
      if (wf.defaults.scheduler !== undefined) setScheduler(wf.defaults.scheduler)
      if (wf.defaults.batch_size !== undefined) setBatchSize(wf.defaults.batch_size)
      if (wf.defaults.upscale_by !== undefined) setUpscaleBy(wf.defaults.upscale_by)
    }
  }, [])

  // Sync form state whenever modal opens with a new payload
  useEffect(() => {
    if (!isOpen) return
    setTab(payload?.initialTab ?? 'generate')
    setPrompt(payload?.prompt ?? '')
    setSubmitError(null)
    setLastPromptId(null)
    const targetWfId =
      payload?.workflowId ??
      (payload?.imageSource ? config?.default_workflow_id || 'img2img' : 'txt2img')
    const matched = allWorkflows.find(w => w.id === targetWfId)
    if (matched) {
      applyWorkflowDefaults(matched)
    } else {
      setWorkflowId(targetWfId)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, payload])

  // Sync endpoint & defaults once config loads
  useEffect(() => {
    if (!config) return
    setSelectedEndpointId(prev =>
      prev && config.endpoints.some(ep => ep.id === prev) ? prev : config.active_endpoint_id,
    )
    setNegativePrompt(prev => (prev ? prev : config.default_negative_prompt))
    setCheckpoint(prev => (prev ? prev : config.default_checkpoint))
    setUpscaleModel(prev => (prev ? prev : config.default_upscale_model))
  }, [config])

  // Fetch available models/samplers whenever the selected endpoint changes while open
  const loadModels = useCallback(async (epId: string) => {
    if (!epId) return
    setModelsLoading(true)
    try {
      const res = await fetchComfyModels(epId)
      setModelsInfo(res)
      if (res.ok) {
        if (res.checkpoints.length > 0) {
          setCheckpoint(prev => (prev && res.checkpoints.includes(prev) ? prev : res.checkpoints[0]))
        }
        if (res.upscale_models.length > 0) {
          setUpscaleModel(prev =>
            prev && res.upscale_models.includes(prev) ? prev : res.upscale_models[0],
          )
        }
      }
    } catch {
      setModelsInfo(null)
    } finally {
      setModelsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!isOpen || !selectedEndpointId) return
    setQuickTest(null)
    void loadModels(selectedEndpointId)
  }, [isOpen, selectedEndpointId, loadModels])

  // Close only this modal on Escape (stop propagation so underlying Lightbox stays open)
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        comfy?.closeModal()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [isOpen, comfy])

  if (!comfy || !isOpen) return null

  const currentEndpoint =
    config?.endpoints.find(ep => ep.id === selectedEndpointId) ?? config?.endpoints[0] ?? null
  const latestJob = lastPromptId ? jobs.find(j => j.prompt_id === lastPromptId) ?? null : null

  const handleQuickTest = async () => {
    if (!currentEndpoint) return
    setTestingConn(true)
    try {
      const res = await testComfyConnection({ endpoint_id: currentEndpoint.id })
      setQuickTest(res)
      if (res.ok) {
        void loadModels(currentEndpoint.id)
      }
    } catch (e) {
      setQuickTest({
        ok: false,
        endpoint_id: currentEndpoint.id,
        url: currentEndpoint.url,
        error: e instanceof Error ? e.message : '连接失败',
      })
    } finally {
      setTestingConn(false)
    }
  }

  const handleSaveDefaults = async () => {
    try {
      const updated = await updateComfyConfig({
        active_endpoint_id: selectedEndpointId || undefined,
        default_checkpoint: checkpoint,
        default_upscale_model: upscaleModel,
        default_negative_prompt: negativePrompt,
      })
      comfy.setConfig(updated)
      showToast('已保存当前默认模型与负面词', 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存默认设置失败', 'error')
    }
  }

  const handleSubmit = async () => {
    if (!activeWorkflow) return
    if (activeWorkflow.requires_image && !payload?.imageSource) {
      setSubmitError(`工作流「${activeWorkflow.name}」需要源图片，请从图库或标注详情打开，或切换为「同标签文生图」。`)
      return
    }
    setSubmitting(true)
    setSubmitError(null)
    try {
      const job = await generateWithComfy({
        endpoint_id: selectedEndpointId || undefined,
        workflow_id: activeWorkflow.id,
        prompt,
        negative_prompt: negativePrompt,
        checkpoint,
        upscale_model: upscaleModel,
        steps,
        cfg: cfgScale,
        denoise,
        width,
        height,
        sampler,
        scheduler,
        seed,
        batch_size: batchSize,
        upscale_by: upscaleBy,
        image_source: payload?.imageSource ?? null,
        source_label: payload?.sourceLabel ?? '',
      })
      comfy.addJob(job)
      setLastPromptId(job.prompt_id)
      showToast(`已发送到 ComfyUI（${currentEndpoint?.name ?? job.endpoint_url}）`, 'success')
    } catch (e) {
      const msg = e instanceof Error ? e.message : '提交生成失败'
      setSubmitError(msg)
      showToast(msg, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const showCheckpoint =
    !activeWorkflow || activeWorkflow.id !== 'model_upscale'
  const showUpscaleModel = activeWorkflow?.id === 'model_upscale'
  const showPrompts = !activeWorkflow || activeWorkflow.id !== 'model_upscale'
  const showDenoise =
    !activeWorkflow ||
    activeWorkflow.id === 'img2img' ||
    activeWorkflow.id === 'upscale_refine' ||
    !activeWorkflow.builtin
  const showDimensions =
    !activeWorkflow || activeWorkflow.id === 'txt2img' || !activeWorkflow.builtin
  const showUpscaleFactor = activeWorkflow?.id === 'upscale_refine'
  const showSampling = !activeWorkflow || activeWorkflow.id !== 'model_upscale'

  return (
    <div
      data-comfy-modal="true"
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/75 p-2 backdrop-blur-md md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="ComfyUI 生成工作台"
      onClick={comfy.closeModal}
    >
      <div
        ref={trapRef}
        className="editorial-panel flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-ed-xl shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 md:px-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-ed-sm border border-[rgb(var(--accent-rgb)/0.40)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <IconSparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="editorial-title text-lg leading-tight text-[var(--text)]">ComfyUI 生成工作台</h2>
              <p className="text-[11px] text-[var(--muted)]">
                支持本机与内网 ComfyUI 服务器 · 内置与自定义 API 工作流
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {config && (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="选择 ComfyUI 服务器"
                  value={selectedEndpointId}
                  onChange={e => setSelectedEndpointId(e.target.value)}
                  className="rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                >
                  {config.endpoints.map(ep => (
                    <option key={ep.id} value={ep.id}>
                      [{SCOPE_LABELS[ep.scope]}] {ep.name} ({ep.url})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={testingConn}
                  onClick={handleQuickTest}
                  title="测试当前 ComfyUI 服务器连接"
                  className="btn inline-flex items-center gap-1 px-2 py-1.5 text-xs"
                >
                  <IconBolt className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{testingConn ? '测试中…' : '测试'}</span>
                </button>
                {currentEndpoint && (
                  <a
                    href={currentEndpoint.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`打开 ${currentEndpoint.url}`}
                    className="btn inline-flex items-center px-2 py-1.5 text-xs"
                  >
                    <IconExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={comfy.closeModal}
              aria-label="关闭 ComfyUI 工作台"
              className="btn px-2.5 py-1.5 text-xs"
            >
              关闭
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--line)] bg-black/15 px-4 py-2 md:px-5">
          {(
            [
              { key: 'generate', label: '生成发送', icon: <IconSparkles className="h-3.5 w-3.5" /> },
              {
                key: 'workflows',
                label: `工作流 (${allWorkflows.length})`,
                icon: <IconWorkflow className="h-3.5 w-3.5" />,
              },
              {
                key: 'servers',
                label: `服务器地址 (${config?.endpoints.length ?? 0})`,
                icon: <IconServer className="h-3.5 w-3.5" />,
              },
              {
                key: 'jobs',
                label: `任务队列${comfy.activeJobCount > 0 ? ` (${comfy.activeJobCount} 进行中)` : jobs.length > 0 ? ` (${jobs.length})` : ''}`,
                icon: <IconBolt className="h-3.5 w-3.5" />,
              },
            ] as const
          ).map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={[
                'inline-flex items-center gap-1.5 rounded-ed-sm border px-3 py-1.5 text-xs transition-colors',
                tab === item.key
                  ? 'border-[rgb(var(--accent-rgb)/0.50)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                  : 'border-transparent text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 md:p-5">
          {!config ? (
            comfy.configError ? (
              <div className="flex h-48 flex-col items-center justify-center gap-3 text-center">
                <div className="max-w-md rounded-ed-md border border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)]">
                  {comfy.configError}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void comfy.refreshConfig()
                    void comfy.refreshJobs()
                  }}
                  className="btn btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                >
                  <IconRefresh className="h-3.5 w-3.5" />
                  重新加载
                </button>
              </div>
            ) : (
              <div className="flex h-48 items-center justify-center">
                <Spinner size="md" />
              </div>
            )
          ) : tab === 'servers' ? (
            <ServersTab config={config} onConfigChange={comfy.setConfig} onToast={showToast} />
          ) : tab === 'workflows' ? (
            <WorkflowsTab config={config} onConfigChange={comfy.setConfig} onToast={showToast} />
          ) : tab === 'jobs' ? (
            <JobsTab
              jobs={jobs}
              onJobUpdated={comfy.updateJob}
              onRefresh={() => { void comfy.refreshJobs() }}
              onToast={showToast}
            />
          ) : (
            <div className="space-y-4">
              {quickTest && (
                <div
                  className={[
                    'rounded-ed-sm border px-3 py-2 text-xs',
                    quickTest.ok
                      ? 'border-[rgb(var(--success-rgb)/0.35)] bg-[var(--success-soft)] text-[var(--success)]'
                      : 'border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] text-[var(--danger)]',
                  ].join(' ')}
                >
                  {quickTest.ok
                    ? `✓ 已连接 ${quickTest.url}${quickTest.device_name ? ` · ${quickTest.device_name}` : ''}${quickTest.vram_total_mb ? ` · 显存 ${quickTest.vram_free_mb ?? '?'}/${quickTest.vram_total_mb}MB` : ''}`
                    : `✕ 连接失败 (${quickTest.url}): ${quickTest.error}`}
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
                {/* Left: source image + workflow selector */}
                <div className="space-y-3">
                  {payload?.previewUrl && (
                    <div className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-2.5">
                      <div className="micro-label mb-1.5">源图参考</div>
                      <img
                        src={payload.previewUrl}
                        alt={payload.sourceLabel || '源图预览'}
                        className="max-h-48 w-full rounded-ed-sm bg-black/30 object-contain"
                      />
                      {payload.sourceLabel && (
                        <div className="mt-1.5 truncate text-[11px] text-[var(--muted)]">
                          {payload.sourceLabel}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="micro-label">选择工作流</span>
                      <button
                        type="button"
                        onClick={() => setTab('workflows')}
                        className="text-[11px] text-[var(--accent)] hover:underline"
                      >
                        导入自定义…
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {allWorkflows.map(wf => {
                        const selected = wf.id === activeWorkflow?.id
                        const missingImg = wf.requires_image && !payload?.imageSource
                        return (
                          <button
                            key={wf.id}
                            type="button"
                            onClick={() => applyWorkflowDefaults(wf)}
                            className={[
                              'w-full rounded-ed-md border p-2.5 text-left transition-colors',
                              selected
                                ? 'border-[rgb(var(--accent-rgb)/0.55)] bg-[var(--accent-soft)]'
                                : 'border-[var(--line)] bg-ed-surface hover:border-[var(--line-strong)]',
                              missingImg ? 'opacity-65' : '',
                            ].join(' ')}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-medium text-[var(--text)]">{wf.name}</span>
                              <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                                {wf.builtin ? (wf.requires_image ? '图' : '文') : '自定义'}
                              </span>
                            </div>
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--muted)]">
                              {wf.description || (wf.meta ? `${wf.meta.node_count} 节点` : '')}
                            </p>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {/* Right: parameters & submit */}
                <div className="space-y-3.5">
                  {showPrompts && (
                    <div className="space-y-2.5">
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label htmlFor="comfy-prompt" className="micro-label">
                            正向提示词 (Prompt)
                          </label>
                          {prompt && (
                            <button
                              type="button"
                              onClick={() => setPrompt('')}
                              className="text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                            >
                              清空
                            </button>
                          )}
                        </div>
                        <textarea
                          id="comfy-prompt"
                          rows={4}
                          value={prompt}
                          onChange={e => setPrompt(e.target.value)}
                          placeholder="输入标签或自然语言描述（从图片打开时会自动填充标签/VLM 描述）"
                          className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] p-2.5 text-sm text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor="comfy-neg-prompt" className="micro-label block mb-1">
                          负面提示词 (Negative Prompt)
                        </label>
                        <textarea
                          id="comfy-neg-prompt"
                          rows={2}
                          value={negativePrompt}
                          onChange={e => setNegativePrompt(e.target.value)}
                          className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] p-2 text-xs text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* Checkpoint / Upscale Model */}
                  <div className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="micro-label">模型与采样参数</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={modelsLoading}
                          onClick={() => void loadModels(selectedEndpointId)}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          <IconRefresh className={`h-3 w-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                          拉取远端模型列表
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveDefaults}
                          className="text-[11px] text-[var(--accent)] hover:underline"
                        >
                          设为默认
                        </button>
                      </div>
                    </div>

                    {modelsInfo && !modelsInfo.ok && (
                      <div className="rounded-ed-sm border border-[rgb(var(--warning-rgb)/0.35)] bg-[var(--warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--warning)]">
                        暂未连上 {modelsInfo.url}（可点击右上角「服务器地址」配置内网地址，或手动输入模型名）
                      </div>
                    )}

                    {showCheckpoint && (
                      <div>
                        <label htmlFor="comfy-checkpoint" className="micro-label block mb-1">
                          Checkpoint 模型
                        </label>
                        {modelsInfo?.checkpoints && modelsInfo.checkpoints.length > 0 ? (
                          <select
                            id="comfy-checkpoint"
                            value={checkpoint}
                            onChange={e => setCheckpoint(e.target.value)}
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                          >
                            {!modelsInfo.checkpoints.includes(checkpoint) && checkpoint && (
                              <option value={checkpoint}>{checkpoint}</option>
                            )}
                            {modelsInfo.checkpoints.map(c => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id="comfy-checkpoint"
                            type="text"
                            value={checkpoint}
                            onChange={e => setCheckpoint(e.target.value)}
                            placeholder="留空则在提交时自动选用 ComfyUI 第一个 Checkpoint"
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
                          />
                        )}
                      </div>
                    )}

                    {showUpscaleModel && (
                      <div>
                        <label htmlFor="comfy-upscale-model" className="micro-label block mb-1">
                          超分模型 (Upscale Model)
                        </label>
                        {modelsInfo?.upscale_models && modelsInfo.upscale_models.length > 0 ? (
                          <select
                            id="comfy-upscale-model"
                            value={upscaleModel}
                            onChange={e => setUpscaleModel(e.target.value)}
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                          >
                            {modelsInfo.upscale_models.map(m => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id="comfy-upscale-model"
                            type="text"
                            value={upscaleModel}
                            onChange={e => setUpscaleModel(e.target.value)}
                            placeholder="例如：4x-UltraSharp.pth 或 RealESRGAN_x4plus_anime_6B.pth"
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:border-[var(--line-strong)] focus:outline-none"
                          />
                        )}
                      </div>
                    )}

                    {showDimensions && (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {RESOLUTION_PRESETS.map(p => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => {
                                setWidth(p.w)
                                setHeight(p.h)
                              }}
                              className={[
                                'rounded-ed-sm border px-2 py-0.5 text-[11px] transition-colors',
                                width === p.w && height === p.h
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]',
                              ].join(' ')}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label htmlFor="comfy-width" className="micro-label block mb-0.5">
                              宽 (Width)
                            </label>
                            <input
                              id="comfy-width"
                              type="number"
                              min={128}
                              max={4096}
                              step={64}
                              value={width}
                              onChange={e => setWidth(Number(e.target.value) || 832)}
                              className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1 text-xs text-[var(--text)]"
                            />
                          </div>
                          <div>
                            <label htmlFor="comfy-height" className="micro-label block mb-0.5">
                              高 (Height)
                            </label>
                            <input
                              id="comfy-height"
                              type="number"
                              min={128}
                              max={4096}
                              step={64}
                              value={height}
                              onChange={e => setHeight(Number(e.target.value) || 1216)}
                              className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2.5 py-1 text-xs text-[var(--text)]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {showUpscaleFactor && (
                      <div>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="micro-label">放大倍率</span>
                          <span className="numeric font-mono text-[var(--text)]">{upscaleBy.toFixed(2)}×</span>
                        </div>
                        <input
                          type="range"
                          min={1.1}
                          max={3.0}
                          step={0.05}
                          value={upscaleBy}
                          onChange={e => setUpscaleBy(Number(e.target.value))}
                          className="w-full accent-[var(--accent)]"
                        />
                      </div>
                    )}

                    {showDenoise && (
                      <div>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="micro-label">重绘幅度 (Denoise)</span>
                          <span className="numeric font-mono text-[var(--text)]">{denoise.toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min={0.05}
                          max={1.0}
                          step={0.05}
                          value={denoise}
                          onChange={e => setDenoise(Number(e.target.value))}
                          className="w-full accent-[var(--accent)]"
                        />
                      </div>
                    )}

                    {showSampling && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div>
                          <label htmlFor="comfy-steps" className="micro-label block mb-0.5">
                            Steps
                          </label>
                          <input
                            id="comfy-steps"
                            type="number"
                            min={1}
                            max={150}
                            value={steps}
                            onChange={e => setSteps(Number(e.target.value) || 20)}
                            className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          />
                        </div>
                        <div>
                          <label htmlFor="comfy-cfg" className="micro-label block mb-0.5">
                            CFG
                          </label>
                          <input
                            id="comfy-cfg"
                            type="number"
                            min={1}
                            max={30}
                            step={0.5}
                            value={cfgScale}
                            onChange={e => setCfgScale(Number(e.target.value) || 6.5)}
                            className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          />
                        </div>
                        <div>
                          <label htmlFor="comfy-seed" className="micro-label block mb-0.5">
                            Seed (-1随机)
                          </label>
                          <input
                            id="comfy-seed"
                            type="number"
                            value={seed}
                            onChange={e => setSeed(Number(e.target.value))}
                            className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          />
                        </div>
                        <div>
                          <label htmlFor="comfy-batch" className="micro-label block mb-0.5">
                            张数 (Batch)
                          </label>
                          <input
                            id="comfy-batch"
                            type="number"
                            min={1}
                            max={4}
                            value={batchSize}
                            onChange={e => setBatchSize(Math.max(1, Math.min(4, Number(e.target.value) || 1)))}
                            className="numeric w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          />
                        </div>

                        <div className="col-span-2">
                          <label htmlFor="comfy-sampler" className="micro-label block mb-0.5">
                            Sampler
                          </label>
                          <select
                            id="comfy-sampler"
                            value={sampler}
                            onChange={e => setSampler(e.target.value)}
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          >
                            {(modelsInfo?.samplers?.length
                              ? modelsInfo.samplers
                              : ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_sde', 'dpmpp_2m_sde']
                            ).map(s => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="col-span-2">
                          <label htmlFor="comfy-scheduler" className="micro-label block mb-0.5">
                            Scheduler
                          </label>
                          <select
                            id="comfy-scheduler"
                            value={scheduler}
                            onChange={e => setScheduler(e.target.value)}
                            className="w-full rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)]"
                          >
                            {(modelsInfo?.schedulers?.length
                              ? modelsInfo.schedulers
                              : ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple']
                            ).map(s => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>

                  {submitError && (
                    <div className="rounded-ed-sm border border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                      {submitError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting || !activeWorkflow}
                      onClick={handleSubmit}
                      className="btn btn-primary press inline-flex flex-1 items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium disabled:opacity-50"
                    >
                      <IconSparkles className="h-4 w-4" />
                      <span>
                        {submitting
                          ? '正在发送到 ComfyUI…'
                          : `发送到 ${currentEndpoint?.name ?? 'ComfyUI'} 生成`}
                      </span>
                    </button>
                  </div>

                  {/* Live status & output preview for the just-submitted job */}
                  {latestJob && (
                    <div className="rounded-ed-lg border border-[var(--line-strong)] bg-ed-surface p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          {(latestJob.status === 'queued' || latestJob.status === 'running') && (
                            <Spinner size="sm" />
                          )}
                          <span className="font-medium text-[var(--text)]">
                            {latestJob.status === 'queued'
                              ? `已入队${latestJob.queue_position ? `（排第 ${latestJob.queue_position} 位）` : ''}…`
                              : latestJob.status === 'running'
                                ? 'ComfyUI 正在生成中…'
                                : latestJob.status === 'completed'
                                  ? `生成完成（${latestJob.outputs.length} 张）`
                                  : latestJob.status === 'cancelled'
                                    ? '任务已取消'
                                    : `生成失败: ${latestJob.error || '未知错误'}`}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-[var(--muted)]">
                            seed {latestJob.seed}
                          </span>
                          {(latestJob.status === 'queued' || latestJob.status === 'running') && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const cancelled = await cancelComfyJob(latestJob.prompt_id)
                                  comfy.updateJob(cancelled)
                                } catch {
                                  // ignore
                                }
                              }}
                              className="btn px-2 py-0.5 text-[11px] text-[var(--danger)]"
                            >
                              取消
                            </button>
                          )}
                        </div>
                      </div>

                      {latestJob.outputs.length > 0 && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {latestJob.outputs.map(out => (
                            <a
                              key={out.filename}
                              href={out.view_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group overflow-hidden rounded-ed-md border border-[var(--line)] bg-black/30"
                            >
                              <img
                                src={out.view_url}
                                alt={out.filename}
                                className="max-h-56 w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                              />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
