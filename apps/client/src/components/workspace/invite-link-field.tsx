import { useEffect, useRef, useState } from 'react'
import { Check, Copy, MousePointerClick } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

type InviteLinkFieldProps = {
  url: string
  plainHttp: boolean
}

export function InviteLinkField({ url, plainHttp }: InviteLinkFieldProps) {
  return <InviteLinkFieldInner key={`${plainHttp}-${url}`} url={url} plainHttp={plainHttp} />
}

function InviteLinkFieldInner({ url, plainHttp }: InviteLinkFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const timerRef = useRef<number | null>(null)
  const [copied, setCopied] = useState(false)
  const [selectMode, setSelectMode] = useState(plainHttp)
  const [selectedNotice, setSelectedNotice] = useState(false)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  function selectFromStart(input: HTMLInputElement) {
    input.setSelectionRange(0, input.value.length, 'backward')
    input.scrollLeft = 0
    window.requestAnimationFrame(() => { input.scrollLeft = 0 })
  }

  function selectLink() {
    const input = inputRef.current
    if (!input) return
    input.focus()
    selectFromStart(input)
    setSelectedNotice(true)
  }

  async function copyLink() {
    if (selectMode) {
      selectLink()
      return
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setSelectedNotice(false)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
      setSelectMode(true)
      selectLink()
    }
  }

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
          className={`invite-link-input${selectedNotice ? ' is-selected' : ''}`}
          onFocus={(event) => { selectFromStart(event.currentTarget) }}
        />
        <Button
          type="button"
          variant={selectMode ? 'outline' : 'outline'}
          className="invite-link-button"
          onClick={() => void copyLink()}
        >
          {selectMode
            ? <><MousePointerClick aria-hidden="true" data-icon="inline-start" />Select link</>
            : copied
              ? <><Check aria-hidden="true" data-icon="inline-start" />Copied</>
              : <><Copy aria-hidden="true" data-icon="inline-start" />Copy link</>}
        </Button>
      </div>
      {selectedNotice && (
        <p className="invite-link-selected-hint" role="status">
          The link is selected. Press Ctrl+C, or ⌘C on a Mac.
        </p>
      )}
    </div>
  )
}
