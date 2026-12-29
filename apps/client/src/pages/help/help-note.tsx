import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from 'lucide-react'

const KINDS = {
  note: { labelKey: 'help.note', Icon: Info, tone: 'info' },
  tip: { labelKey: 'help.tip', Icon: Lightbulb, tone: 'ok' },
  important: { labelKey: 'help.important', Icon: MessageSquareWarning, tone: 'info' },
  warning: { labelKey: 'help.warning', Icon: TriangleAlert, tone: 'warn' },
  caution: { labelKey: 'help.caution', Icon: OctagonAlert, tone: 'bad' },
} as const

/** A coloured mark and word beside the text, with no box around it. */
export function HelpNote({ kind, children }: { kind: keyof typeof KINDS; children?: ReactNode }) {
  const { t } = useTranslation()
  const { labelKey, Icon, tone } = KINDS[kind]
  return <div className={`note ${tone}`} role="note">
    <Icon aria-hidden="true" />
    <div><strong className="lab">{t(labelKey)}</strong>{children}</div>
  </div>
}
