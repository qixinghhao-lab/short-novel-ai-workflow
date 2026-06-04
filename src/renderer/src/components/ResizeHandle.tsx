import { useState, type MouseEvent as ReactMouseEvent } from 'react'

/**
 * Vertical drag handle that sits between two grid columns. Visual state
 * (`dragging`) is local; the actual width is owned by the parent via the
 * `useResizable` hook the parent owns.
 */
export function ResizeHandle({
  onStart,
  onDoubleClick,
  title
}: {
  onStart(e: ReactMouseEvent): void
  onDoubleClick?(): void
  title?: string
}) {
  const [dragging, setDragging] = useState(false)
  return (
    <div
      className={`resize-handle ${dragging ? 'dragging' : ''}`}
      title={title ?? '拖动调整宽度（双击重置）'}
      onMouseDown={(e) => {
        setDragging(true)
        onStart(e)
        const onUp = (): void => {
          setDragging(false)
          window.removeEventListener('mouseup', onUp)
        }
        window.addEventListener('mouseup', onUp)
      }}
      onDoubleClick={onDoubleClick}
    />
  )
}
