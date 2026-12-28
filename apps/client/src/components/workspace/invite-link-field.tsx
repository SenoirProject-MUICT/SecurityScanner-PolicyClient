import { selectInputFromStart } from '@/libs/hooks/use-copy-text'
import { useRef } from 'react'
import { CopyButton } from '@/components/ui/copy-button'
import { Input } from '@/components/ui/input'

export function InviteLinkField({ url }: { url: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="invite-link-block">
      <div className="invite-link-row">
        <Input
          ref={inputRef}
          type="text"
          readOnly
          aria-label="Link"
          value={url}
          spellCheck={false}
          className="invite-link-input"
          onFocus={(event) => { selectInputFromStart(event.currentTarget) }}
        />
        <CopyButton variant="outline" size="default" className="invite-link-button" content={url}
          selectTarget={inputRef} selectionLabel="link" selectLabel="Select link" copiedLabel="Copied"
          hintClassName="invite-link-selected-hint col-span-full" delay={2000}>Copy link</CopyButton>
      </div>
    </div>
  )
}
