import { useLayoutEffect, type RefObject } from 'react'

/**
 * Moves focus to a form's first field as soon as the field exists, with no frame delay.
 * Focus that is already inside the form is left alone, so a fast person is never pulled away.
 */
export function useFocusInOnOpen(open: boolean, container: RefObject<HTMLElement | null>, fieldId: string) {
  useLayoutEffect(() => {
    if (!open) return
    const active = document.activeElement
    if (active instanceof Node && container.current?.contains(active)) return
    document.getElementById(fieldId)?.focus()
  }, [open, container, fieldId])
}
