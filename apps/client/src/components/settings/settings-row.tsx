import type { ReactNode } from 'react'
import './settings.css'

type SettingsRowProps = {
  label: string
  help?: string
  /** Point the label at a form control, so the control keeps the label as its accessible name. */
  htmlFor?: string
  /** Tie a button to the help line with aria-describedby. */
  helpId?: string
  /** Let the control column grow to 520px (the open password form and the GitHub connection). */
  wide?: boolean
  className?: string
  children: ReactNode
}

/** One labelled row: a 240px label column and a flexible control column split by a divider. */
export function SettingsRow({ label, help, htmlFor, helpId, wide = false, className = '', children }: SettingsRowProps) {
  return <div className={`settings-row${wide ? ' is-wide' : ''}${className ? ` ${className}` : ''}`}>
    <div className="settings-row-label">
      {htmlFor
        ? <label className="settings-row-title" htmlFor={htmlFor}>{label}</label>
        : <span className="settings-row-title">{label}</span>}
      {help && <span className="settings-row-help" id={helpId}>{help}</span>}
    </div>
    <div className="settings-row-control">{children}</div>
  </div>
}
