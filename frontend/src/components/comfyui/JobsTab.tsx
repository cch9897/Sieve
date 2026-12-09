import { useState } from 'react'
import { cancelComfyJob, type ComfyJob } from '../../api'
import { IconExternalLink, IconRefresh } from '../icons'

interface JobsTabProps {
  jobs: ComfyJob[]
  onJobUpdated: (job: ComfyJob) => void
  onRefresh: () => void
  onToast: (msg: string, kind?: 'success' | 'error' | 'info' | 'warning') => void
}

const STATUS_META: Record<ComfyJob['status'], { label: string; cls: string }> = {
  queued: {
    label: '排队中',
    cls: 'border-[rgb(var(--warning-rgb)/0.35)] bg-[var(--warning-soft)] text-[var(--warning)]',
  },
  running: {
    label: '生成中',
    cls: 'border-[rgb(var(--info-rgb)/0.35)] bg-[var(--info-soft)] text-[var(--info)]',
  },
  completed: {
    label: '已完成',
    cls: 'border-[rgb(var(--success-rgb)/0.35)] bg-[var(--success-soft)] text-[var(--success)]',
  },
  error: {
    label: '失败',
    cls: 'border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] text-[var(--danger)]',
  },
  cancelled: {
    label: '已取消',
    cls: 'border-[var(--line)] bg-ed-surface text-[var(--muted)]',
  },
}

export default function JobsTab({ jobs, onJobUpdated, onRefresh, onToast }: JobsTabProps) {
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  const handleCancel = async (job: ComfyJob) => {
    setCancellingId(job.prompt_id)
    try {
      const updated = await cancelComfyJob(job.prompt_id)
      onJobUpdated(updated)
      onToast('已取消该 ComfyUI 任务', 'info')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '取消失败', 'error')
    } finally {
      setCancellingId(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="micro-label">近期生成任务 ({jobs.length})</div>
        <button
          type="button"
          onClick={onRefresh}
          className="btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
        >
          <IconRefresh className="h-3 w-3" />
          刷新
        </button>
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-ed-lg border border-dashed border-[var(--line)] p-8 text-center text-xs text-[var(--muted)]">
          暂无生成记录。在「生成」页点击发送后，任务状态和生成结果会自动显示在这里。
        </div>
      ) : (
        <div className="space-y-3">
          {jobs.map(job => {
            const meta = STATUS_META[job.status] ?? STATUS_META.queued
            const isActive = job.status === 'queued' || job.status === 'running'
            return (
              <div key={job.prompt_id} className="rounded-ed-lg border border-[var(--line)] bg-ed-surface p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] ${meta.cls}`}>
                      {isActive && (
                        <span className="h-2 w-2 animate-pulse rounded-full bg-current" aria-hidden="true" />
                      )}
                      {meta.label}
                      {job.status === 'queued' && job.queue_position ? ` #${job.queue_position}` : ''}
                    </span>
                    <span className="font-medium text-[var(--text)]">{job.workflow_name}</span>
                    {job.source_label && (
                      <span className="text-[var(--muted)]">· {job.source_label}</span>
                    )}
                    <span className="font-mono text-[11px] text-[var(--muted)]">
                      seed {job.seed}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[var(--muted)]">{job.endpoint_url}</span>
                    {isActive && (
                      <button
                        type="button"
                        disabled={cancellingId === job.prompt_id}
                        onClick={() => handleCancel(job)}
                        className="btn px-2 py-0.5 text-[11px] text-[var(--danger)]"
                      >
                        {cancellingId === job.prompt_id ? '取消中…' : '取消'}
                      </button>
                    )}
                  </div>
                </div>

                {job.prompt && (
                  <p className="line-clamp-2 rounded bg-black/20 px-2.5 py-1.5 text-xs text-[var(--muted)]">
                    {job.prompt}
                  </p>
                )}

                {job.error && (
                  <div className="rounded-ed-sm border border-[rgb(var(--danger-rgb)/0.35)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                    {job.error}
                  </div>
                )}

                {job.outputs.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                    {job.outputs.map(out => (
                      <div
                        key={`${out.type}_${out.subfolder}_${out.filename}`}
                        className="group relative overflow-hidden rounded-ed-md border border-[var(--line)] bg-black/30"
                      >
                        <a href={out.view_url} target="_blank" rel="noopener noreferrer" className="block">
                          <img
                            src={out.view_url}
                            alt={out.filename}
                            loading="lazy"
                            className="aspect-square w-full object-cover transition-transform duration-200 group-hover:scale-105"
                          />
                        </a>
                        <div className="flex items-center justify-between gap-1 px-2 py-1 text-[10px] text-[var(--muted)]">
                          <span className="truncate font-mono">{out.filename}</span>
                          <a
                            href={out.view_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="新窗口打开原图"
                            className="shrink-0 text-[var(--text)] hover:text-[var(--accent)]"
                          >
                            <IconExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
