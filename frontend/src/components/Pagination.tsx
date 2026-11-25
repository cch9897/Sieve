import { memo } from 'react'

interface PaginationProps {
  page: number
  pages: number
  onPageChange: (p: number) => void
  loading?: boolean
}

const pageButtonBase = 'numeric h-9 min-w-9 rounded-ed-sm px-2 text-sm transition-colors duration-[var(--dur-2)] disabled:cursor-not-allowed disabled:opacity-50'
const pageButtonGhost = `${pageButtonBase} text-ed-muted hover:bg-ed-surface-hover hover:text-[var(--text)]`

export default memo(function Pagination({ page, pages, onPageChange, loading }: PaginationProps) {
  if (pages <= 1) return null

  const range: number[] = []
  const start = Math.max(1, page - 2)
  const end = Math.min(pages, page + 2)
  for (let i = start; i <= end; i++) range.push(i)

  return (
    <div className="px-4 py-8" role="navigation" aria-label="分页导航">
      <div className="editorial-panel rounded-ed-xl mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-1.5 px-4 py-3">
        <button
          onClick={() => onPageChange(page - 1)}
          disabled={loading || page <= 1}
          className="btn h-9 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        >
          上一页
        </button>

        {start > 1 && (
          <>
            <button onClick={() => onPageChange(1)} disabled={loading} className={pageButtonGhost} aria-label="第1页">1</button>
            {start > 2 && <span className="px-1 text-ed-muted" aria-hidden="true">…</span>}
          </>
        )}

        {range.map(p => (
          <button
            key={p}
            onClick={() => onPageChange(p)}
            disabled={loading}
            className={[
              pageButtonBase,
              p === page
                ? 'border border-[var(--line-strong)] bg-[var(--accent-soft)] text-[var(--text)]'
                : 'text-ed-muted hover:bg-ed-surface-hover hover:text-[var(--text)]',
            ].join(' ')}
            aria-current={p === page ? 'page' : undefined}
            aria-label={`第${p}页`}
          >
            {p}
          </button>
        ))}

        {end < pages && (
          <>
            {end < pages - 1 && <span className="px-1 text-ed-muted" aria-hidden="true">…</span>}
            <button onClick={() => onPageChange(pages)} disabled={loading} className={pageButtonGhost} aria-label={`第${pages}页`}>{pages}</button>
          </>
        )}

        <button
          onClick={() => onPageChange(page + 1)}
          disabled={loading || page >= pages}
          className="btn h-9 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        >
          下一页
        </button>

        <span className="micro-label ml-2">第 <span className="numeric">{page} / {pages}</span> 页{loading && <span className="ml-1 text-xs font-normal normal-case tracking-normal">加载中…</span>}</span>
      </div>
      <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-[var(--muted)]">
        <kbd className="kbd">J</kbd><span aria-hidden="true">/</span><kbd className="kbd">K</kbd> 快捷翻页
      </p>
    </div>
  )
})
