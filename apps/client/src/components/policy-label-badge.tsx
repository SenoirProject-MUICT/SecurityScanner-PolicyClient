import { Badge } from '@/components/ui/badge'
import { useLabelColor } from '@/libs/labels/hooks'
import './policy-label-badge.css'

export function PolicyLabelBadge({ label, className }: { label: string; className?: string }) {
  const color = useLabelColor(label)
  return <Badge variant="outline" title={label} data-color={color} className={`policy-label-badge label-tone-${color}${className ? ` ${className}` : ''}`}>{label}</Badge>
}

/** The quiet form for dense lists: neutral text, with the label's colour kept on a dot. */
export function PolicyLabelDot({ label }: { label: string }) {
  return <span className="library-label" data-color={useLabelColor(label)} title={label}><i aria-hidden="true" /><span>{label}</span></span>
}
