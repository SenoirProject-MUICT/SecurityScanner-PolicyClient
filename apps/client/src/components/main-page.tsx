import type { ReactNode, Ref } from 'react'
import { cn } from '@/libs/utils'
import './main-page.css'

/** The box of a sidebar page. The app frame already pads it, so it adds no padding of its own. */
export function MainPage({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('main-page', className)}>{children}</div>
}

type MainPageHeaderProps = {
  titleRef?: Ref<HTMLHeadingElement>
  title: string
  /** The number beside the title. */
  count?: ReactNode
  countTestId?: string
  /** Buttons on the right, centred on the title line. */
  actions?: ReactNode
  description?: ReactNode
}

/** The title row of a sidebar page. It keeps its height with or without buttons, so nothing moves when they arrive. */
export function MainPageHeader({ titleRef, title, count, countTestId, actions, description }: MainPageHeaderProps) {
  return <header className="main-page-header">
    <div className="main-page-title-row">
      <div className="main-page-title">
        <div className="main-page-title-line">
          <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="page-title">{title}</h1>
          {count !== undefined && <span className="main-page-count" data-testid={countTestId}>{count}</span>}
        </div>
      </div>
      {actions && <div className="main-page-actions">{actions}</div>}
    </div>
    {description && <div className="main-page-description">{description}</div>}
  </header>
}
