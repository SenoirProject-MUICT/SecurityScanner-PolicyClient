import type { ComponentProps, ReactNode } from 'react'
import { useLoadingIndicator, type LoadingTiming } from '@/libs/hooks/use-loading-indicator'

type LoadingStatusProps = ComponentProps<'div'> & LoadingTiming & {
  label: string
  announce?: boolean
  active?: boolean
  fallback?: ReactNode
  visible?: boolean
}

/** Keep this mounted and pass active so an indicator can finish its minimum display time. */
function LoadingStatus({
  label,
  announce = true,
  active = true,
  fallback,
  delayMs,
  minimumVisibleMs,
  visible: controlledVisibility,
  children,
  ...props
}: LoadingStatusProps) {
  const timedVisibility = useLoadingIndicator(controlledVisibility === undefined && active, { delayMs, minimumVisibleMs })
  const visible = controlledVisibility ?? timedVisibility
  return <>
    {announce && (active || visible) && <span role="status" className="sr-only">{visible ? label : ''}</span>}
    {visible ? <div {...props} aria-hidden="true">{children}</div> : !active && fallback}
  </>
}

export { LoadingStatus }
