import type { ReactNode, Ref } from 'react'
import './settings.css'

type SettingsSectionProps = {
  id: string
  title: string
  description: string
  children: ReactNode
  className?: string
  headingRef?: Ref<HTMLHeadingElement>
  headingTabIndex?: number
}

/** A titled group of settings rows, linked by aria-labelledby. */
export function SettingsSection({ id, title, description, children, className = '', headingRef, headingTabIndex }: SettingsSectionProps) {
  return <section className={`settings-section${className ? ` ${className}` : ''}`} aria-labelledby={id}>
    <h2 id={id} ref={headingRef} tabIndex={headingTabIndex} className="settings-section-heading">{title}</h2>
    <p className="settings-section-description">{description}</p>
    <div className="settings-section-rows">{children}</div>
  </section>
}
