import { useRef, useCallback, type Ref, type MutableRefObject } from 'react'
import { useToast } from '../../hooks/useToast'

interface TagInputProps {
  tags: string[]
  onTagsChange: (tags: string[]) => void
  tagInput: string
  onTagInputChange: (value: string) => void
  /** Optional external ref to the inner <input> (e.g. the labeler's `T` shortcut). */
  inputRef?: Ref<HTMLInputElement>
}

export default function TagInput({ tags, onTagsChange, tagInput, onTagInputChange, inputRef }: TagInputProps) {
  const { toast } = useToast()
  const tagInputRef = useRef<HTMLInputElement | null>(null)

  // Merge the internal ref (used to re-focus after Enter) with the caller's.
  const setInputRef = useCallback((el: HTMLInputElement | null) => {
    tagInputRef.current = el
    if (typeof inputRef === 'function') inputRef(el)
    else if (inputRef) (inputRef as MutableRefObject<HTMLInputElement | null>).current = el
  }, [inputRef])

  const addTag = useCallback(() => {
    const t = tagInput.trim()
    if (t && !tags.includes(t)) {
      onTagsChange([...tags, t])
    } else if (t && tags.includes(t)) {
      toast('标签已存在', 'warning')
    }
    onTagInputChange('')
    tagInputRef.current?.focus()
  }, [tagInput, tags, onTagsChange, onTagInputChange, toast])

  const removeTag = useCallback((t: string) => {
    onTagsChange(tags.filter(x => x !== t))
  }, [tags, onTagsChange])

  return (
    <div className="flex w-full max-w-2xl flex-wrap items-center gap-2">
      {tags.map(t => (
        <span
          key={t}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs text-[var(--text)]"
        >
          {t}
          <button onClick={() => removeTag(t)} aria-label={`移除标签 ${t}`} className="press text-[var(--muted)] hover:text-[var(--danger)]">×</button>
        </span>
      ))}
      <div className="flex flex-1 items-center gap-2">
        <input
          ref={setInputRef}
          value={tagInput}
          onChange={e => onTagInputChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); addTag() }
            if (e.key === 'Escape') { onTagInputChange(''); (e.target as HTMLElement).blur() }
          }}
          placeholder="添加标签… (T 聚焦, Enter 确认)"
          className="min-w-[160px] flex-1 rounded-ed-sm border border-[var(--line)] bg-[var(--input-bg)] px-3 py-1.5 text-sm text-[var(--text)] placeholder:text-[rgb(var(--muted-rgb)/0.50)] focus:border-[var(--line-strong)] focus:outline-none"
        />
      </div>
    </div>
  )
}
