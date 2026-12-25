import type { Ref } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/libs/utils'

type PageHeadingProps = {
  titleRef?: Ref<HTMLHeadingElement>
  title: ReactNode
  /** One line under the title (a paragraph, or a skeleton while loading). */
  description?: ReactNode
  /** Buttons on the right, top-aligned with the title. */
  actions?: ReactNode
  className?: string
}

/** The header of a detail page (sidebar pages use MainPageHeader): title (24/32, 20/28 on a phone), a muted line, and actions on the right. */
export function PageHeading({ title, description, actions, className, titleRef }: PageHeadingProps) {
  return <header className={cn('mb-5 flex items-start justify-between gap-3 sm:mb-8', className)}>
    <div className="flex min-w-0 flex-col gap-1">
      <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="page-title text-[length:var(--type-lg)] leading-[var(--leading-lg)] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere] sm:text-[length:var(--type-xl)] sm:leading-[var(--leading-xl)]">{title}</h1>
      {description && <div className="max-w-[60ch] text-[length:var(--type-sm)] leading-[var(--leading-sm)] text-muted-foreground sm:text-[length:var(--type-base)]">{description}</div>}
    </div>
    {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
  </header>
}
