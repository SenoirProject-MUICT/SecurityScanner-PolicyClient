import { useState, type RefObject } from 'react'
import { CopyButton } from '@/components/ui/copy-button'

/**
 * The copy button on code and addresses. Some browsers refuse to copy: the text is then selected, so
 * one key press is enough.
 */
export function HelpCopy({ content, label, selects }: { content: string; label: string; selects: RefObject<HTMLElement | null> }) {
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle')

  const selectText = () => {
    setState('blocked')
    if (selects.current) window.getSelection()?.selectAllChildren(selects.current)
  }

  return <>
    <CopyButton className="copy" variant="ghost" size="sm" content={content} isCopied={state === 'copied'} aria-label={state === 'copied' ? 'Copied' : `Copy ${label}`} onCopyChange={(copied) => setState(copied ? 'copied' : 'idle')} onCopyError={selectText}>
      {state === 'copied' ? 'Copied' : 'Copy'}
    </CopyButton>
    <span className="copynote" role="status">{state === 'blocked' && 'Your browser blocked copying. The text is selected, so press Ctrl C or ⌘ C.'}</span>
  </>
}
