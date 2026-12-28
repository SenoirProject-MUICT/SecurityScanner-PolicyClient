import { useEffect, useRef, useState, type RefObject } from 'react'

export function selectInputFromStart(input: HTMLInputElement) {
  input.setSelectionRange(0, input.value.length, 'backward')
  input.scrollLeft = 0
  window.requestAnimationFrame(() => { input.scrollLeft = 0 })
}

function canCopyText() {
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
  const [selected, setSelected] = useState<{ node: HTMLElement; range?: Range } | null>(null)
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
    const { node, range } = selected
    function clearAfterSelectionChanges() {
      const selection = window.getSelection()
      const current = selection?.rangeCount ? selection.getRangeAt(0) : undefined
      const same = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
        ? document.activeElement === node && node.selectionStart === 0 && node.selectionEnd === node.value.length
        : range && current && range.startContainer === current.startContainer
          && range.startOffset === current.startOffset && range.endContainer === current.endContainer
          && range.endOffset === current.endOffset
      if (!same) setSelected(null)
    }
    document.addEventListener('selectionchange', clearAfterSelectionChanges)
    node.addEventListener('blur', clearAfterSelectionChanges)
    return () => {
      document.removeEventListener('selectionchange', clearAfterSelectionChanges)
      node.removeEventListener('blur', clearAfterSelectionChanges)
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
      if (node instanceof HTMLInputElement) selectInputFromStart(node)
      else node.select()
      setSelected({ node })
    } else {
      const selection = window.getSelection()
      selection?.selectAllChildren(node)
      if (selection?.rangeCount) setSelected({ node, range: selection.getRangeAt(0).cloneRange() })
    }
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
