import type { LabelColor } from '@/libs/labels/types'
import { labelTone } from '@/libs/labels/tone'

// The colour families the name formula used, under the names the server stores them by.
const TONE_COLOR = { sage: 'green', violet: 'purple', blue: 'blue', amber: 'amber', rose: 'rose', teal: 'teal' } as const

/** The label's stored colour. Without one, the colour its name gives everywhere else. */
export function LabelDot({ name, color }: { name: string; color?: LabelColor }) {
  return <i className="labels-dot" data-color={color ?? TONE_COLOR[labelTone(name)]} aria-hidden="true" />
}
