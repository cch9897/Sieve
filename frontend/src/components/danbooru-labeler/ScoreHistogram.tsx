import { useState, useEffect, useRef, useCallback } from 'react'
import type { HistogramBin, CIStats } from '../../api'

/**
 * Canvas palette derived from theme CSS variables (--success/--info/--warning/
 * --danger/--purple/--muted). Re-read whenever <html data-theme> changes so the
 * histogram follows theme switches without a reload.
 */
interface HistogramPalette {
  iqrBand: string
  ciBand: string
  rejectedBar: string
  acceptedHigh: string
  acceptedMid: string
  acceptedLow: string
  acceptedBottom: string
  meanLine: string
  medianLine: string
  percentileLine: string
  axisText: string
  tickMark: string
  gridLine: string
  acceptedSwatch: string
  rejectedSwatch: string
}

function parseRgb(raw: string): [number, number, number] | null {
  const s = raw.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = h.split('').map(c => c + c).join('')
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  return null
}

function withAlpha(raw: string, a: number): string {
  const c = parseRgb(raw)
  if (!c) return raw
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`
}

function readPalette(): HistogramPalette {
  const cs = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  const purple = v('--purple', '#a78bfa')
  const success = v('--success', '#34d399')
  const info = v('--info', '#60a5fa')
  const warning = v('--warning', '#fbbf24')
  const danger = v('--danger', '#f87171')
  const muted = v('--muted', '#94a8c4')
  return {
    iqrBand: withAlpha(purple, 0.08),
    ciBand: withAlpha(success, 0.15),
    rejectedBar: withAlpha(muted, 0.35),
    acceptedHigh: withAlpha(success, 0.75),
    acceptedMid: withAlpha(info, 0.65),
    acceptedLow: withAlpha(warning, 0.55),
    acceptedBottom: withAlpha(danger, 0.5),
    meanLine: withAlpha(warning, 0.9),
    medianLine: withAlpha(purple, 0.9),
    percentileLine: withAlpha(muted, 0.4),
    axisText: withAlpha(muted, 0.6),
    tickMark: withAlpha(muted, 0.15),
    gridLine: withAlpha(muted, 0.06),
    acceptedSwatch: withAlpha(info, 0.65),
    rejectedSwatch: withAlpha(muted, 0.35),
  }
}

export default function ScoreHistogram({ histogram, ci }: { histogram: HistogramBin[]; ci: CIStats }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [tooltip, setTooltip] = useState<{ x: number; text: string } | null>(null)
  const [palette, setPalette] = useState<HistogramPalette>(() => readPalette())

  // Follow theme switches: <html data-theme="…"> drives every CSS variable above.
  useEffect(() => {
    const observer = new MutationObserver(() => setPalette(readPalette()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
    return () => observer.disconnect()
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return

    const dpr = window.devicePixelRatio || 1
    const width = container.offsetWidth
    const height = 200
    canvas.width = width * dpr
    canvas.height = height * dpr
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)

    const pad = { top: 24, right: 16, bottom: 32, left: 44 }
    const plotW = width - pad.left - pad.right
    const plotH = height - pad.top - pad.bottom

    const maxCount = Math.max(...histogram.map(b => b.count), 1)

    ctx.clearRect(0, 0, width, height)

    const sx = (v: number) => pad.left + v * plotW
    const cy = (c: number) => pad.top + plotH - (c / maxCount) * plotH

    ctx.fillStyle = palette.iqrBand
    ctx.fillRect(sx(ci.p25), pad.top, sx(ci.p75) - sx(ci.p25), plotH)

    ctx.fillStyle = palette.ciBand
    ctx.fillRect(sx(ci.ci95_lo), pad.top, sx(ci.ci95_hi) - sx(ci.ci95_lo), plotH)

    const binW = plotW / histogram.length
    histogram.forEach((bin, i) => {
      if (bin.count === 0) return
      const x = pad.left + i * binW

      if (bin.rejected > 0) {
        const rejH = (bin.rejected / maxCount) * plotH
        const rejY = pad.top + plotH - rejH
        ctx.fillStyle = palette.rejectedBar
        ctx.fillRect(x + 0.5, rejY, binW - 1, rejH)
      }

      if (bin.accepted > 0) {
        const totalH = (bin.count / maxCount) * plotH
        const accH = (bin.accepted / maxCount) * plotH
        const accY = pad.top + plotH - totalH

        const score = (bin.lo + bin.hi) / 2
        let color: string
        if (score >= 0.8) color = palette.acceptedHigh
        else if (score >= 0.6) color = palette.acceptedMid
        else if (score >= 0.4) color = palette.acceptedLow
        else color = palette.acceptedBottom

        ctx.fillStyle = color
        ctx.fillRect(x + 0.5, accY, binW - 1, accH)
      }
    })

    ctx.strokeStyle = palette.meanLine
    ctx.lineWidth = 2
    ctx.setLineDash([6, 3])
    const mx = sx(ci.mean)
    ctx.beginPath()
    ctx.moveTo(mx, pad.top)
    ctx.lineTo(mx, pad.top + plotH)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.strokeStyle = palette.medianLine
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 4])
    const medX = sx(ci.median)
    ctx.beginPath()
    ctx.moveTo(medX, pad.top)
    ctx.lineTo(medX, pad.top + plotH)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.strokeStyle = palette.percentileLine
    ctx.lineWidth = 1
    ctx.setLineDash([2, 4])
    for (const p of [ci.p10, ci.p90]) {
      const px = sx(p)
      ctx.beginPath()
      ctx.moveTo(px, pad.top)
      ctx.lineTo(px, pad.top + plotH)
      ctx.stroke()
    }
    ctx.setLineDash([])

    ctx.fillStyle = palette.axisText
    ctx.font = '10px system-ui, sans-serif'
    ctx.textAlign = 'center'
    for (let v = 0; v <= 1; v += 0.2) {
      const x = sx(v)
      ctx.fillText(`${(v * 100).toFixed(0)}%`, x, height - 8)
      ctx.strokeStyle = palette.tickMark
      ctx.beginPath()
      ctx.moveTo(x, pad.top + plotH)
      ctx.lineTo(x, pad.top + plotH + 4)
      ctx.stroke()
    }

    ctx.textAlign = 'right'
    ctx.fillStyle = palette.axisText
    const yTicks = 4
    for (let i = 0; i <= yTicks; i++) {
      const val = Math.round((maxCount / yTicks) * i)
      const y = cy(val)
      ctx.fillText(val.toLocaleString(), pad.left - 6, y + 3)
      ctx.strokeStyle = palette.gridLine
      ctx.beginPath()
      ctx.moveTo(pad.left, y)
      ctx.lineTo(width - pad.right, y)
      ctx.stroke()
    }
  }, [histogram, ci, palette])

  useEffect(() => { draw() }, [draw])

  // Redraw on container resize (window resize, orientation change, sidebar
  // collapse) — without this the canvas keeps its mount-time pixel width and
  // overflows / leaves whitespace, and hover coordinates drift.
  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => draw())
    ro.observe(container)
    return () => ro.disconnect()
  }, [draw])

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const pad = { left: 44, right: 16 }
    const plotW = container.offsetWidth - pad.left - pad.right
    const relX = (x - pad.left) / plotW
    if (relX < 0 || relX > 1) { setTooltip(null); return }
    const binIdx = Math.min(Math.floor(relX * histogram.length), histogram.length - 1)
    const bin = histogram[binIdx]
    const parts = [`${(bin.lo * 100).toFixed(0)}-${(bin.hi * 100).toFixed(0)}%: ${bin.count} 张`]
    if (bin.accepted > 0 || bin.rejected > 0) {
      parts.push(`✓${bin.accepted} ✗${bin.rejected}`)
    }
    setTooltip({
      x: e.clientX - rect.left,
      text: parts.join(' · '),
    })
  }

  return (
    <div className="mb-4">
      <div className="mb-2 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="micro-label">分数分布直方图</div>
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-[var(--muted)]">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ background: palette.acceptedSwatch }} /> 入选
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ background: palette.rejectedSwatch }} /> 未入选
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-0.5 w-3" style={{ background: palette.meanLine }} /> 均值 <span className="numeric">{(ci.mean * 100).toFixed(1)}%</span>
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-3" style={{ borderTop: '2px dashed ' + palette.medianLine }} /> 中位数 <span className="numeric">{(ci.median * 100).toFixed(1)}%</span>
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ background: palette.ciBand }} /> 95% CI
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-sm" style={{ background: palette.iqrBand }} /> IQR
          </span>
        </div>
      </div>
      <div ref={containerRef} className="relative">
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setTooltip(null)}
          className="w-full cursor-crosshair"
          aria-label="分数分布直方图"
          role="img"
        />
        {tooltip && (() => {
          const cw = containerRef.current?.offsetWidth || 300
          // Anchor away from the nearer edge so the tooltip never clips at the
          // right border (a fixed-width clamp was far narrower than the text).
          const style = tooltip.x > cw / 2
            ? { right: Math.max(cw - tooltip.x + 8, 0) }
            : { left: Math.max(tooltip.x + 8, 0) }
          return (
            <div
              className="badge-overlay numeric pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-ed-sm px-2 py-1 text-[11px] leading-none"
              style={style}
            >
              {tooltip.text}
            </div>
          )
        })()}
      </div>
      <div className="numeric mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-[var(--muted)]">
        <span>σ = {(ci.std * 100).toFixed(1)}%</span>
        <span>P10 = {(ci.p10 * 100).toFixed(0)}%</span>
        <span>P90 = {(ci.p90 * 100).toFixed(0)}%</span>
        <span>n = {ci.n.toLocaleString()}</span>
      </div>
    </div>
  )
}
