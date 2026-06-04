import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import { useLocalStorage } from './useLocalStorage'

/**
 * Tracks a single resizable pane width. Returns the current width plus a
 * `startDrag(e)` handler suitable for `onMouseDown` on a splitter element.
 *
 * Width is clamped to [min, max] and persisted under `key` in localStorage.
 * `side='left'` means dragging right increases the width; `'right'` is the
 * mirror image (used for right-hand pane).
 */
export function useResizable(
  key: string,
  defaultWidth: number,
  min: number,
  max: number,
  side: 'left' | 'right' = 'left'
): { width: number; startDrag: (e: ReactMouseEvent) => void; reset: () => void } {
  const [width, setWidth] = useLocalStorage<number>(`ui.pane.${key}`, defaultWidth)
  const widthRef = useRef(width)
  widthRef.current = width

  const startDrag = useCallback(
    (e: ReactMouseEvent): void => {
      e.preventDefault()
      const startX = e.clientX
      const startW = widthRef.current
      const cursor = side === 'left' ? 'col-resize' : 'col-resize'
      document.body.style.cursor = cursor
      document.body.style.userSelect = 'none'

      const onMove = (ev: MouseEvent): void => {
        const delta = ev.clientX - startX
        const next = side === 'left' ? startW + delta : startW - delta
        setWidth(Math.max(min, Math.min(max, next)))
      }
      const onUp = (): void => {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [min, max, side, setWidth]
  )

  const reset = useCallback(() => setWidth(defaultWidth), [defaultWidth, setWidth])

  // Re-clamp if window shrinks below min — avoid stuck-offscreen panes.
  useEffect(() => {
    const onWinResize = (): void => {
      if (widthRef.current > window.innerWidth - 200) {
        setWidth(Math.max(min, Math.min(max, window.innerWidth - 400)))
      }
    }
    window.addEventListener('resize', onWinResize)
    return () => window.removeEventListener('resize', onWinResize)
  }, [min, max, setWidth])

  return { width, startDrag, reset }
}
