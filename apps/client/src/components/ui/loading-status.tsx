import * as React from "react"
import { cn } from "cn"

/**
 * A loading area that screen readers can hear. The shapes are only decoration, so they are hidden
 * and one short status names what is arriving. Pass `announce={false}` when a parent already
 * announces the same load, so a page with several placeholders speaks once.
 */
function LoadingStatus({
  label,
  announce = true,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { label: string; announce?: boolean }) {
  const shapes = <div className={cn(className)} aria-hidden="true" {...props}>{children}</div>
  // The status is a sibling, not a wrapper, so the loading shapes keep the page's own layout rules.
  if (!announce) return shapes
  return <>{shapes}<span role="status" className="sr-only">{label}</span></>
}

export { LoadingStatus }
