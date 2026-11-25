import { useRef } from 'react'

interface SubTabsProps<T extends string> {
  value: T
  options: Array<{ key: T; label: string }>
  onChange: (value: T) => void
  ariaLabel?: string
}

export default function SubTabs<T extends string>({ value, options, onChange, ariaLabel }: SubTabsProps<T>) {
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
      className="inline-flex items-center gap-1 rounded-ed-md border border-[var(--line)] bg-ed-bg-soft p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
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
              'rounded-ed-sm px-3.5 py-1.5 text-sm transition-all duration-[var(--dur-2)] [transition-timing-function:var(--ease-standard)]',
              active
                ? 'border border-[var(--line-strong)] bg-[image:var(--accent-gradient)] text-[var(--text)] shadow-[var(--shadow-sm)]'
                : 'border border-transparent text-[var(--muted)] hover:border-[var(--line)] hover:bg-ed-surface-hover hover:text-[var(--text)]',
            ].join(' ')}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
