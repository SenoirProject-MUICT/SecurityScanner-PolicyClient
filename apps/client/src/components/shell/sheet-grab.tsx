import { useRef } from 'react'

/**
 * The 36×4px handle at the top of a phone sheet. Dragging it down past ~72px closes the sheet,
 * the gesture people expect from a bottom sheet. Taps and short drags do nothing.
 */
export function SheetGrab({ onDismiss }: { onDismiss: () => void }) {
  const startY = useRef<number | null>(null)
  return <div
    className="shell-sheet-grab"
    aria-hidden="true"
    onPointerDown={(event) => { startY.current = event.clientY }}
    onPointerUp={(event) => {
      const start = startY.current
      startY.current = null
      if (start !== null && event.clientY - start > 72) onDismiss()
    }}
    onPointerCancel={() => { startY.current = null }}
  />
}
