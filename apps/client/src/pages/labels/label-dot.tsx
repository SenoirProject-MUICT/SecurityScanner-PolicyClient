import { labelTone } from '@/libs/labels/tone'

export function LabelDot({ name }: { name: string }) {
  return <i className="labels-dot" style={{ background: `var(--label-${labelTone(name)}-text)` }} aria-hidden="true" />
}
