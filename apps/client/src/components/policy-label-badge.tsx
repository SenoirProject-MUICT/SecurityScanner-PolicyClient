import { Badge } from '@/components/ui/badge'
import { labelTone } from '@/libs/labels/tone'

export function PolicyLabelBadge({ label, className }: { label: string; className?: string }) {
  const palette = labelTone(label)
  return <Badge variant="outline" title={label} className={`policy-label-badge label-tone-${palette}${className ? ` ${className}` : ''}`}>{label}</Badge>
}

/** The quiet form for dense lists: neutral text, with the label's colour kept on a dot. */
export function PolicyLabelDot({ label }: { label: string }) {
  return <span className="library-label" data-tone={labelTone(label)} title={label}><i aria-hidden="true" /><span>{label}</span></span>
}
