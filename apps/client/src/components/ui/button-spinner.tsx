import type { ReactNode } from 'react'
import { LoaderCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/libs/utils'
import { useLoadingIndicator, type LoadingTiming } from '@/libs/hooks/use-loading-indicator'

/** The button's label and aria-busy communicate its state while the icon is decorative. */
export function ButtonSpinner({ active, delayMs, minimumVisibleMs, className, fallback, icon: Icon = LoaderCircle }: LoadingTiming & {
  active: boolean
  className?: string
  fallback?: ReactNode
  icon?: LucideIcon
}) {
  const visible = useLoadingIndicator(active, { delayMs, minimumVisibleMs })
  return visible
    ? <Icon data-slot="button-spinner" data-icon="inline-start" aria-hidden="true" className={cn('size-4 motion-safe:animate-spin', className)} />
    : fallback
}
