/**
 * Regressions for the stats/status UI fix batch:
 * - labeler/danbooru StatsMode show an error + retry instead of spinning forever.
 * - ScoreHistogram redraws via ResizeObserver when its container resizes.
 * - StatsCharts guards divide-by-zero (no `NaN%`) and shows an empty hint.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { server } from '../test/handlers'
import LabelerStatsMode from '../components/labeler/StatsMode'
import DanbooruStatsMode from '../components/danbooru-labeler/StatsMode'
import ScoreHistogram from '../components/danbooru-labeler/ScoreHistogram'
import StatsCharts from '../components/stats/StatsCharts'
import type { Stats } from '../types'

describe('StatsMode error + retry', () => {
  it('labeler: failed fetch shows retry, and retry recovers', async () => {
    let fail = true
    server.use(
      http.get('/api/labeler/stats', () => {
        if (fail) return new HttpResponse('boom', { status: 500 })
        return HttpResponse.json({
          total_images: 100, liked: 20, disliked: 10, skipped: 5,
          total_labeled: 35, remaining: 65, top_tags: [],
          liked_by_source: {}, labeled_by_source: {}, liked_top_auto_tags: [],
        })
      }),
    )
    render(<LabelerStatsMode />)
    await waitFor(() => expect(screen.getByText('统计加载失败')).toBeTruthy())
    fail = false
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByText('喜欢率')).toBeTruthy())
    // Progress header now carries the explicit percentage.
    expect(screen.getByText(/35\.0%/)).toBeTruthy()
  })

  it('danbooru: failed fetch shows error state instead of an endless spinner', async () => {
    server.use(
      http.get('/api/danbooru/labeler/stats', () => new HttpResponse('boom', { status: 500 })),
    )
    render(<DanbooruStatsMode />)
    await waitFor(() => expect(screen.getByText('统计加载失败')).toBeTruthy())
    expect(screen.getByText('重试')).toBeTruthy()
  })
})

describe('ScoreHistogram ResizeObserver', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('redraws the canvas when the container width changes', async () => {
    const instances: { cb: () => void }[] = []
    vi.stubGlobal('ResizeObserver', class {
      cb: () => void
      constructor(cb: () => void) { this.cb = cb; instances.push(this) }
      observe() {}
      disconnect() {}
    })
    const setWidth = (w: number) =>
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: w })
    setWidth(500)

    const histogram = [
      { lo: 0, hi: 0.5, count: 3, accepted: 2, rejected: 1 },
      { lo: 0.5, hi: 1, count: 5, accepted: 4, rejected: 1 },
    ]
    const ci = {
      mean: 0.6, std: 0.15, ci95_lo: 0.55, ci95_hi: 0.7, median: 0.65,
      p25: 0.4, p75: 0.8, p10: 0.2, p90: 0.95, n: 8,
    }
    const { container } = render(<ScoreHistogram histogram={histogram} ci={ci} />)
    const canvas = container.querySelector('canvas')!
    expect(canvas.width).toBe(500) // devicePixelRatio is 1 in jsdom

    // Simulate a window resize: container shrinks, observer fires.
    setWidth(300)
    await act(async () => { instances.forEach(i => i.cb()) })
    expect(canvas.width).toBe(300)
    expect(canvas.style.width).toBe('300px')

    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 0 })
  })
})

describe('StatsCharts divide-by-zero guards', () => {
  const zeroStats: Stats = {
    total: 0, total_db: 0, total_novels: 0,
    by_source: { pixiv: 0 },
    by_date: { '2024-01-01': 0 },
    by_date_source: {},
  }

  it('renders no NaN with zero totals and a zero-count day', () => {
    const { container } = render(
      <StatsCharts
        stats={zeroStats}
        autoTagsStats={null}
        recentDates={['2024-01-01']}
        maxDaily={0}
        avg7={0}
        trendPct={0}
        activeDates={1}
      />,
    )
    expect(container.textContent).not.toContain('NaN')
  })

  it('shows an empty hint when there are no recent dates', () => {
    render(
      <StatsCharts
        stats={zeroStats}
        autoTagsStats={null}
        recentDates={[]}
        maxDaily={0}
        avg7={0}
        trendPct={0}
        activeDates={0}
      />,
    )
    expect(screen.getByText('暂无每日数据')).toBeTruthy()
  })
})
