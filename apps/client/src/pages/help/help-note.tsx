import type { ReactNode } from 'react'
import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from 'lucide-react'

const KINDS = {
  note: { label: 'Note', Icon: Info, tone: 'info' },
  tip: { label: 'Tip', Icon: Lightbulb, tone: 'ok' },
  important: { label: 'Important', Icon: MessageSquareWarning, tone: 'info' },
  warning: { label: 'Warning', Icon: TriangleAlert, tone: 'warn' },
  caution: { label: 'Caution', Icon: OctagonAlert, tone: 'bad' },
}

/** A coloured mark and word beside the text, with no box around it. */
export function HelpNote({ kind, children }: { kind: keyof typeof KINDS; children?: ReactNode }) {
  const { label, Icon, tone } = KINDS[kind]
  return <div className={`note ${tone}`} role="note">
    <Icon aria-hidden="true" />
    <div><strong className="lab">{label}</strong>{children}</div>
  </div>
}
