import { useComfyUI } from '../../hooks/useComfyUI'
import type { ComfyImageSource } from '../../api'
import { IconSparkles } from '../icons'

interface SendToComfyButtonProps {
  imageSource?: ComfyImageSource
  previewUrl?: string
  sourceLabel?: string
  prompt?: string
  workflowId?: string
  variant?: 'full' | 'compact'
  label?: string
  disabled?: boolean
  className?: string
}

const QUICK_WORKFLOWS = [
  { id: 'img2img', label: '图生图' },
  { id: 'txt2img', label: '同词生图' },
  { id: 'upscale_refine', label: '高清重绘' },
] as const

/**
 * Reusable trigger that opens the global ComfyUI generation modal pre-populated
 * with the current artwork and its tags / VLM caption.
 *
 * Safe to render outside ComfyUIProvider (e.g., isolated component tests) — in
 * that case clicking is a harmless no-op.
 */
export default function SendToComfyButton({
  imageSource,
  previewUrl,
  sourceLabel,
  prompt,
  workflowId,
  variant = 'full',
  label,
  disabled = false,
  className = '',
}: SendToComfyButtonProps) {
  const comfy = useComfyUI()

  const openWith = (wfId?: string) => {
    if (disabled || !comfy) return
    comfy.openModal({
      imageSource,
      previewUrl,
      sourceLabel,
      prompt,
      workflowId: wfId ?? workflowId ?? (imageSource ? 'img2img' : 'txt2img'),
      initialTab: 'generate',
    })
  }

  if (variant === 'compact') {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={e => {
          e.stopPropagation()
          openWith(workflowId)
        }}
        title="发送到 ComfyUI 生成"
        className={[
          'btn press inline-flex items-center justify-center gap-1.5 border-[rgb(var(--accent-rgb)/0.38)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50',
          className,
        ].join(' ')}
      >
        <IconSparkles className="h-3.5 w-3.5 shrink-0" />
        <span>{label ?? 'ComfyUI'}</span>
      </button>
    )
  }

  return (
    <div className={['w-full space-y-1.5', className].join(' ')} onClick={e => e.stopPropagation()}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => openWith(workflowId)}
        title="发送到 ComfyUI 生成工作台（支持本机及内网服务器与自定义工作流）"
        className="btn press flex w-full items-center justify-center gap-1.5 border-[rgb(var(--accent-rgb)/0.42)] bg-[var(--accent-soft)] px-3 py-2 text-center text-sm font-medium text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50"
      >
        <IconSparkles className="h-3.5 w-3.5 shrink-0" />
        <span>{label ?? '发送到 ComfyUI 生成'}</span>
      </button>
      {imageSource && (
        <div className="grid grid-cols-3 gap-1.5">
          {QUICK_WORKFLOWS.map(wf => (
            <button
              key={wf.id}
              type="button"
              disabled={disabled}
              onClick={() => openWith(wf.id)}
              className="press rounded-ed-sm border border-[var(--line)] bg-ed-surface px-2 py-1 text-[11px] text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--text)] disabled:opacity-50"
            >
              {wf.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
