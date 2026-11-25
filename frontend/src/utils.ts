/** Promise-based setTimeout — for pacing animations alongside async work. */
export function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export function formatNum(n: number): string {
  if (n >= 10000) return (n / 10000).toFixed(1) + '万'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}

/**
 * Build the servable URL for an image/video `file_path` returned by the API.
 *
 * Stored paths are filesystem paths under the backend's crawler root — absolute
 * (`/mnt/nas_booru/downloads/2026-09-24/konachan/x.png`) or crawler-relative
 * (`downloads/2026-09-24/konachan/x.png`) — and both are served by the backend's
 * `/images` route, which resolves the path against its own root. Artist-pool is
 * the exception: its `file_path` is already an app URL (`/api/artist/file/<id>`)
 * and must pass through untouched.
 */
export function mediaUrl(filePath: string): string {
  return filePath.startsWith('/api/') ? filePath : `/images/${filePath}`
}

/** Animated ugoira archives (`.zip`) are served as transcoded animated WebP. */
export function animationUrl(filePath: string): string {
  return `/api/animation/${filePath}`
}

export function processNovelText(text: string): string {
  if (!text) return ''
  text = text.replace(/\[newpage\]/g, '\n\n─────────────\n\n')
  text = text.replace(/\[chapter:(.*?)\]/g, '\n\n【$1】\n\n')
  text = text.replace(/\[pixivimage:(\d+)(?:-(\d+))?\]/g, '🖼️ [插图 pixiv/$1]')
  text = text.replace(/\[jump:(\d+)\]/g, '')
  text = text.replace(/\[\[rb:(.*?)\s*>\s*(.*?)\]\]/g, '$1($2)')
  return text
}
