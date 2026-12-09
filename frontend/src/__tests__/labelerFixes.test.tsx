/**
 * Regressions for the labeler UI/UX fix batch:
 * - TagInput forwards an external inputRef (the `T` shortcut was a dead ref).
 * - VerdictButtons can hide the `T 标签` hint (artist pool has no tag input).
 * - SegmentedTabs/SubTabs implement the ARIA tabs keyboard pattern.
 * - PairMode surfaces load errors inline with a retry button.
 * - Score sliders commit on keyboard interaction (not only mouse/touch),
 *   reading the live control value instead of a stale closure.
 * - Danbooru ReviewMode AI mode uses a 0..100% slider mapped to the backend's
 *   0..1 `min_score` (previously 0..1000 / 100 → out-of-range values).
 */
import { describe, it, expect, vi } from 'vitest'
import { createRef } from 'react'
import { http, HttpResponse } from 'msw'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { server } from '../test/handlers'
import { ToastProvider } from '../hooks/useToast'
import TagInput from '../components/labeler-shared/TagInput'
import VerdictButtons from '../components/labeler-shared/VerdictButtons'
import SegmentedTabs from '../components/SegmentedTabs'
import PairMode from '../components/labeler/PairMode'
import RecommendedMode from '../components/danbooru-labeler/RecommendedMode'
import DanbooruReviewMode from '../components/danbooru-labeler/ReviewMode'
import LabelerReviewMode from '../components/labeler/ReviewMode'

const renderWithToast = (ui: React.ReactElement) => render(<ToastProvider>{ui}</ToastProvider>)

const flush = async (ms = 30) => {
  await act(async () => { await new Promise(r => setTimeout(r, ms)) })
}

describe('TagInput inputRef', () => {
  it('forwards the external ref to the inner input (T shortcut target)', () => {
    const ref = createRef<HTMLInputElement>()
    renderWithToast(
      <TagInput tags={[]} onTagsChange={() => {}} tagInput="" onTagInputChange={() => {}} inputRef={ref} />,
    )
    expect(ref.current).toBeInstanceOf(HTMLInputElement)
    expect(ref.current).toBe(screen.getByPlaceholderText(/添加标签/))
    // The internal re-focus after Enter still works through the merged ref.
    fireEvent.change(ref.current!, { target: { value: 'foo' } })
  })

  it('labels the tag remove button for screen readers', () => {
    renderWithToast(
      <TagInput tags={['sky']} onTagsChange={() => {}} tagInput="" onTagInputChange={() => {}} />,
    )
    expect(screen.getByLabelText('移除标签 sky')).toBeTruthy()
  })
})

describe('VerdictButtons showTagHint', () => {
  it('shows the T hint by default', () => {
    render(<VerdictButtons onVerdict={() => {}} disabled={false} />)
    expect(screen.getByText('标签')).toBeTruthy()
  })

  it('hides the T hint when showTagHint=false', () => {
    render(<VerdictButtons onVerdict={() => {}} disabled={false} showTagHint={false} />)
    expect(screen.queryByText('标签')).toBeNull()
    expect(screen.getByText('撤销')).toBeTruthy()
  })
})

describe('SegmentedTabs keyboard navigation', () => {
  const options = [
    { key: 'a', label: '甲' },
    { key: 'b', label: '乙' },
    { key: 'c', label: '丙' },
  ]

  it('moves selection with ArrowRight/ArrowLeft and wraps', () => {
    const onChange = vi.fn()
    render(<SegmentedTabs value="a" options={options} onChange={onChange} ariaLabel="测试" />)
    const first = screen.getByRole('tab', { name: '甲' })
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith('b')
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith('c')
  })

  it('supports Home/End and roving tabIndex', () => {
    const onChange = vi.fn()
    render(<SegmentedTabs value="b" options={options} onChange={onChange} ariaLabel="测试" />)
    expect(screen.getByRole('tab', { name: '乙' }).tabIndex).toBe(0)
    expect(screen.getByRole('tab', { name: '甲' }).tabIndex).toBe(-1)
    fireEvent.keyDown(screen.getByRole('tab', { name: '乙' }), { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith('c')
    fireEvent.keyDown(screen.getByRole('tab', { name: '乙' }), { key: 'Home' })
    expect(onChange).toHaveBeenLastCalledWith('a')
  })
})

describe('PairMode error state', () => {
  it('shows an inline error with retry instead of a silent empty state', async () => {
    let fail = true
    server.use(
      http.get('/api/labeler/pair/next', () => {
        if (fail) return new HttpResponse('boom', { status: 500 })
        return HttpResponse.json({ pair: null, total_pairs: 0, detail: 'not enough scored candidates' })
      }),
    )
    renderWithToast(<PairMode />)
    await waitFor(() => expect(screen.getByText('重试')).toBeTruthy())
    fail = false
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByText(/已打分的候选图不足/)).toBeTruthy())
  })
})

describe('RecommendedMode slider commit', () => {
  it('commits keyboard changes with the live control value', async () => {
    let lastUrl = ''
    server.use(
      http.get('/api/danbooru/recommended', ({ request }) => {
        lastUrl = request.url
        return HttpResponse.json({ images: [], total: 0, page: 1, per_page: 24, pages: 0, model_info: null })
      }),
    )
    renderWithToast(<RecommendedMode />)
    await waitFor(() => expect(lastUrl).toContain('/api/danbooru/recommended'))
    const slider = screen.getByLabelText('最低分数:')
    fireEvent.change(slider, { target: { value: '60' } })
    // Before the fix only mouseup/touchend committed — keyup did nothing.
    fireEvent.keyUp(slider, { key: 'ArrowRight' })
    await waitFor(() => expect(lastUrl).toContain('min_score=0.6'))
  })
})

describe('Danbooru ReviewMode AI slider scale', () => {
  const danbooruImage = {
    id: 5, ext: 'jpg', score: 1, rating: 's', created_at: '', file_size: 1,
    tags: '', tag_categories: {}, is_video: false,
    thumb_url: '/api/danbooru/thumbnail/5.jpg',
    preview_url: '/api/danbooru/preview/5.jpg', video_url: null,
  }

  it('uses a 0..99% slider in AI mode and submits min_score in 0..1', async () => {
    let candidateUrl = ''
    server.use(
      http.get('/api/danbooru/labeler/next', () =>
        HttpResponse.json({ image: danbooruImage, remaining: 10, total_labeled: 0 })),
      http.get('/api/danbooru/candidates/next', ({ request }) => {
        candidateUrl = request.url
        return HttpResponse.json({ image: danbooruImage, remaining: 10, total_labeled: 0 })
      }),
    )
    renderWithToast(<DanbooruReviewMode />)
    await waitFor(() => expect(screen.getByText('Score≥')).toBeTruthy())

    fireEvent.click(screen.getByRole('radio', { name: /AI推荐/ }))
    await waitFor(() => expect(screen.getByText('偏好≥')).toBeTruthy())

    const slider = screen.getByLabelText('偏好≥') as HTMLInputElement
    // Max 99: sigmoid probabilities are always < 1.0, so 100% can never match.
    expect(slider.max).toBe('99')
    fireEvent.change(slider, { target: { value: '80' } })
    fireEvent.keyUp(slider, { key: 'ArrowRight' })
    await waitFor(() => expect(candidateUrl).toContain('min_score=0.8'))
    await flush()
  })

  it('keeps the filter toolbar mounted on empty AI results and offers one-click reset', async () => {
    server.use(
      http.get('/api/danbooru/labeler/next', () =>
        HttpResponse.json({ image: danbooruImage, remaining: 10, total_labeled: 0 })),
      http.get('/api/danbooru/candidates/next', () =>
        HttpResponse.json({ image: null, remaining: 0, total_labeled: 0 })),
    )
    renderWithToast(<DanbooruReviewMode />)
    await waitFor(() => expect(screen.getByText('Score≥')).toBeTruthy())

    fireEvent.click(screen.getByRole('radio', { name: /AI推荐/ }))
    await waitFor(() => expect(screen.getByText('当前筛选条件下没有匹配图片')).toBeTruthy())

    // The toolbar must survive the empty state — no dead end.
    expect(screen.getByLabelText('偏好≥')).toBeTruthy()
    expect(screen.getByRole('radio', { name: /随机/ })).toBeTruthy()
    expect(screen.getByLabelText('Aes≥')).toBeTruthy()

    // One-click reset restores defaults and the random queue's image.
    fireEvent.click(screen.getByText('重置筛选条件'))
    await waitFor(() => expect(screen.getByAltText('Danbooru #5')).toBeTruthy())
    expect(screen.getByText('Score≥')).toBeTruthy()
    await flush()
  })
})

describe('Labeler ReviewMode empty state', () => {
  it('keeps the toolbar mounted when a filter matches nothing, and reset recovers', async () => {
    server.use(
      http.get('/api/labeler/next', () =>
        HttpResponse.json({ image: null, remaining: 0, total_labeled: 5 })),
    )
    renderWithToast(<LabelerReviewMode />)
    // Default filters inactive → completion state, toolbar still present.
    await waitFor(() => expect(screen.getByText('全部审阅完了！')).toBeTruthy())
    expect(screen.getByText('专注')).toBeTruthy()

    // Activate a filter (视频) → filter-specific empty state + reset button.
    fireEvent.click(screen.getByText('视频'))
    await waitFor(() => expect(screen.getByText('当前筛选条件下没有匹配图片')).toBeTruthy())
    expect(screen.getByText('专注')).toBeTruthy()

    fireEvent.click(screen.getByText('重置筛选条件'))
    await waitFor(() => expect(screen.getByText('全部审阅完了！')).toBeTruthy())
    await flush()
  })
})
