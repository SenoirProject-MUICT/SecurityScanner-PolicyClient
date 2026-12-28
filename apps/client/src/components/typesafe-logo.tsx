import logo from '@/assets/typesafe-logo.png'
import { cn } from '@/libs/utils'

/** Decorative: always put the word "TypeSafe" next to it. */
export function TypeSafeLogo({ className }: { className?: string }) {
  return <img src={logo} alt="" width={16} height={16} className={cn('inline-block size-4 shrink-0 rounded-full align-[-3px]', className)} />
}
