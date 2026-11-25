export const TAG_CAT_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  artist: { bg: 'border-[rgb(var(--danger-rgb)/0.30)] bg-[var(--danger-soft)]', text: 'text-[var(--danger)]', label: '画师' },
  character: { bg: 'border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)]', text: 'text-[var(--success)]', label: '角色' },
  copyright: { bg: 'border-[rgb(var(--purple-rgb)/0.30)] bg-[var(--purple-soft)]', text: 'text-[var(--purple)]', label: '作品' },
  general: { bg: 'border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)]', text: 'text-[var(--info)]', label: '通用' },
  meta: { bg: 'border-[rgb(var(--warning-rgb)/0.30)] bg-[var(--warning-soft)]', text: 'text-[var(--warning)]', label: '元' },
}

export function TagCategoryDisplay({ tagCategories }: { tagCategories: Record<string, string[]> }) {
  const order = ['artist', 'character', 'copyright', 'general', 'meta']
  const entries = order
    .filter(cat => tagCategories[cat] && tagCategories[cat].length > 0)
    .map(cat => ({ cat, tags: tagCategories[cat] }))

  if (entries.length === 0) return null

  return (
    <div className="space-y-2">
      {entries.map(({ cat, tags }) => {
        const colors = TAG_CAT_COLORS[cat] || TAG_CAT_COLORS.general
        return (
          <div key={cat}>
            <div className={`mb-1 micro-label ${colors.text}`}>
              {colors.label} (<span className="numeric">{tags.length}</span>)
            </div>
            <div className="flex flex-wrap gap-1">
              {tags.slice(0, 20).map(t => (
                <span
                  key={t}
                  className={`rounded-full border px-2 py-0.5 text-[11px] leading-none ${colors.bg} ${colors.text}`}
                >
                  {t.replace(/_/g, ' ')}
                </span>
              ))}
              {tags.length > 20 && (
                <span className="numeric px-1 text-[11px] text-[var(--muted)]">+{tags.length - 20}</span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function RatingBadge({ rating }: { rating: string }) {
  const colors: Record<string, string> = {
    s: 'border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] text-[var(--success)]',
    q: 'border-[rgb(var(--warning-rgb)/0.30)] bg-[var(--warning-soft)] text-[var(--warning)]',
    e: 'border-[rgb(var(--danger-rgb)/0.30)] bg-[var(--danger-soft)] text-[var(--danger)]',
    g: 'border-[rgb(var(--info-rgb)/0.30)] bg-[var(--info-soft)] text-[var(--info)]',
  }
  const labels: Record<string, string> = { s: 'Safe', q: 'Questionable', e: 'Explicit', g: 'General' }
  return (
    <span className={`rounded-ed-sm border px-1.5 py-0.5 text-[11px] leading-none ${colors[rating] || 'border-[var(--line)] bg-ed-surface text-[var(--muted)]'}`}>
      {labels[rating] || rating}
    </span>
  )
}

export function ScoreBadge({ score }: { score: number }) {
  const pct = (score * 100).toFixed(0)
  const color =
    score >= 0.8 ? 'border-[rgb(var(--success-rgb)/0.30)] bg-[var(--success-soft)] text-[var(--success)]' :
    score >= 0.5 ? 'border-[rgb(var(--warning-rgb)/0.30)] bg-[var(--warning-soft)] text-[var(--warning)]' :
    'border-[rgb(var(--danger-rgb)/0.30)] bg-[var(--danger-soft)] text-[var(--danger)]'
  return (
    <span className={`numeric rounded-ed-sm border px-1.5 py-0.5 text-[11px] font-semibold leading-none ${color}`}>
      {pct}%
    </span>
  )
}

export const RATING_META: Record<string, { label: string; color: string }> = {
  g: { label: 'General', color: 'var(--info)' },
  s: { label: 'Safe', color: 'var(--success)' },
  q: { label: 'Questionable', color: 'var(--warning)' },
  e: { label: 'Explicit', color: 'var(--danger)' },
}

export function getRatingMeta(r: string) {
  return RATING_META[r] || { label: r, color: 'var(--muted)' }
}
