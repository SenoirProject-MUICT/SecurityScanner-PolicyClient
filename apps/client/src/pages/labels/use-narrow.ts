import { useCallback, useRef, useState } from 'react'

/** Whether the element the ref is put on is at most `maxWidth` pixels wide, and that element. */
export function useNarrow(maxWidth: number) {
  const [narrow, setNarrow] = useState(false)
  const elementRef = useRef<HTMLElement | null>(null)
  const ref = useCallback((element: HTMLElement | null) => {
    elementRef.current = element
    if (!element) return
    const measure = () => setNarrow(element.clientWidth <= maxWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [maxWidth])
  return [narrow, ref, elementRef] as const
}
