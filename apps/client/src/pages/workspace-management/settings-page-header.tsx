import type { ReactNode } from 'react'
import '@/components/settings/settings.css'

type SettingsPageHeaderProps = {
  title: string
  description: string
  /** A quiet line under the description, such as a count. */
  meta?: ReactNode
  /** Buttons aligned to the right of the title on desktop, under it on a phone. */
  actions?: ReactNode
}

/** The one header every Workspace settings section uses: the page's h1, one line of description, optional actions. */
export function SettingsPageHeader({ title, description, meta, actions }: SettingsPageHeaderProps) {
  return <header className="settings-header ws-header">
    <div className="ws-header-text">
      <h1 tabIndex={-1} data-settings-heading>{title}</h1>
      <p>{description}</p>
      {meta && <p className="ws-header-meta">{meta}</p>}
    </div>
    {actions && <div className="ws-header-actions">{actions}</div>}
  </header>
}
