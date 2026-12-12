import { useTheme } from 'next-themes'
import { Check, Monitor, Moon, Sun } from 'lucide-react'

const choices = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

/** The same three choices as the sidebar menu, for the workspace picker's profile popover. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const current = theme ?? 'system'

  return <div className="profile-theme" role="radiogroup" aria-label="Appearance">
    <p className="profile-theme-label">Appearance</p>
    {choices.map(({ value, label, Icon }) => <button
      key={value}
      type="button"
      role="radio"
      aria-checked={current === value}
      className="profile-menu-item profile-theme-choice"
      onClick={() => setTheme(value)}
    >
      <Icon aria-hidden="true" />
      <span>{label}</span>
      {current === value && <Check className="profile-theme-check" aria-hidden="true" />}
    </button>)}
  </div>
}
