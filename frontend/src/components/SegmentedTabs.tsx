import { useRef } from 'react'

interface SegmentedTabsProps<T extends string> {
  value: T
  options: Array<{ key: T; label: string; badge?: string | number }>
  onChange: (value: T) => void
  ariaLabel?: string
}

export default function SegmentedTabs<T extends string>({ value, options, onChange, ariaLabel }: SegmentedTabsProps<T>) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  // Roving tabindex + arrow/Home/End navigation per the ARIA tabs pattern.
  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let next = -1
    if (e.key === 'ArrowRight') next = (idx + 1) % options.length
    else if (e.key === 'ArrowLeft') next = (idx - 1 + options.length) % options.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = options.length - 1
    else return
    e.preventDefault()
    onChange(options[next].key)
    tabRefs.current[next]?.focus()
  }

  return (
    <div
      className="inline-flex items-center gap-1 rounded-ed-lg border border-[var(--line)] bg-ed-bg-soft p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
      role="tablist"
      aria-label={ariaLabel}
    >
      {options.map((option, idx) => {
        const active = option.key === value
        return (
          <button
            key={option.key}
            ref={el => { tabRefs.current[idx] = el }}
            onClick={() => onChange(option.key)}
            onKeyDown={e => handleKeyDown(e, idx)}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={[
              'inline-flex items-center gap-2 rounded-ed-md px-3.5 py-2 text-sm transition-all duration-[var(--dur-2)] [transition-timing-function:var(--ease-standard)]',
              active
                ? 'border border-[var(--line-strong)] bg-[image:var(--accent-gradient)] text-[var(--text)] shadow-[var(--shadow-sm)]'
                : 'border border-transparent text-[var(--muted)] hover:border-[var(--line)] hover:bg-ed-surface-hover hover:text-[var(--text)]',
            ].join(' ')}
          >
            <span>{option.label}</span>
            {option.badge !== undefined && (
              <span
                className={[
                  'numeric rounded-full px-1.5 py-0.5 text-[10px] leading-none',
                  active ? 'bg-black/20 text-[var(--text)]' : 'bg-ed-surface text-[var(--muted)]',
                ].join(' ')}
              >
                {option.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
