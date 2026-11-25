import { useState, useEffect, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import { fetchNovelDetail } from '../api'
import type { NovelItem, NovelDetail } from '../types'
import { formatNum, processNovelText } from '../utils'
import { IconPencil, IconHeart, IconEye, IconBook } from './icons'

interface NovelReaderProps {
  novel: NovelItem
  onBack: () => void
}

export default function NovelReader({ novel, onBack }: NovelReaderProps) {
  const [detail, setDetail] = useState<NovelDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [fontSize, setFontSize] = useState(() => {
    const saved = localStorage.getItem('novel-font-size')
    if (saved !== null) {
      const n = parseInt(saved, 10)
      if (!isNaN(n)) return Math.min(26, Math.max(13, n))
    }
    return 17
  })
  const [showMeta, setShowMeta] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const SCROLL_KEY = `novel-scroll:${novel.id}`
  const scrollRestoredRef = useRef(false)
  const restoringRef = useRef(false)
  const savedScrollRef = useRef<number | null>(null)

  // persist fontSize
  useEffect(() => { localStorage.setItem('novel-font-size', String(fontSize)) }, [fontSize])

  // Capture the saved position on mount and block scroll-saves until restore
  // finishes. The skeleton swaps the document height immediately, and the
  // browser's scroll clamp fires a scroll event that would otherwise overwrite
  // the saved position before the restore effect gets to read it.
  useEffect(() => {
    scrollRestoredRef.current = false
    restoringRef.current = true
    let y: unknown = null
    try { y = JSON.parse(localStorage.getItem(SCROLL_KEY) ?? 'null') } catch { /* corrupted entry — ignore */ }
    savedScrollRef.current = typeof y === 'number' && y > 0 ? y : null
  }, [SCROLL_KEY])

  // restore scroll after load
  useEffect(() => {
    if (loading || !detail || scrollRestoredRef.current) return
    scrollRestoredRef.current = true
    const y = savedScrollRef.current
    let timer: number | undefined
    if (y !== null) {
      // Embedded images expand the document asynchronously; retry until the
      // target offset is reachable instead of letting the browser clamp to 0.
      let attempts = 0
      const tryRestore = () => {
        window.scrollTo(0, y)
        if (Math.abs(window.scrollY - y) > 4 && attempts < 20) {
          attempts += 1
          timer = window.setTimeout(tryRestore, 150)
        } else {
          restoringRef.current = false
        }
      }
      // setTimeout (not rAF) so restore also works in background tabs where rAF is paused.
      timer = window.setTimeout(tryRestore, 50)
    } else {
      // No saved position: start at the top rather than wherever the list
      // viewport happened to sit.
      window.scrollTo(0, 0)
      restoringRef.current = false
    }
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      restoringRef.current = false
    }
  }, [loading, detail])

  // Save scroll on scroll with a time-based throttle (leading + trailing).
  // No unmount write: by cleanup time React has already swapped in the list view,
  // so window.scrollY no longer reflects the reading position.
  useEffect(() => {
    let last = 0
    let timer: number | null = null
    const save = () => {
      last = Date.now()
      localStorage.setItem(SCROLL_KEY, JSON.stringify(window.scrollY))
    }
    const handleScroll = () => {
      if (restoringRef.current) return
      if (Date.now() - last > 250) {
        save()
      } else if (timer === null) {
        timer = window.setTimeout(() => {
          timer = null
          if (!restoringRef.current) save()
        }, 250)
      }
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [SCROLL_KEY])

  useEffect(() => {
    setLoading(true)
    const controller = new AbortController()
    fetchNovelDetail(novel.id, controller.signal)
      .then(d => setDetail(d))
      .catch(() => { if (!controller.signal.aborted) setDetail(null) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [novel.id, retryCount])

  // Derived content: memoized so font-size clicks (the main interaction)
  // don't re-run the 6-regex text pipeline or DOMPurify on every render.
  const sanitizedCaption = useMemo(
    () => (detail?.caption ? DOMPurify.sanitize(detail.caption) : ''),
    [detail],
  )
  const processedText = useMemo(() => (detail ? processNovelText(detail.text) : ''), [detail])

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8">
        <div className="h-10 w-28 animate-pulse rounded-ed-sm bg-ed-surface" />
        <div className="mt-6 h-8 w-3/4 animate-pulse rounded-ed-sm bg-ed-surface" />
        <div className="mt-3 h-5 w-1/2 animate-pulse rounded-ed-sm bg-ed-surface" />
        <div className="mt-8 h-[28rem] animate-pulse rounded-ed-xl bg-ed-surface" />
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-[var(--muted)] gap-3">
        <p>加载小说失败</p>
        <button onClick={() => setRetryCount(c => c + 1)} className="text-[var(--info)] hover:text-[rgb(var(--info-rgb)/0.80)]">重试</button>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 pb-24 md:pb-6">
      <div className="sticky z-20 mb-5 flex flex-wrap items-center gap-3 rounded-ed-md border border-[var(--line)] bg-[var(--panel-strong)] px-4 py-3 backdrop-blur-md md:top-[var(--header-height)] top-[72px]">
        <button
          onClick={onBack}
          className="btn px-3 py-2 text-sm"
        >
          ← 返回列表
        </button>

        <div className="ml-auto flex items-center gap-2 rounded-ed-sm border border-[var(--line)] bg-[var(--panel)] px-2 py-1.5">
          <span className="px-1 text-xs text-[var(--muted)]">字号</span>
          <button
            onClick={() => setFontSize(f => Math.max(13, f - 1))}
            aria-label="减小字号"
            className="btn h-8 w-8 px-0 text-sm"
          >
            A-
          </button>
          <span className="numeric w-8 text-center text-sm text-[rgb(var(--text-rgb)/0.80)]">{fontSize}</span>
          <button
            onClick={() => setFontSize(f => Math.min(26, f + 1))}
            aria-label="增大字号"
            className="btn h-8 w-8 px-0 text-sm"
          >
            A+
          </button>
        </div>
      </div>

      <article className="editorial-panel rounded-ed-xl p-5 md:p-8">
        <header className="border-b border-[var(--line)] pb-6">
          <div className="flex flex-wrap items-center gap-2">
            {detail.r18 && <span className="rounded-full bg-[var(--danger-soft)] px-2.5 py-1 text-xs text-[var(--danger)]">R18</span>}
            {detail.series_title && <span className="rounded-full bg-ed-surface px-2.5 py-1 text-xs text-[var(--muted)]">系列作品</span>}
          </div>

          <h1 className="editorial-title mt-3 text-2xl font-bold leading-relaxed text-[var(--text)]">
            {detail.title}
          </h1>

          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-[var(--muted)]">
            <span className="inline-flex items-center gap-1"><IconPencil className="h-3.5 w-3.5 shrink-0" />{detail.author || '未知作者'}</span>
            <span className="numeric">{formatNum(detail.text_length)} 字</span>
            <span className="numeric inline-flex items-center gap-1"><IconHeart className="h-3.5 w-3.5 shrink-0" />{formatNum(detail.total_bookmarks)}</span>
            <span className="numeric inline-flex items-center gap-1"><IconEye className="h-3.5 w-3.5 shrink-0" />{formatNum(detail.total_view)}</span>
            {detail.series_title && (
              <span className="inline-flex items-center gap-1 text-[var(--muted)]"><IconBook className="h-3.5 w-3.5 shrink-0" />{detail.series_title}</span>
            )}
            <a
              href={detail.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--info)] transition-colors hover:text-[rgb(var(--info-rgb)/0.80)]"
            >
              打开 Pixiv →
            </a>
          </div>

          <button
            onClick={() => setShowMeta(!showMeta)}
            className="mt-4 rounded-ed-sm px-2 py-1 text-xs text-[var(--muted)] transition-colors hover:bg-ed-surface-hover hover:text-[rgb(var(--text-rgb)/0.90)]"
          >
            {showMeta ? '收起详情 ▲' : '展开详情 ▼'}
          </button>

          {showMeta && (
            <div className="card mt-3 space-y-3 p-4">
            <div className="flex flex-wrap gap-2 break-words">
                {detail.tags.map((tag, i) => (
                  <span
                    key={i}
                    className="rounded-full border border-[var(--line)] bg-[var(--chip-bg)] px-2.5 py-1 text-xs text-[rgb(var(--text-rgb)/0.80)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
              {detail.caption && (
                <div
                  className="mt-3 break-words overflow-hidden text-sm leading-relaxed text-[var(--muted)] [&_a]:break-all [&_img]:max-w-full [&_img]:h-auto [&_table]:max-w-full [&_table]:overflow-x-auto [&_iframe]:max-w-full"
                  dangerouslySetInnerHTML={{ __html: sanitizedCaption }}
                />
              )}
            </div>
          )}
        </header>

        <div
          className="mx-auto mt-8 max-w-[68ch] text-[rgb(var(--text-rgb)/0.90)] whitespace-pre-wrap break-words leading-[1.9]"
          style={{ fontSize: `${fontSize}px` }}
        >
          {processedText}
        </div>
      </article>

      <div className="mt-8 flex justify-center">
        <button
          onClick={onBack}
          className="btn px-4 py-2 text-sm"
        >
          ← 返回列表
        </button>
      </div>
    </div>
  )
}
