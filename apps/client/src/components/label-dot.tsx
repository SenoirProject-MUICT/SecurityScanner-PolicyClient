import type { LabelColor } from '@/libs/labels/types'
import { labelColor } from '@/libs/labels/tone'
import { useLabelColor } from '@/libs/labels/hooks'

/** A label's colour beside its name, for a caller that already has the label. */
export function LabelDot({ name, color }: { name: string; color?: LabelColor }) {
  return <i className="labels-dot" data-color={labelColor(name, color)} aria-hidden="true" />
}

/** The same for a caller that only has the name: the colour comes from the library. */
export function NamedLabelDot({ name }: { name: string }) {
  return <i className="labels-dot" data-color={useLabelColor(name)} aria-hidden="true" />
}
