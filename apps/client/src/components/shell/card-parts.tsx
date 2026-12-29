import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

/** One choice in a card that has turned over to ask a question. */
export function ChoiceOption({ icon, label, hint, onClick, first = false }: { icon: ReactNode; label: string; hint?: string; onClick: () => void; first?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  // When the question opens, the first answer is where the keyboard lands.
  useEffect(() => { if (first) ref.current?.focus() }, [first])
  return <button ref={ref} type="button" className="shell-card-option" onClick={onClick}>{icon}<span>{label}</span>{hint && <small>{hint}</small>}</button>
}

/** The card's question, shown in the card's own place. Esc or "Keep it" puts the card back. */
export function ChoiceView({ label, title, hint, onKeep, children }: { label: string; title: string; hint: string; onKeep: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  return <aside className="shell-card shell-card-choice" aria-label={label} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onKeep() } }}>
    <h4>{title}</h4>
    <p>{hint}</p>
    <div className="shell-card-options" role="group" aria-label={title}>{children}</div>
    <div className="shell-card-keep"><button type="button" className="shell-card-link" onClick={onKeep}>{t('cards.keepIt')}</button></div>
  </aside>
}

export const HideButton = ({ label, onClick, buttonRef }: { label: string; onClick: () => void; buttonRef?: React.Ref<HTMLButtonElement> }) =>
  <button ref={buttonRef} type="button" className="shell-card-x" aria-label={label} onClick={onClick}><X aria-hidden="true" strokeWidth={1.75} /></button>
