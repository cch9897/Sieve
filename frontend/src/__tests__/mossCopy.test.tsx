import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../test/handlers'
import MossInspector from '../components/MossInspector'
import type { MossItem } from '../types'

const SHORT_CAPTION = 'A girl with silver hair.'

function makeMossItem(overrides: Partial<MossItem> = {}): MossItem {
  return {
    uid: 'uid-0001',
    pool: 'danbooru_liked',
    source: 'danbooru',
    source_id: '9001',
    tier: 'S_style',
    width: 832,
    height: 1216,
    aspect_ratio: 0.68,
    human_verdict: 'like',
    pref_score: 0.812,
    ae_exp: 0.41,
    ae_label: 'good',
    rating: 'sensitive',
    primary_artist: 'some_artist',
    artists: ['some_artist'],
    characters: ['silver_hair'],
    general_tags: ['solo', 'long_hair'],
    vlm_model: 'gemma-4-31b',
    vlm_status: 'ok',
    caption_short: SHORT_CAPTION,
    caption_medium: 'A girl with silver hair standing under the moonlight.',
    caption_long: 'A girl with silver hair stands under the moonlight, soft rim light on her hair.',
    style_desc: '',
    audit: {},
    audit_passed_lora: true,
    audit_passed_sft: true,
    audit_reject_reasons: [],
    created_at: null,
    thumb_url: '/api/thumb/moss/uid-0001.png',
    image_url: '/images/moss/uid-0001.png',
    ...overrides,
  }
}

function serveItems(items: MossItem[]) {
  server.use(
    http.get('/api/moss/items', () =>
      HttpResponse.json({ items, total: items.length, page: 1, per_page: 12, pages: 1 }),
    ),
  )
}

/** Render and wait for the initial stats/items fetches to settle (the stats
 * self-correction triggers a second items fetch, which briefly unmounts rows). */
async function renderWithCaptionRows() {
  render(<MossInspector />)
  await screen.findAllByTestId('moss-caption-copy')
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  await new Promise((r) => setTimeout(r, 100))
  return await screen.findAllByTestId('moss-caption-copy')
}

function firstCopyLabel(): string {
  return screen.getAllByTestId('moss-caption-copy')[0].textContent ?? ''
}

const origClipboard = navigator.clipboard
const origExecCommand = document.execCommand

describe('MossInspector caption copy button', () => {
  beforeEach(() => {
    serveItems([makeMossItem()])
  })

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true })
    Object.defineProperty(document, 'execCommand', { value: origExecCommand, configurable: true })
  })

  it('copies the caption through navigator.clipboard on secure origins', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    Object.defineProperty(document, 'execCommand', { value: vi.fn(() => true), configurable: true })

    const buttons = await renderWithCaptionRows()
    expect(firstCopyLabel()).toBe('复制')
    fireEvent.click(buttons[0])

    await waitFor(() => expect(firstCopyLabel()).toBe('已复制 ✓'))
    expect(writeText).toHaveBeenCalledWith(SHORT_CAPTION)
  })

  it('falls back to execCommand on insecure HTTP origins where navigator.clipboard is undefined', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const copiedValues: string[] = []
    const execCommand = vi.fn((cmd: string) => {
      if (cmd === 'copy') {
        const ta = document.querySelector('textarea')
        if (ta) copiedValues.push((ta as HTMLTextAreaElement).value)
      }
      return true
    })
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })

    const buttons = await renderWithCaptionRows()
    fireEvent.click(buttons[0])

    await waitFor(() => expect(firstCopyLabel()).toBe('已复制 ✓'))
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copiedValues).toEqual([SHORT_CAPTION])
  })

  it('reports failure and pre-selects the caption text when the clipboard is fully blocked', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
      configurable: true,
    })
    Object.defineProperty(document, 'execCommand', { value: vi.fn(() => false), configurable: true })

    const buttons = await renderWithCaptionRows()
    fireEvent.click(buttons[0])

    await waitFor(() => expect(firstCopyLabel()).toBe('复制失败，请手动 Ctrl+C'))
    expect(window.getSelection()?.toString()).toBe(SHORT_CAPTION)
  })
})
