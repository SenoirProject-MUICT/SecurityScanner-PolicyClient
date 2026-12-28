import { useRef, useState } from 'react'
import { TextSelect } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useIsMobile } from '@/libs/hooks/use-mobile'

export function CopySelectionHint({ label, selected, className }: { label: string; selected: boolean; className?: string }) {
  return selected ? <SelectionStatus label={label} className={className} /> : null
}

function SelectionStatus({ label, className }: { label: string; className?: string }) {
  const isMobile = useIsMobile()
  return <span role="status" className={className ?? 'block text-xs leading-relaxed text-muted-foreground'}>
    The {label} is selected. {isMobile ? 'Touch and hold it, then tap Copy.' : 'Press Ctrl+C, or ⌘C on a Mac.'}
  </span>
}

export function CopySelectionDialog({ value, title, label, onClose }: { value: string | null; title: string; label: string; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  const [selected, setSelected] = useState(false)

  function select() {
    const input = field.current
    if (!input) return
    input.focus()
    input.select()
    setSelected(true)
  }

  return <Dialog open={value !== null} onOpenChange={(open) => { if (!open) { setSelected(false); onClose() } }}>
    <DialogContent layer="nested" initialFocus={field} className={isMobile
      ? 'inset-x-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0 rounded-t-[18px] rounded-b-none p-5 sm:max-w-none'
      : 'rounded-2xl p-6 sm:max-w-[480px]'}>
      <DialogTitle className="pr-7 text-[17px] font-semibold">{title}</DialogTitle>
      <DialogDescription className="sr-only">Select the {label} to copy it.</DialogDescription>
      <div className={isMobile ? 'grid gap-2' : 'flex min-w-0 items-start gap-2'}>
        <textarea ref={field} aria-label={label} value={value ?? ''} readOnly spellCheck={false}
          className="field-sizing-content max-h-[min(40dvh,16rem)] min-h-[38px] min-w-0 flex-1 resize-y rounded-lg border border-[var(--border-control)] bg-[var(--surface-input)] px-3 py-2 font-mono text-[13px] outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring/50"
          rows={3} onFocus={select}
          onSelect={(event) => {
            const input = event.currentTarget
            setSelected(input.selectionStart === 0 && input.selectionEnd === input.value.length)
          }} />
        <Button type="button" variant="outline" size="sm" className="h-11 text-[13px] sm:h-[38px]" onClick={select}><TextSelect aria-hidden="true" />Select text</Button>
      </div>
      <CopySelectionHint label={label} selected={selected} />
    </DialogContent>
  </Dialog>
}
