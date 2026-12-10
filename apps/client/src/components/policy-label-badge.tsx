import { Badge } from '@/components/ui/badge'
import { labelTone } from '@/libs/labels/tone'

export function PolicyLabelBadge({ label, className }: { label: string; className?: string }) {
  const palette = labelTone(label)
  return <Badge variant="outline" title={label} className={`policy-label-badge label-tone-${palette}${className ? ` ${className}` : ''}`}>{label}</Badge>
}
