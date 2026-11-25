import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../test/handlers'
import {
  computeScaledSize,
  copySmallImageToClipboard,
  formatBytesMB,
  renderSmallImageBlob,
} from '../copySmallImage'
import Lightbox from '../components/Lightbox'
import { ToastProvider } from '../hooks/useToast'
import type { ImageItem } from '../types'

function makeImage(overrides: Partial<ImageItem> = {}): ImageItem {
  return {
    id: 1,
    source: 'pixiv',
    source_id: '12345',
    file_path: 'downloads/2026-01-01/pixiv/art.png',
    url: 'https://www.pixiv.net/artworks/12345',
    created_at: '2026-01-01',
    date: '2026-01-01',
    subfolder: null,
    is_video: false,
    thumb_url: '/api/thumb/downloads/2026-01-01/pixiv/art.png',
    ...overrides,
  }
}

describe('computeScaledSize & formatBytesMB', () => {
  it('scales down large images within maxEdge and maxPixels while preserving aspect ratio', () => {
    // 4000x2000 (2:1): long edge 1920 -> 1920x960 = 1.84M px (<= 2M px)
    expect(computeScaledSize(4000, 2000, 1920)).toEqual({ width: 1920, height: 960 })
    // 4000x4000 (1:1): capped by 2M pixel area -> 1414x1414 (uncompressed BMP ~7.6 MB < 10 MB)
    const sq = computeScaledSize(4000, 4000, 1920)
    expect(sq.width * sq.height).toBeLessThanOrEqual(2_000_000)
    expect(sq.width).toBe(sq.height)
  })

  it('never upscales images already within maxEdge and maxPixels', () => {
    expect(computeScaledSize(1200, 900, 1920)).toEqual({ width: 1200, height: 900 })
  })

  it('formats bytes cleanly in KB / MB', () => {
    expect(formatBytesMB(512 * 1024)).toBe('512 KB')
    expect(formatBytesMB(2.5 * 1024 * 1024)).toBe('2.50 MB')
  })
})

describe('renderSmallImageBlob & copySmallImageToClipboard', () => {
  const OrigImage = globalThis.Image
  const origClipboard = navigator.clipboard
  const origClipboardItem = (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem
  let canvasSizes: Array<{ w: number; h: number; mime: string }> = []
  let mockBlobBytesFn: (w: number, h: number, mime: string) => number
  let origCreateElement: typeof document.createElement

  beforeEach(() => {
    canvasSizes = []
    mockBlobBytesFn = (w, h) => Math.round(w * h * 0.5)

    class FakeImage {
      naturalWidth = 4000
      naturalHeight = 3000
      width = 4000
      height = 3000
      decoding = ''
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_val: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)

    origCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tag, options)
      if (tag === 'canvas') {
        const canvas = el as HTMLCanvasElement
        canvas.getContext = vi.fn(() => ({
          drawImage: vi.fn(),
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        })) as unknown as HTMLCanvasElement['getContext']
        canvas.toBlob = vi.fn((cb: BlobCallback, mime = 'image/png') => {
          canvasSizes.push({ w: canvas.width, h: canvas.height, mime })
          const size = mockBlobBytesFn(canvas.width, canvas.height, mime)
          const fakeBlob = new Blob([new Uint8Array(Math.min(size, 64))], { type: mime })
          Object.defineProperty(fakeBlob, 'size', { value: size })
          cb(fakeBlob)
        }) as unknown as HTMLCanvasElement['toBlob']
      }
      return el
    }) as typeof document.createElement)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal('Image', OrigImage)
    Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true })
    if (origClipboardItem === undefined) {
      delete (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem
    } else {
      vi.stubGlobal('ClipboardItem', origClipboardItem)
    }
  })

  it('iteratively shrinks PNG until under maxBytes budget (QQ <10MB guarantee)', async () => {
    // Simulate a dense painting: 6 bytes/pixel so initial 1632x1224 is ~12 MB (> 8 MB cap)
    mockBlobBytesFn = (w, h) => w * h * 6
    const maxBytes = 8 * 1024 * 1024

    const res = await renderSmallImageBlob('/images/big.png', { maxEdge: 1920, maxBytes })
    expect(canvasSizes.length).toBeGreaterThan(1)
    expect(canvasSizes[0].mime).toBe('image/png')
    expect(res.blob.size).toBeLessThanOrEqual(maxBytes)
    expect(res.width).toBeLessThan(canvasSizes[0].w)
  })

  it('writes resized PNG to navigator.clipboard when available', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
    class FakeClipboardItem {
      items: Record<string, Blob | Promise<Blob>>
      constructor(items: Record<string, Blob | Promise<Blob>>) {
        this.items = items
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)

    const res = await copySmallImageToClipboard('/images/big.png')
    expect(res.mode).toBe('copied')
    expect(res.width * res.height).toBeLessThanOrEqual(2_000_000)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('returns manual right-click PNG preview (never downloads a file) when clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const createObjectURL = vi.fn(() => 'blob:small-preview')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const res = await copySmallImageToClipboard('/images/big.png')
    expect(res.mode).toBe('manual')
    if (res.mode === 'manual') {
      expect(res.blobUrl).toBe('blob:small-preview')
    }
    expect(canvasSizes[0].mime).toBe('image/png')
    // Must NEVER trigger a file download
    expect(anchorClickSpy).not.toHaveBeenCalled()
  })
})

describe('Lightbox copy-small-image button', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/autotags/:id', () => HttpResponse.json({ found: false })),
      http.get('/api/vision-scores/compare', () => HttpResponse.json({ image_id: 1, scores: {} })),
    )
  })

  it('renders copy small image button for images and hides it for videos', async () => {
    const { rerender } = render(
      <ToastProvider>
        <Lightbox image={makeImage()} images={[makeImage()]} onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )

    expect(await screen.findByRole('button', { name: '复制小图' })).toBeInTheDocument()

    const vid = makeImage({ id: 2, is_video: true, file_path: 'downloads/2026-01-01/pixiv/v.mp4' })
    rerender(
      <ToastProvider>
        <Lightbox image={vid} images={[vid]} onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '复制小图' })).not.toBeInTheDocument()
    })
  })

  it('triggers clipboard copy when clicking the button or pressing C', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
    class FakeClipboardItem {
      constructor(public items: Record<string, Blob | Promise<Blob>>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)

    const OrigImage = globalThis.Image
    class FakeImage {
      naturalWidth = 3000
      naturalHeight = 2000
      width = 3000
      height = 2000
      decoding = ''
      onload: (() => void) | null = null
      set src(_v: string) { queueMicrotask(() => this.onload?.()) }
    }
    vi.stubGlobal('Image', FakeImage)

    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      const el = origCreate(tag, opts)
      if (tag === 'canvas') {
        const c = el as HTMLCanvasElement
        c.getContext = vi.fn(() => ({
          drawImage: vi.fn(),
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        })) as unknown as HTMLCanvasElement['getContext']
        c.toBlob = vi.fn((cb: BlobCallback, mime = 'image/png') => {
          const b = new Blob([new Uint8Array(16)], { type: mime })
          Object.defineProperty(b, 'size', { value: 1_500_000 })
          cb(b)
        }) as unknown as HTMLCanvasElement['toBlob']
      }
      return el
    }) as typeof document.createElement)

    try {
      render(
        <ToastProvider>
          <Lightbox image={makeImage()} images={[makeImage()]} onClose={vi.fn()} onNavigate={vi.fn()} />
        </ToastProvider>,
      )

      const btn = await screen.findByRole('button', { name: '复制小图' })
      fireEvent.click(btn)
      await screen.findByRole('button', { name: /已复制小图 · 1\.43 MB/ })
      expect(screen.getByText(/已复制小图到剪贴板/)).toBeInTheDocument()
      expect(write).toHaveBeenCalledTimes(1)

      // Ctrl+C must NOT trigger the C shortcut (preserve normal text copy).
      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })
      expect(write).toHaveBeenCalledTimes(1)

      // Plain C triggers copy again.
      fireEvent.keyDown(document, { key: 'c' })
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2))
    } finally {
      vi.restoreAllMocks()
      vi.stubGlobal('Image', OrigImage)
    }
  })

  it('shows inline right-click small preview card instead of downloading when clipboard API is blocked', async () => {
    const origClipboard = navigator.clipboard
    const OrigImage = globalThis.Image
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const createObjectURL = vi.fn(() => 'blob:manual-small')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    class FakeImage {
      naturalWidth = 3000
      naturalHeight = 2000
      width = 3000
      height = 2000
      decoding = ''
      onload: (() => void) | null = null
      set src(_v: string) { queueMicrotask(() => this.onload?.()) }
    }
    vi.stubGlobal('Image', FakeImage)

    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      const el = origCreate(tag, opts)
      if (tag === 'canvas') {
        const c = el as HTMLCanvasElement
        c.getContext = vi.fn(() => ({
          drawImage: vi.fn(),
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        })) as unknown as HTMLCanvasElement['getContext']
        c.toBlob = vi.fn((cb: BlobCallback, mime = 'image/png') => {
          const b = new Blob([new Uint8Array(16)], { type: mime })
          Object.defineProperty(b, 'size', { value: 1_200_000 })
          cb(b)
        }) as unknown as HTMLCanvasElement['toBlob']
      }
      return el
    }) as typeof document.createElement)

    try {
      render(
        <ToastProvider>
          <Lightbox image={makeImage()} images={[makeImage()]} onClose={vi.fn()} onNavigate={vi.fn()} />
        </ToastProvider>,
      )

      fireEvent.click(await screen.findByRole('button', { name: '复制小图' }))
      const previewImg = await screen.findByAltText('小尺寸预览（右键复制图片）')
      expect(previewImg).toHaveAttribute('src', 'blob:manual-small')
      expect(anchorClickSpy).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      vi.stubGlobal('Image', OrigImage)
      Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true })
    }
  })
})
