import { useRef } from 'react'
import { CopyButton } from './copy-button'

export function CopyTextField({ value, label }: { value: string; label: 'address' | 'command' }) {
  const text = useRef<HTMLElement>(null)
  return <div className="grid min-w-0 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1">
    <code ref={text} className="select-text rounded-lg border bg-muted/40 px-2.5 py-1.5 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{value}</code>
    <CopyButton content={value} variant="outline" size="sm" selectTarget={text} selectionLabel={label}
      hintClassName="col-span-full text-xs leading-relaxed text-muted-foreground" aria-label={`Copy ${label}`} copiedLabel="Copied">Copy</CopyButton>
  </div>
}
