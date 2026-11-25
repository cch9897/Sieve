import { IconThumbsUp, IconThumbsDown, IconSkipForward } from '../icons'

interface VerdictButtonsProps {
  onVerdict: (verdict: string) => void
  disabled: boolean
  /** Hide the `T 标签` hint for pools without a tag input (artist pool). */
  showTagHint?: boolean
}

export default function VerdictButtons({ onVerdict, disabled, showTagHint = true }: VerdictButtonsProps) {
  return (
    <div className="flex w-full max-w-md flex-col items-center">
      <div className="flex w-full items-stretch gap-3">
        <div className="flex flex-1 flex-col items-center gap-1.5">
          <button
            onClick={() => onVerdict('disliked')}
            disabled={disabled}
            className="press flex h-14 w-full flex-col items-center justify-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:border-[rgb(var(--danger-rgb)/0.60)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:pointer-events-none disabled:opacity-40"
            title="不喜欢 (← / H)"
          >
            <IconThumbsDown className="h-5 w-5" />
            <span className="text-xs font-medium">不喜欢</span>
          </button>
          <span className="flex items-center gap-1" aria-hidden="true">
            <kbd className="kbd">←</kbd>
            <kbd className="kbd">H</kbd>
          </span>
        </div>

        <div className="flex flex-1 flex-col items-center gap-1.5">
          <button
            onClick={() => onVerdict('skipped')}
            disabled={disabled}
            className="press flex h-14 w-full flex-col items-center justify-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:border-[var(--line-strong)] hover:bg-ed-surface-hover hover:text-[var(--text)] disabled:pointer-events-none disabled:opacity-40"
            title="跳过 (↓ / Space)"
          >
            <IconSkipForward className="h-5 w-5" />
            <span className="text-xs font-medium">跳过</span>
          </button>
          <span className="flex items-center gap-1" aria-hidden="true">
            <kbd className="kbd">↓</kbd>
            <kbd className="kbd">Space</kbd>
          </span>
        </div>

        <div className="flex flex-1 flex-col items-center gap-1.5">
          <button
            onClick={() => onVerdict('liked')}
            disabled={disabled}
            className="press flex h-14 w-full flex-col items-center justify-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-surface text-[var(--muted)] hover:border-[rgb(var(--success-rgb)/0.60)] hover:bg-[var(--success-soft)] hover:text-[var(--success)] disabled:pointer-events-none disabled:opacity-40"
            title="喜欢 (→ / L)"
          >
            <IconThumbsUp className="h-5 w-5" />
            <span className="text-xs font-medium">喜欢</span>
          </button>
          <span className="flex items-center gap-1" aria-hidden="true">
            <kbd className="kbd">→</kbd>
            <kbd className="kbd">L</kbd>
          </span>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1.5 text-xs text-[var(--muted)]">
        <kbd className="kbd">Ctrl+Z</kbd>
        <span>撤销</span>
        {showTagHint && (
          <>
            <span className="text-[rgb(var(--muted-rgb)/0.40)]" aria-hidden="true">·</span>
            <kbd className="kbd">T</kbd>
            <span>标签</span>
          </>
        )}
      </div>
    </div>
  )
}
