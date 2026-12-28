import type { RefObject } from 'react'
import { CopyButton } from '@/components/ui/copy-button'

export function HelpCopy({ content, label, selects, selectionLabel = 'code' }: { content: string; label: string; selects: RefObject<HTMLElement | null>; selectionLabel?: string }) {
  return <CopyButton className="copy" variant="ghost" size="sm" content={content} aria-label={`Copy ${label}`}
    selectTarget={selects} selectionLabel={selectionLabel} copiedLabel="Copied" hintClassName="copynote">Copy</CopyButton>
}
