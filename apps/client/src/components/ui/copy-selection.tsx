import { useEffect, useRef, useState, type RefObject } from 'react'
import { TextSelect } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

export function canCopyText() {
  return typeof navigator !== 'undefined' && globalThis.isSecureContext !== false
    && typeof navigator.clipboard?.writeText === 'function'
}

type CopyOptions = {
  target?: RefObject<HTMLElement | null>
  onSelect?: () => void
  onCopyChange?: (copied: boolean) => void
  delay?: number
}

/** The only clipboard writer. After a refusal the same action selects the value instead. */
export function useCopyText({ target, onSelect, onCopyChange, delay = 3000 }: CopyOptions = {}) {
  const [blocked, setBlocked] = useState(false)
  const [copied, setCopied] = useState(false)
  const [selected, setSelected] = useState<HTMLElement | null>(null)
  const [dialogValue, setDialogValue] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const mounted = useRef(false)
  const selectMode = blocked || !canCopyText()

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
    }
  }, [])

  useEffect(() => {
    if (!selected) return
    const text = selected.textContent
    function clearAfterSelectionChanges() {
      const selection = window.getSelection()
      const same = selected instanceof HTMLInputElement || selected instanceof HTMLTextAreaElement
        ? document.activeElement === selected && selected.selectionStart === 0 && selected.selectionEnd === selected.value.length
        : selection && selected?.contains(selection.anchorNode) && selected.contains(selection.focusNode)
          && selection.toString() === text
      if (!same) setSelected(null)
    }
    document.addEventListener('selectionchange', clearAfterSelectionChanges)
    selected.addEventListener('blur', clearAfterSelectionChanges)
    return () => {
      document.removeEventListener('selectionchange', clearAfterSelectionChanges)
      selected.removeEventListener('blur', clearAfterSelectionChanges)
    }
  }, [selected])

  function select(value: string) {
    onSelect?.()
    const node = target?.current
    if (!node?.getClientRects().length) {
      setDialogValue(value)
      return
    }
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      node.focus()
      node.select()
    } else {
      window.getSelection()?.selectAllChildren(node)
    }
    setSelected(node)
  }

  async function copy(value: string) {
    if (!value) return
    if (selectMode) {
      select(value)
      return
    }
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      if (!mounted.current) return
      setBlocked(true)
      select(value)
      return
    }
    if (!mounted.current) return
    setCopied(true)
    onCopyChange?.(true)
    window.clearTimeout(timer.current)
    if (delay > 0) timer.current = window.setTimeout(() => {
      setCopied(false)
      onCopyChange?.(false)
    }, delay)
  }

  return { copy, copied, selectMode, selected: selected !== null, dialogValue, closeDialog: () => setDialogValue(null) }
}

function SelectionInstructions() {
  return <>
    <span className="inline sm:hidden pointer-coarse:inline">Touch and hold it, then tap Copy.</span>
    <span className="hidden sm:inline pointer-coarse:hidden">Press Ctrl+C, or ⌘C on a Mac.</span>
  </>
}

export function CopySelectionHint({ label, selected, className }: { label: string; selected: boolean; className?: string }) {
  if (!selected) return null
  return <span role="status" className={className ?? 'block text-xs leading-relaxed text-muted-foreground'}>
    The {label} is selected. <SelectionInstructions />
  </span>
}

export function CopySelectionDialog({ value, title, label, onClose }: { value: string | null; title: string; label: string; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [selected, setSelected] = useState(false)

  function select() {
    field.current?.focus()
    field.current?.select()
  }

  return <Dialog open={value !== null} onOpenChange={(open) => { if (!open) { setSelected(false); onClose() } }}>
    <DialogContent layer="nested" initialFocus={field} className="sm:max-w-md">
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className="sr-only">Select the {label} to copy it.</DialogDescription>
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <textarea ref={field} aria-label={label} value={value ?? ''} readOnly spellCheck={false}
          className="min-w-0 flex-1 resize-y rounded-lg border bg-muted/40 px-2.5 py-2 font-mono text-sm [overflow-wrap:anywhere]"
          rows={2} onFocus={(event) => event.currentTarget.select()}
          onSelect={(event) => setSelected(event.currentTarget.selectionEnd > event.currentTarget.selectionStart)} />
        <Button type="button" variant="outline" size="sm" onClick={select}><TextSelect aria-hidden="true" />Select text</Button>
      </div>
      <CopySelectionHint label={label} selected={selected} />
    </DialogContent>
  </Dialog>
}
