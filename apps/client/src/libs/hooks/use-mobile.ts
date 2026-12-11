import * as React from "react"

/**
 * A phone held either way. A sideways phone is wider than 767px, so width alone would give it the
 * desktop sidebar; a short viewport with a coarse pointer is the missing half.
 */
export const PHONE_LAYOUT_QUERY = "(max-width: 767px), (max-height: 480px) and (pointer: coarse)"

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState(() => typeof window !== "undefined" && window.matchMedia(PHONE_LAYOUT_QUERY).matches)

  React.useEffect(() => {
    const mql = window.matchMedia(PHONE_LAYOUT_QUERY)
    const onChange = (event: MediaQueryListEvent) => setIsMobile(event.matches)
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}
