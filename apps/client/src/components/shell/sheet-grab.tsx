import { useRef } from 'react'

/**
 * A grab handle for sheets with custom header spacing. The date controls supply
 * their existing dismissal callback through onDismiss.
 */
export function SheetGrab({ onDismiss }: { onDismiss?: () => void }) {
  const startY = useRef<number | null>(null)
  return <div
    className="shell-sheet-grab"
    aria-hidden="true"
    data-sheet-grab=""
    data-sheet-legacy-swipe={onDismiss ? "" : undefined}
    onPointerDown={onDismiss ? (event) => { startY.current = event.clientY } : undefined}
    onPointerUp={onDismiss ? (event) => {
      const start = startY.current
      startY.current = null
      if (start !== null && event.clientY - start > 72) onDismiss()
    } : undefined}
    onPointerCancel={() => { startY.current = null }}
  />
}
