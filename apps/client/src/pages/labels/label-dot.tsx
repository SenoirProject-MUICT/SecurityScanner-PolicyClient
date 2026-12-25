import type { LabelColor } from '@/libs/labels/types'
import { labelColor } from '@/libs/labels/tone'

export function LabelDot({ name, color }: { name: string; color?: LabelColor }) {
  return <i className="labels-dot" data-color={labelColor(name, color)} aria-hidden="true" />
}
