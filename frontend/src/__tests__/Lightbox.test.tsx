import { describe, it, expect, vi, beforeEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { render, screen } from '@testing-library/react'
import { server } from '../test/handlers'
import Lightbox from '../components/Lightbox'
import type { ImageItem } from '../types'

function makeImage(overrides: Partial<ImageItem> = {}): ImageItem {
  return {
    id: 1,
    source: 'danbooru',
    source_id: '200',
    file_path: 'downloads/2024-01-01/danbooru/x.jpg',
    url: 'https://danbooru.donmai.us/posts/200',
    created_at: '2024-01-01',
    date: '2024-01-01',
    subfolder: null,
    is_video: false,
    thumb_url: '/api/thumb/downloads/2024-01-01/danbooru/x.jpg',
    ...overrides,
  }
}

/**
 * Render the lightbox for one image and wait for both mount-time fetches to
 * paint. Their `.then` handlers call setState, so awaiting the rendered result
 * is what keeps a state update from landing after the test has ended.
 */
async function renderLightbox(image: ImageItem): Promise<HTMLElement> {
  render(<Lightbox image={image} images={[image]} onClose={vi.fn()} onNavigate={vi.fn()} />)
  await screen.findByText('general') // /api/autotags/<id> response rendered
  await screen.findByText('cmp-model-v1') // /api/vision-scores/compare response rendered
  return screen.getByRole('img')
}

describe('Lightbox media src', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/autotags/:id', () =>
        HttpResponse.json({ found: true, image_id: 1, rating: { general: 0.93 } }),
      ),
      http.get('/api/vision-scores/compare', () =>
        HttpResponse.json({
          image_id: 1,
          scores: { 'cmp-model-v1': { score: 0.5, scored_at: '2024-01-01T00:00:00Z' } },
        }),
      ),
    )
  })

  // Regression pin: the lightbox used to build the src as
  // `filePath.startsWith('/') ? filePath : '/images/' + filePath`, so an
  // absolute filesystem path was requested as-is and the SPA fallback answered
  // it with index.html (200 text/html) — the "图片加载失败" screenshot. Every
  // stored-path shape the API returns must be requested from the backend that
  // can serve it, i.e. through /images (which tolerates the doubled slash) and
  // never as a bare filesystem path.
  it.each([
    {
      name: 'an absolute crawler path',
      file_path: '/mnt/nas_booru/downloads/2026-09-24/danbooru/x.jpg',
      is_animation: false,
      src: '/images//mnt/nas_booru/downloads/2026-09-24/danbooru/x.jpg',
    },
    {
      name: 'a crawler-relative path',
      file_path: 'downloads/2024-01-01/danbooru/x.jpg',
      is_animation: false,
      src: '/images/downloads/2024-01-01/danbooru/x.jpg',
    },
    {
      name: 'an artist-pool app URL',
      file_path: '/api/artist/file/7',
      is_animation: false,
      src: '/api/artist/file/7',
    },
    {
      name: 'an absolute ugoira archive',
      file_path: '/mnt/nas_booru/downloads/2026-09-24/danbooru/x.zip',
      is_animation: true,
      src: '/api/animation//mnt/nas_booru/downloads/2026-09-24/danbooru/x.zip',
    },
  ])('requests $name as $src', async ({ file_path, is_animation, src }) => {
    const img = await renderLightbox(makeImage({ file_path, is_animation }))
    expect(img).toHaveAttribute('src', src)
  })
})
