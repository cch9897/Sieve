/**
 * Resize an image on a canvas to a compact PNG guaranteed to stay comfortably
 * under QQ's 10 MB clipboard-to-file threshold, then write it to the system
 * clipboard.
 *
 * Never triggers a file download. When the browser blocks `navigator.clipboard.write`
 * (e.g. non-HTTPS LAN IP where `window.isSecureContext` is false), returns a
 * `manual` result containing a resized PNG object URL so the UI can display
 * the small image for native right-click -> "Copy Image" (which always writes
 * a real bitmap to the OS clipboard even on HTTP).
 */

export const DEFAULT_MAX_EDGE = 1920
/**
 * 2M pixel cap (~1885x1060 for 16:9, ~1224x1632 for 3:4, ~1414x1414 for 1:1).
 * Keeps BOTH compressed PNG (~1-3 MB) AND Windows synthesized 32-bit CF_DIB
 * bitmap (pixels * 4 <= 7.63 MB) strictly below QQ's 10 MB file threshold.
 */
export const DEFAULT_MAX_PIXELS = 2_000_000
/** 8 MB hard cap for encoded PNG bytes. */
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const MIN_LONG_EDGE = 480
const MAX_SHRINK_PASSES = 6

export interface CopySmallImageOptions {
  maxEdge?: number
  maxPixels?: number
  maxBytes?: number
  /** Kept for caller compatibility; not used for downloading. */
  filename?: string
}

export interface RenderedImage {
  blob: Blob
  width: number
  height: number
}

export type CopySmallImageResult =
  | {
      mode: 'copied'
      width: number
      height: number
      bytes: number
    }
  | {
      mode: 'manual'
      width: number
      height: number
      bytes: number
      /** Object URL of the resized PNG — caller MUST call URL.revokeObjectURL when done. */
      blobUrl: string
      /** True if fallback execCommand('copy') succeeded for rich-HTML paste targets. */
      htmlCopied: boolean
      reason: string
    }

export function formatBytesMB(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 1 : 2)} MB`
}

/**
 * Compute target dimensions fitting within both `maxEdge` on the long side and
 * `maxPixels` total area, without ever upscaling smaller images.
 */
export function computeScaledSize(
  naturalWidth: number,
  naturalHeight: number,
  maxEdge: number,
  maxPixels: number = DEFAULT_MAX_PIXELS,
): { width: number; height: number } {
  const longEdge = Math.max(naturalWidth, naturalHeight)
  const area = naturalWidth * naturalHeight
  if (longEdge <= 0 || area <= 0) return { width: 1, height: 1 }

  let ratio = 1
  if (longEdge > maxEdge) {
    ratio = Math.min(ratio, maxEdge / longEdge)
  }
  if (maxPixels > 0 && area > maxPixels) {
    ratio = Math.min(ratio, Math.sqrt(maxPixels / area))
  }
  if (ratio >= 1) {
    return { width: Math.round(naturalWidth), height: Math.round(naturalHeight) }
  }
  return {
    width: Math.max(1, Math.floor(naturalWidth * ratio)),
    height: Math.max(1, Math.floor(naturalHeight * ratio)),
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败，无法复制'))
    img.src = src
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (blob) resolve(blob)
        else reject(new Error('图片编码失败'))
      },
      mime,
      quality,
    )
  })
}

function drawToCanvas(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, width, height)
  return canvas
}

/**
 * Render `src` into a PNG blob sized within `maxEdge` & `maxPixels` and
 * iteratively shrunk until `blob.size <= maxBytes`.
 */
export async function renderSmallImageBlob(
  src: string,
  {
    maxEdge = DEFAULT_MAX_EDGE,
    maxPixels = DEFAULT_MAX_PIXELS,
    maxBytes = DEFAULT_MAX_BYTES,
  }: { maxEdge?: number; maxPixels?: number; maxBytes?: number } = {},
): Promise<RenderedImage> {
  const img = await loadImageElement(src)
  const natW = img.naturalWidth || img.width
  const natH = img.naturalHeight || img.height
  if (!natW || !natH) {
    throw new Error('无法读取图片尺寸')
  }

  let { width, height } = computeScaledSize(natW, natH, maxEdge, maxPixels)
  let blob = await canvasToBlob(drawToCanvas(img, width, height), 'image/png')

  // Adaptive shrink: if PNG encoding still exceeds the byte cap, scale down
  // proportionally until comfortably below maxBytes.
  for (let pass = 0; pass < MAX_SHRINK_PASSES && blob.size > maxBytes; pass++) {
    const longEdge = Math.max(width, height)
    if (longEdge <= MIN_LONG_EDGE) break
    const estScale = Math.min(0.84, Math.sqrt(maxBytes / blob.size) * 0.92)
    const nextLong = Math.max(MIN_LONG_EDGE, Math.floor(longEdge * estScale))
    if (nextLong >= longEdge) break
    const next = computeScaledSize(natW, natH, nextLong, 0)
    width = next.width
    height = next.height
    blob = await canvasToBlob(drawToCanvas(img, width, height), 'image/png')
  }

  return { blob, width, height }
}

function supportsImageClipboard(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  )
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片数据失败'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Best-effort legacy clipboard copy for insecure HTTP contexts.
 * Copies an `<img src="data:image/png;base64,...">` HTML snippet via
 * `document.execCommand('copy')` (some Electron apps accept it; native
 * right-click on the rendered preview card remains the universal fallback).
 */
async function tryExecCommandCopyHtmlImage(blob: Blob): Promise<boolean> {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false
  }
  try {
    const dataUrl = await blobToDataUrl(blob)
    const container = document.createElement('div')
    container.contentEditable = 'true'
    container.style.position = 'fixed'
    container.style.left = '-99999px'
    container.style.top = '0'
    container.style.opacity = '0'
    const img = document.createElement('img')
    img.src = dataUrl
    container.appendChild(img)
    document.body.appendChild(container)

    const selection = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(container)
    selection?.removeAllRanges()
    selection?.addRange(range)
    const ok = document.execCommand('copy')
    selection?.removeAllRanges()
    container.remove()
    return ok
  } catch {
    return false
  }
}

/** Copy plain text to clipboard, working on both HTTPS and HTTP origins. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fall through to execCommand
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.left = '-99999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

function buildManualResult(
  rendered: RenderedImage,
  htmlCopied: boolean,
  reason: string,
): CopySmallImageResult {
  const blobUrl = URL.createObjectURL(rendered.blob)
  return {
    mode: 'manual',
    width: rendered.width,
    height: rendered.height,
    bytes: rendered.blob.size,
    blobUrl,
    htmlCopied,
    reason,
  }
}

/**
 * Copy a QQ-friendly small PNG (≤1920px, ≤2M px, ≤8 MB) of `src` to the
 * system clipboard. Never downloads a file.
 */
export async function copySmallImageToClipboard(
  src: string,
  options: CopySmallImageOptions = {},
): Promise<CopySmallImageResult> {
  const maxEdge = options.maxEdge ?? DEFAULT_MAX_EDGE
  const maxPixels = options.maxPixels ?? DEFAULT_MAX_PIXELS
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES

  if (supportsImageClipboard()) {
    const renderPromise = renderSmallImageBlob(src, { maxEdge, maxPixels, maxBytes })
    const blobPromise = renderPromise.then(r => r.blob)
    blobPromise.catch(() => {})
    try {
      const item = new ClipboardItem({ 'image/png': blobPromise })
      await navigator.clipboard.write([item])
      const rendered = await renderPromise
      return {
        mode: 'copied',
        width: rendered.width,
        height: rendered.height,
        bytes: rendered.blob.size,
      }
    } catch {
      const rendered = await renderPromise
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': rendered.blob })])
        return {
          mode: 'copied',
          width: rendered.width,
          height: rendered.height,
          bytes: rendered.blob.size,
        }
      } catch (err) {
        const htmlCopied = await tryExecCommandCopyHtmlImage(rendered.blob)
        const detail = err instanceof Error ? err.message : '浏览器拒绝写入剪贴板'
        return buildManualResult(rendered, htmlCopied, detail)
      }
    }
  }

  // Non-secure HTTP origin (e.g. http://192.168.x.x:8780): browser disables
  // navigator.clipboard.write. Render the small PNG and return it for native
  // right-click -> "Copy Image" (plus best-effort HTML copy).
  const rendered = await renderSmallImageBlob(src, { maxEdge, maxPixels, maxBytes })
  const htmlCopied = await tryExecCommandCopyHtmlImage(rendered.blob)
  const reason =
    typeof window !== 'undefined' && window.isSecureContext === false
      ? '当前为 HTTP 非安全上下文，浏览器禁止网页直接写入图片剪贴板'
      : '当前浏览器不支持直接写入图片剪贴板'
  return buildManualResult(rendered, htmlCopied, reason)
}
