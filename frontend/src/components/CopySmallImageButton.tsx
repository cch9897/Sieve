import { useCallback, useContext, useEffect, useRef, useState, type Ref } from 'react'
import { ToastContext } from '../hooks/useToast'
import {
  copySmallImageToClipboard,
  copyTextToClipboard,
  formatBytesMB,
} from '../copySmallImage'
import { IconCheck, IconCopy } from './icons'

interface CopySmallImageButtonProps {
  src: string
  filename?: string
  disabled?: boolean
  className?: string
  buttonRef?: Ref<HTMLButtonElement>
}

type Status = 'idle' | 'working' | 'copied' | 'manual' | 'error'

interface ManualPreview {
  blobUrl: string
  width: number
  height: number
  bytes: number
  reason: string
}

/**
 * Button that copies a resized (≤1920px, ≤2M px, <8 MB) PNG of the previewed
 * image to the clipboard so QQ pastes it as an inline image instead of a file.
 *
 * Never triggers a file download. On insecure HTTP LAN origins where browsers
 * disable `navigator.clipboard.write`, opens a compact preview card of the
 * resized small PNG so the user can native right-click -> "复制图片" (or
 * whitelist the origin in chrome://flags to enable 1-click copy).
 */
export default function CopySmallImageButton({
  src,
  filename,
  disabled = false,
  className = '',
  buttonRef,
}: CopySmallImageButtonProps) {
  const toastCtx = useContext(ToastContext)
  const [status, setStatus] = useState<Status>('idle')
  const [sizeText, setSizeText] = useState('')
  const [manual, setManual] = useState<ManualPreview | null>(null)
  const [originCopied, setOriginCopied] = useState(false)
  const timerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const manualUrlRef = useRef<string | null>(null)

  const clearManual = useCallback(() => {
    if (manualUrlRef.current) {
      URL.revokeObjectURL(manualUrlRef.current)
      manualUrlRef.current = null
    }
    setManual(null)
    setOriginCopied(false)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      if (manualUrlRef.current) {
        URL.revokeObjectURL(manualUrlRef.current)
        manualUrlRef.current = null
      }
    }
  }, [])

  // Reset feedback & revoke any manual preview URL when switching images.
  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    clearManual()
    setStatus('idle')
    setSizeText('')
  }, [src, clearManual])

  const handleClick = useCallback(async () => {
    if (disabled || status === 'working' || !src) return
    clearManual()
    setStatus('working')
    try {
      const res = await copySmallImageToClipboard(src, { filename })
      if (!mountedRef.current) {
        if (res.mode === 'manual') URL.revokeObjectURL(res.blobUrl)
        return
      }
      const formatted = formatBytesMB(res.bytes)
      setSizeText(formatted)

      if (res.mode === 'copied') {
        setStatus('copied')
        toastCtx?.toast(`已复制小图到剪贴板（${res.width}×${res.height} · ${formatted}）`, 'success')
        timerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setStatus('idle')
            setSizeText('')
          }
        }, 2500)
      } else {
        manualUrlRef.current = res.blobUrl
        setManual({
          blobUrl: res.blobUrl,
          width: res.width,
          height: res.height,
          bytes: res.bytes,
          reason: res.reason,
        })
        setStatus('manual')
        toastCtx?.toast(
          `小图已生成（${res.width}×${res.height} · ${formatted}），请右键小图选择「复制图片」`,
          'warning',
        )
      }
    } catch (e) {
      if (!mountedRef.current) return
      setStatus('error')
      const msg = e instanceof Error ? e.message : '复制小图失败'
      toastCtx?.toast(msg, 'error')
      timerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setStatus('idle')
      }, 2500)
    }
  }, [disabled, status, src, filename, toastCtx, clearManual])

  const handleCopyOrigin = useCallback(async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    if (!origin) return
    const ok = await copyTextToClipboard(origin)
    if (ok && mountedRef.current) {
      setOriginCopied(true)
      toastCtx?.toast(`已复制 ${origin}`, 'success')
      window.setTimeout(() => {
        if (mountedRef.current) setOriginCopied(false)
      }, 2000)
    }
  }, [toastCtx])

  const label =
    status === 'working'
      ? '压缩复制中…'
      : status === 'copied'
        ? `已复制小图 · ${sizeText}`
        : status === 'manual'
          ? `右键下方小图复制 · ${sizeText}`
          : status === 'error'
            ? '复制失败'
            : '复制小图'

  return (
    <div className="w-full space-y-2">
      <button
        ref={buttonRef}
        type="button"
        onClick={handleClick}
        disabled={disabled || status === 'working'}
        title="缩放至 ≤1920px 且 <8MB 复制为 PNG，避免 QQ 超过 10MB 转为文件发送"
        className={[
          'btn press inline-flex items-center justify-center gap-1.5 px-3 py-2 text-center text-sm disabled:opacity-50',
          status === 'copied'
            ? 'border-[rgb(var(--success-rgb)/0.45)] bg-[var(--success-soft)] text-[var(--success)]'
            : status === 'manual'
              ? 'border-[rgb(var(--warning-rgb)/0.45)] bg-[var(--warning-soft)] text-[var(--warning)]'
              : status === 'error'
                ? 'border-[rgb(var(--danger-rgb)/0.45)] bg-[var(--danger-soft)] text-[var(--danger)]'
                : '',
          className,
        ].join(' ')}
      >
        {status === 'copied' ? (
          <IconCheck className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <IconCopy className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{label}</span>
      </button>

      {manual && (
        <div
          className="rounded-ed-lg border border-[rgb(var(--warning-rgb)/0.35)] bg-ed-surface p-3 text-xs text-[var(--muted)]"
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--text)]">
              小图已生成（{manual.width}×{manual.height} · {formatBytesMB(manual.bytes)}）
            </span>
            <button
              type="button"
              onClick={() => { clearManual(); setStatus('idle'); setSizeText('') }}
              aria-label="关闭小图复制卡片"
              className="text-[var(--muted)] hover:text-[var(--text)]"
            >
              ×
            </button>
          </div>
          <p className="mt-1 leading-5">
            {manual.reason}。请<strong className="text-[var(--text)]">右键下方小图 →「复制图片」</strong>即可直接粘贴到 QQ：
          </p>
          <div className="mt-2 flex justify-center rounded-ed-md bg-black/20 p-2">
            <img
              src={manual.blobUrl}
              alt="小尺寸预览（右键复制图片）"
              className="max-h-40 max-w-full rounded object-contain"
            />
          </div>
          {typeof window !== 'undefined' && window.isSecureContext === false && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-[11px]">
              <span className="min-w-0 flex-1 break-all">
                要开启一键复制：在 Chrome/Edge 打开 <code className="text-[var(--text)]">chrome://flags/#unsafely-treat-insecure-origin-as-secure</code> 加入当前地址并重启浏览器。
              </span>
              <button
                type="button"
                onClick={handleCopyOrigin}
                className="btn shrink-0 px-2 py-1 text-[11px]"
              >
                {originCopied ? '已复制地址' : '复制当前地址'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
