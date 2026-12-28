import { useRef } from 'react'
import { CopyButton } from './copy-button'

export function CopyTextField({ value, label }: { value: string; label: 'address' | 'command' }) {
  const text = useRef<HTMLElement>(null)
  return <div className="grid w-full min-w-0 max-w-[400px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
    <code ref={text} className="flex min-h-11 items-center rounded-lg border border-[var(--border-control)] bg-[var(--surface-input)] px-3 py-2 sm:min-h-[38px]"><span className="min-w-0 select-all font-mono text-[12.5px] leading-normal [overflow-wrap:anywhere]">{value}</span></code>
    <CopyButton content={value} variant="outline" size="sm" selectTarget={text} selectionLabel={label} className="h-11 px-3.5 text-[13px] sm:h-[38px] sm:px-[13px]"
      hintClassName="col-span-full text-xs leading-relaxed text-muted-foreground" aria-label={`Copy ${label}`} copiedLabel="Copied">Copy</CopyButton>
  </div>
}
