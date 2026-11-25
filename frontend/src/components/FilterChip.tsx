interface FilterChipProps {
  label: string
  value: string
  onDismiss: () => void
  ariaLabel?: string
}

export default function FilterChip({ label, value, onDismiss, ariaLabel }: FilterChipProps) {
  return (
    <button
      onClick={onDismiss}
      aria-label={ariaLabel || `移除筛选：${value}`}
      className="group inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs text-[var(--text)] transition-colors duration-[var(--dur-2)] hover:border-[var(--line-strong)]"
    >
      <span className="text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">{label}</span>
      <span className="numeric">{value}</span>
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="text-[var(--muted)] transition-colors duration-[var(--dur-2)] group-hover:text-[var(--danger)]">
        <path d="M4 4l8 8M12 4l-8 8"/>
      </svg>
    </button>
  )
}
