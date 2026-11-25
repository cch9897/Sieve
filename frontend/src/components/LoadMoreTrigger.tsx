import { useEffect, useRef } from 'react'
import Spinner from './Spinner'

interface LoadMoreTriggerProps {
  hasMore: boolean
  loading: boolean
  onLoadMore?: () => void
  summary?: string
  endText?: string
  /** Non-null when the last load-more attempt failed; shows inline retry. */
  error?: string | null
}

export default function LoadMoreTrigger({
  hasMore,
  loading,
  onLoadMore,
  summary,
  endText = '已经到底了',
  error,
}: LoadMoreTriggerProps) {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    // While an error is displayed, don't auto-retry on scroll — require an explicit click.
    if (!hasMore || loading || error || !ref.current || !onLoadMore) return

    const observer = new IntersectionObserver(
      entries => {
        if (entries[0]?.isIntersecting) onLoadMore()
      },
      { rootMargin: '240px 0px' },
    )

    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [hasMore, loading, error, onLoadMore])

  return (
    <div className="px-4 py-6">
      <div
        ref={ref}
        className="editorial-panel rounded-ed-xl mx-auto flex max-w-3xl flex-col items-center gap-3 px-4 py-4 text-center"
      >
        {summary && <div className="numeric text-xs text-ed-muted">{summary}</div>}

        {hasMore ? (
          <>
            {error && (
              <div role="alert" className="text-sm text-[var(--danger)]">{error}</div>
            )}
            <button
              onClick={onLoadMore}
              disabled={loading}
              className="btn btn-primary px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading && <Spinner size="sm" />}
              {loading ? '加载中…' : error ? '重试' : '加载更多'}
            </button>
          </>
        ) : (
          <>
            <div className="hairline w-full max-w-xs" />
            <div className="micro-label">{endText}</div>
          </>
        )}
      </div>
    </div>
  )
}
