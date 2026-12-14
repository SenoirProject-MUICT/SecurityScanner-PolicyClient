import { useEffect, useId, useRef } from 'react'

/**
 * The Zentra Z, traced from the brand PNG: two filled outlines and one pen path that covers both.
 * The pen path is stroked wide and clipped by the outline, so the letterform fills in along the
 * writing direction. Geometry and timings come from design-loading-screen.md (D1b).
 */
const Z_OUTLINE = 'M22.8 21.0 L74.5 21.0 L78.2 22.2 L79.8 23.2 L81.8 25.2 L83.5 28.2 L84.2 31.8 L83.8 35.8 L82.5 38.8 L81.2 40.5 L71.0 50.2 L67.2 53.5 L64.5 55.0 L61.5 56.0 L60.2 56.2 L48.5 56.2 L48.2 55.0 L60.2 43.2 L60.8 42.0 L60.5 39.8 L59.0 38.2 L57.8 37.8 L36.2 37.8 L32.5 36.8 L30.0 35.5 L28.0 34.0 L26.2 32.2 L24.5 29.8 L22.8 25.0 L22.8 23.5 L22.5 23.2 L22.5 21.2Z M38.2 43.0 L50.5 43.0 L51.0 43.5 L50.8 44.8 L41.2 53.8 L38.8 56.5 L38.5 57.0 L38.5 59.2 L39.8 61.0 L40.8 61.5 L65.8 61.5 L66.0 61.8 L67.8 61.8 L70.5 62.5 L73.0 63.8 L74.5 64.8 L77.5 67.8 L78.8 69.5 L80.5 73.5 L81.0 76.0 L81.0 78.5 L80.8 78.8 L71.2 78.8 L28.2 78.8 L25.8 78.2 L22.2 76.8 L20.8 75.8 L18.8 73.8 L16.8 70.5 L15.8 67.0 L15.8 62.8 L16.5 60.2 L17.5 58.2 L19.5 55.8 L29.2 46.8 L33.8 44.2Z'
const Z_PEN = 'M20 26 L72 26 C85 26 86 39 72 46 L44 54 C24 60 15 72 30 73 L82 73'

type ZentraMarkDrawnProps = {
  className?: string
  /** Called when the ink is fully written, or immediately under reduced motion. */
  onSettled?: () => void
}

export function ZentraMarkDrawn({ className = '', onSettled }: ZentraMarkDrawnProps) {
  // useId keeps two instances from sharing a clipPath; colons are stripped for the url(#…) reference.
  const clipId = `zentra-z-${useId().replace(/:/g, '')}`
  const inkRef = useRef<SVGPathElement>(null)

  useEffect(() => {
    if (!onSettled) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onSettled()
      return
    }
    const ink = inkRef.current
    if (!ink) return
    const handleEnd = (event: AnimationEvent) => {
      if (event.animationName === 'zentra-write') onSettled()
    }
    ink.addEventListener('animationend', handleEnd)
    return () => ink.removeEventListener('animationend', handleEnd)
  }, [onSettled])

  return (
    <svg className={`zentra-drawn${className ? ` ${className}` : ''}`} viewBox="12 16 76 68" width="72" height="62" aria-hidden="true" focusable="false">
      <defs>
        <clipPath id={clipId}><path d={Z_OUTLINE} /></clipPath>
      </defs>
      <path className="zentra-drawn-ghost" d={Z_OUTLINE} />
      <path ref={inkRef} className="zentra-drawn-ink" d={Z_PEN} pathLength={1} clipPath={`url(#${clipId})`} />
    </svg>
  )
}
