import type { SVGProps } from 'react'
import { cn } from '@/libs/utils'

export type IllustrationProps = Omit<SVGProps<SVGSVGElement>, 'viewBox' | 'aria-hidden'>

export function IllustrationFrame({ className, children, ...props }: IllustrationProps) {
  return (
    <svg
      className={cn('illo', className)}
      viewBox="0 0 120 96"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  )
}
