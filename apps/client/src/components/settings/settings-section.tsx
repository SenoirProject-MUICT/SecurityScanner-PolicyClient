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
  /** h3 inside a page that already has an h2 (the Settings overlay). */
  headingLevel?: 'h2' | 'h3'
}

/** A titled group of settings rows, linked by aria-labelledby. */
export function SettingsSection({ id, title, description, children, className = '', headingRef, headingTabIndex, headingLevel: Heading = 'h2' }: SettingsSectionProps) {
  return <section className={`settings-section${className ? ` ${className}` : ''}`} aria-labelledby={id}>
    <Heading id={id} ref={headingRef} tabIndex={headingTabIndex} className="settings-section-heading">{title}</Heading>
    <p className="settings-section-description">{description}</p>
    <div className="settings-section-rows">{children}</div>
  </section>
}
