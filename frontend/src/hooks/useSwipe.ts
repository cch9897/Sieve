import { useCallback, useEffect, useRef, useState } from 'react'

export type SwipeDirection = 'left' | 'right' | 'up' | null

interface SwipeState {
  /** Live translate offset in px during drag, null when not dragging */
  dx: number
  dy: number
  dragging: boolean
}

interface UseSwipeOptions {
  /** Minimum drag distance to trigger (px) */
  threshold?: number
  /** Called when a swipe is committed (past threshold on release) */
  onSwipe: (dir: SwipeDirection) => void
}

/**
 * Drag-to-swipe hook for card-style UIs (Tinder-like labelers).
 * Returns event handlers + live transform state.
 *
 * Uses pointer events for unified mouse/touch support.
 * Pointer-move deltas are batched into one setState per animation frame:
 * the browser only paints once per frame anyway, so sub-frame renders are
 * wasted work. The release decision reads the latest raw deltas from a ref.
 */
export function useSwipe({ threshold = 80, onSwipe }: UseSwipeOptions) {
  const [state, setState] = useState<SwipeState>({ dx: 0, dy: 0, dragging: false })
  const start = useRef<{ x: number; y: number } | null>(null)
  const latest = useRef({ dx: 0, dy: 0 })
  const rafId = useRef<number | null>(null)
  const onSwipeRef = useRef(onSwipe)
  onSwipeRef.current = onSwipe

  const cancelRaf = useCallback(() => {
    if (rafId.current !== null) {
      cancelAnimationFrame(rafId.current)
      rafId.current = null
    }
  }, [])

  // Cancel any pending frame on unmount
  useEffect(() => cancelRaf, [cancelRaf])

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // Only respond to primary button or touch
    if (e.button !== undefined && e.button !== 0) return
    cancelRaf()
    start.current = { x: e.clientX, y: e.clientY }
    latest.current = { dx: 0, dy: 0 }
    setState({ dx: 0, dy: 0, dragging: true })
  }, [cancelRaf])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!start.current) return
    latest.current = { dx: e.clientX - start.current.x, dy: e.clientY - start.current.y }
    if (rafId.current === null) {
      rafId.current = requestAnimationFrame(() => {
        rafId.current = null
        setState({ ...latest.current, dragging: true })
      })
    }
  }, [])

  const onPointerUp = useCallback(() => {
    if (!start.current) return
    cancelRaf()
    const { dx, dy } = latest.current
    start.current = null
    latest.current = { dx: 0, dy: 0 }
    setState({ dx: 0, dy: 0, dragging: false })

    const absX = Math.abs(dx)
    const absY = Math.abs(dy)

    if (absX > threshold && absX > absY) {
      onSwipeRef.current(dx > 0 ? 'right' : 'left')
    } else if (absY > threshold && absY > absX * 0.75) {
      onSwipeRef.current('up')
    } else {
      onSwipeRef.current(null)
    }
  }, [threshold, cancelRaf])

  const onPointerCancel = useCallback(() => {
    cancelRaf()
    start.current = null
    latest.current = { dx: 0, dy: 0 }
    setState({ dx: 0, dy: 0, dragging: false })
  }, [cancelRaf])

  return {
    state,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
  }
}

/** Convert swipe state to CSS transform string for card drag */
export function swipeTransform(dx: number, dy: number): string {
  const rotation = Math.max(-12, Math.min(12, dx / 12))
  return `translate(${dx}px, ${dy}px) rotate(${rotation}deg)`
}
