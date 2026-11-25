/**
 * Regression: always-mounted (hidden) tab components must not react to
 * keyboard shortcuts while another tab is active.
 *
 * Before the fix, Labeler kept ReviewMode mounted under `hidden`, so pressing
 * ArrowRight in PairMode ALSO submitted a 'liked' verdict for the unseen
 * review image. Same pattern in DanbooruLabeler (ReviewMode/RecommendedMode)
 * and ArtistPool (LabelMode vs BrowseMode's Lightbox navigation).
 *
 * Also covers the artist-pool Lightbox cross-pool isolation: artist image IDs
 * must never trigger main-pool /api/autotags/{id} or /api/vision-scores/compare
 * lookups (they would show another pool's image metadata).
 */
import { describe, it, expect, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { server } from '../test/handlers'
import { ToastProvider } from '../hooks/useToast'
import Labeler from '../components/Labeler'
import DanbooruLabeler from '../components/DanbooruLabeler'
import ArtistPool from '../components/ArtistPool'

const renderWithToast = (ui: React.ReactElement) => render(<ToastProvider>{ui}</ToastProvider>)

const flush = async (ms = 30) => {
  await act(async () => { await new Promise(r => setTimeout(r, ms)) })
}

const labelerImage = {
  id: 1, source: 'pixiv', source_id: '100',
  file_path: 'downloads/test1.jpg', url: 'https://pixiv.net/100',
  created_at: '2024-01-01', date: '2024-01-01', is_video: false,
  thumb_url: '/api/thumb/downloads/test1.jpg', vision_score: null,
}

const artistImage = {
  id: 77, artist: 'some_artist', source: 'pixiv', source_id: '1', ext: 'jpg',
  width: 10, height: 10, file_size: 1, rating: 's', score: null,
  post_created_at: '', ingested_at: '2024-01-01', url: '', verdict: null,
  is_video: false, file_path: '/api/artist/file/77',
  thumb_url: '/api/artist/thumb/77', file_url: '/api/artist/file/77',
}

const danbooruImage = {
  id: 5, ext: 'jpg', score: 1, rating: 's', created_at: '', file_size: 1,
  tags: '', tag_categories: {}, is_video: false,
  thumb_url: '/api/danbooru/thumbnail/5.jpg',
  preview_url: '/api/danbooru/preview/5.jpg', video_url: null,
}

describe('hidden tab keyboard guard', () => {
  it('Labeler: ArrowRight in PairMode does not submit a hidden review verdict', async () => {
    const verdictSpy = vi.fn()
    const pairSpy = vi.fn()
    server.use(
      http.get('/api/labeler/pair/next', () =>
        HttpResponse.json({ pair: { a: labelerImage, b: { ...labelerImage, id: 2, source_id: '101' } }, total_pairs: 0 })),
      // Register the specific path BEFORE the :id wildcard so MSW does not
      // route /api/labeler/pair into the verdict handler.
      http.post('/api/labeler/pair', () => { pairSpy(); return HttpResponse.json({ ok: true }) }),
      http.delete('/api/labeler/pair/last', () => HttpResponse.json({ ok: true, deleted: true })),
      http.post('/api/labeler/:id', () => { verdictSpy(); return HttpResponse.json({ ok: true }) }),
    )

    renderWithToast(<Labeler />)
    fireEvent.click(await screen.findByRole('tab', { name: '对比' }))
    await screen.findByText(/已积累对比/)

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await flush(300)

    expect(pairSpy).toHaveBeenCalledTimes(1)
    expect(verdictSpy).not.toHaveBeenCalled()
  })

  it('DanbooruLabeler: ArrowRight in HistoryMode does not submit a hidden review verdict', async () => {
    const verdictSpy = vi.fn()
    server.use(
      http.get('/api/danbooru/labeler/next', () =>
        HttpResponse.json({ image: danbooruImage, remaining: 3, total_labeled: 2 })),
      http.get('/api/danbooru/recommended', () =>
        HttpResponse.json({ images: [], total: 0, page: 1, per_page: 24, pages: 0, model_info: { auc: 0.9, n_samples: 10, model_type: 'xgb' } })),
      http.get('/api/danbooru/labeler/history', () =>
        HttpResponse.json({ images: [], total: 0, page: 1, per_page: 60, pages: 0 })),
      http.post('/api/danbooru/labeler/:id', () => { verdictSpy(); return HttpResponse.json({ ok: true }) }),
    )

    renderWithToast(<DanbooruLabeler />)
    fireEvent.click(await screen.findByRole('tab', { name: '历史' }))
    await flush()

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await flush(300)

    expect(verdictSpy).not.toHaveBeenCalled()
  })

  it('ArtistPool: keys on the browse tab do not label; the label tab still works', async () => {
    const verdictSpy = vi.fn()
    server.use(
      http.get('/api/artist/artists', () => HttpResponse.json({ artists: [], total: 0 })),
      http.get('/api/artist/images', () =>
        HttpResponse.json({ items: [], total: 0, page: 1, per_page: 60, pages: 1 })),
      http.get('/api/artist/labeler/next', () =>
        HttpResponse.json({ image: artistImage, remaining: 5, total_labeled: 1 })),
      http.post('/api/artist/labeler/:id', () => { verdictSpy(); return HttpResponse.json({ ok: true }) }),
    )

    renderWithToast(<ArtistPool />)
    // Browse tab is the default; wait until its empty state is painted.
    await screen.findByText(/池子还空着/)
    await flush()

    // Hidden LabelMode must ignore verdict keys while browse is active.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await flush(300)
    expect(verdictSpy).not.toHaveBeenCalled()

    // Switching to the label tab re-arms the shortcuts (guard must not
    // break the normal flow).
    fireEvent.click(screen.getByRole('tab', { name: '打标' }))
    await screen.findByText('some_artist')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await flush(300)
    expect(verdictSpy).toHaveBeenCalledTimes(1)
  })
})

describe('artist-pool Lightbox cross-pool isolation', () => {
  it('does not request main-pool autotags or vision scores for artist images', async () => {
    const autoTagsSpy = vi.fn()
    const compareSpy = vi.fn()
    server.use(
      http.get('/api/artist/artists', () => HttpResponse.json({ artists: [], total: 0 })),
      http.get('/api/artist/images', () =>
        HttpResponse.json({ items: [artistImage], total: 1, page: 1, per_page: 60, pages: 1 })),
      http.get('/api/artist/labeler/next', () =>
        HttpResponse.json({ image: null, remaining: 0, total_labeled: 0 })),
      http.get('/api/autotags/:id', () => { autoTagsSpy(); return HttpResponse.json({ found: false, image_id: 77 }) }),
      http.get('/api/vision-scores/compare', () => { compareSpy(); return HttpResponse.json({ image_id: 77, scores: {} }) }),
    )

    renderWithToast(<ArtistPool />)
    fireEvent.click(await screen.findByAltText('some_artist'))
    await screen.findByRole('dialog', { name: '图片预览' })
    await flush(50)

    expect(autoTagsSpy).not.toHaveBeenCalled()
    expect(compareSpy).not.toHaveBeenCalled()
    // The auto-tags panel renders its empty state instead of foreign data.
    expect(screen.getByText('暂未打标')).toBeInTheDocument()
  })
})
