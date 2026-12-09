import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import {
  fetchComfyConfig,
  fetchComfyJobStatus,
  fetchComfyJobs,
  type ComfyConfig,
  type ComfyImageSource,
  type ComfyJob,
} from '../api'
import { ToastContext } from './useToast'

export type ComfyModalTab = 'generate' | 'workflows' | 'servers' | 'jobs'

export interface ComfySendPayload {
  imageSource?: ComfyImageSource
  previewUrl?: string
  sourceLabel?: string
  prompt?: string
  workflowId?: string
  initialTab?: ComfyModalTab
}

export interface ComfyUIContextValue {
  isOpen: boolean
  payload: ComfySendPayload | null
  openModal: (payload?: ComfySendPayload) => void
  closeModal: () => void
  config: ComfyConfig | null
  configLoading: boolean
  configError: string | null
  setConfig: Dispatch<SetStateAction<ComfyConfig | null>>
  refreshConfig: () => Promise<ComfyConfig | null>
  jobs: ComfyJob[]
  activeJobCount: number
  addJob: (job: ComfyJob) => void
  updateJob: (job: ComfyJob) => void
  refreshJobs: () => Promise<void>
}

export const ComfyUIContext = createContext<ComfyUIContextValue | null>(null)

export function ComfyUIProvider({ children }: { children: ReactNode }) {
  const toastCtx = useContext(ToastContext)
  const [isOpen, setIsOpen] = useState(false)
  const [payload, setPayload] = useState<ComfySendPayload | null>(null)
  const [config, setConfig] = useState<ComfyConfig | null>(null)
  const [configLoading, setConfigLoading] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)
  const [jobs, setJobs] = useState<ComfyJob[]>([])
  const notifiedIdsRef = useRef<Set<string>>(new Set())

  const refreshConfig = useCallback(async (): Promise<ComfyConfig | null> => {
    setConfigLoading(true)
    setConfigError(null)
    try {
      const cfg = await fetchComfyConfig()
      if (!cfg || !Array.isArray(cfg.endpoints)) {
        throw new Error('后端未返回有效的 ComfyUI 配置（请确认后端服务已重启到最新版本）')
      }
      setConfig(cfg)
      return cfg
    } catch (e) {
      const msg = e instanceof Error ? e.message : '加载 ComfyUI 配置失败'
      setConfigError(
        msg.includes('Unexpected token') || msg.includes('JSON')
          ? '后端尚未加载 ComfyUI 接口，请重启 Sieve 后端服务后重试'
          : msg,
      )
      return null
    } finally {
      setConfigLoading(false)
    }
  }, [])

  const refreshJobs = useCallback(async () => {
    try {
      const res = await fetchComfyJobs()
      setJobs(res.jobs)
    } catch {
      // ignore transient error
    }
  }, [])

  const openModal = useCallback((nextPayload?: ComfySendPayload) => {
    setPayload(nextPayload ?? {})
    setIsOpen(true)
  }, [])

  const closeModal = useCallback(() => {
    setIsOpen(false)
  }, [])

  const addJob = useCallback((job: ComfyJob) => {
    setJobs(prev => [job, ...prev.filter(j => j.prompt_id !== job.prompt_id)].slice(0, 50))
  }, [])

  const updateJob = useCallback((job: ComfyJob) => {
    setJobs(prev => {
      const idx = prev.findIndex(j => j.prompt_id === job.prompt_id)
      if (idx === -1) return [job, ...prev].slice(0, 50)
      const next = [...prev]
      next[idx] = job
      return next
    })
  }, [])

  // Lazily load config & jobs when modal first opens
  useEffect(() => {
    if (!isOpen) return
    if (!config) {
      void refreshConfig()
    }
    void refreshJobs()
  }, [isOpen, config, refreshConfig, refreshJobs])

  const activeJobs = useMemo(
    () => jobs.filter(j => j.status === 'queued' || j.status === 'running'),
    [jobs],
  )
  const activeJobCount = activeJobs.length

  // Poll active jobs every 2 seconds while any job is queued or running
  useEffect(() => {
    if (activeJobs.length === 0) return
    let cancelled = false

    const poll = async () => {
      const results = await Promise.allSettled(
        activeJobs.map(j => fetchComfyJobStatus(j.prompt_id)),
      )
      if (cancelled) return
      for (const r of results) {
        if (r.status !== 'fulfilled') continue
        const updated = r.value
        updateJob(updated)
        if (
          (updated.status === 'completed' || updated.status === 'error') &&
          !notifiedIdsRef.current.has(updated.prompt_id)
        ) {
          notifiedIdsRef.current.add(updated.prompt_id)
          if (updated.status === 'completed') {
            toastCtx?.toast(
              `ComfyUI「${updated.workflow_name}」生成完成（${updated.outputs.length} 张）`,
              'success',
            )
          } else {
            toastCtx?.toast(
              `ComfyUI「${updated.workflow_name}」失败: ${updated.error || '未知错误'}`,
              'error',
            )
          }
        }
      }
    }

    const timer = window.setInterval(() => { void poll() }, 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeJobs, updateJob, toastCtx])

  const value = useMemo<ComfyUIContextValue>(
    () => ({
      isOpen,
      payload,
      openModal,
      closeModal,
      config,
      configLoading,
      configError,
      setConfig,
      refreshConfig,
      jobs,
      activeJobCount,
      addJob,
      updateJob,
      refreshJobs,
    }),
    [
      isOpen,
      payload,
      openModal,
      closeModal,
      config,
      configLoading,
      configError,
      refreshConfig,
      jobs,
      activeJobCount,
      addJob,
      updateJob,
      refreshJobs,
    ],
  )

  return <ComfyUIContext.Provider value={value}>{children}</ComfyUIContext.Provider>
}

export function useComfyUI(): ComfyUIContextValue | null {
  return useContext(ComfyUIContext)
}
