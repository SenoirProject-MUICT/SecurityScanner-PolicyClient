import { useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { JOIN_CODE_PLACEHOLDER, JOIN_FORM_HINT, JOIN_FORM_MESSAGES } from '@/constants/workspace-form'
import { alreadyMemberWorkspaceId, checkJoinCode, formatJoinCode, joinErrorKind, type JoinErrorKind } from '@/libs/workspaces/join-code'
import './join-workspace-form.css'

type Props = {
  /** Resolves when the person has joined and the app is opening the workspace. Rejects with the server's answer. */
  onJoin: (code: string) => Promise<unknown>
  onCancel: () => void
  /** Opens a workspace the person is already in (the server named it in its 409 answer). */
  onOpenWorkspace: (workspaceId: string) => void
  isMutating: boolean
  layout: 'dialog' | 'sheet'
}

const FIELD_ID = 'workspace-join-code'
const HINT_ID = 'workspace-join-hint'
const NOTE_ID = 'workspace-join-note'
const pasteShortcut = () => (/mac|iphone|ipad/i.test(navigator.platform) ? '⌘V' : 'Ctrl+V')

/** The Join with code form without its container, so one body serves the desktop dialog and the phone sheet. */
export function JoinWorkspaceForm({ onJoin, onCancel, onOpenWorkspace, isMutating, layout }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const submitRef = useRef(false)
  const [value, setValue] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [serverError, setServerError] = useState<{ kind: JoinErrorKind; workspaceId?: string } | null>(null)
  const [phase, setPhase] = useState<'idle' | 'joining' | 'opening'>('idle')
  const [pasteHint, setPasteHint] = useState(false)

  const joining = phase !== 'idle' || isMutating
  const problem = attempted ? checkJoinCode(value) : null
  const localMessage = problem && problem !== 'empty' ? JOIN_FORM_MESSAGES[problem] : ''
  const alreadyIn = serverError?.kind === 'already-member'
  const error = localMessage || (serverError ? JOIN_FORM_MESSAGES[serverError.kind] : '')
  const invalid = Boolean(error) && !alreadyIn
  const canPaste = value === '' && typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function'

  function change(next: string, caretAtEnd: boolean) {
    setValue(caretAtEnd ? formatJoinCode(next) : next.toUpperCase())
    setAttempted(false)
    setServerError(null)
    setPasteHint(false)
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault()
    const input = event.currentTarget
    const start = input.selectionStart ?? value.length
    const end = input.selectionEnd ?? value.length
    change(value.slice(0, start) + event.clipboardData.getData('text') + value.slice(end), true)
  }

  async function pasteFromClipboard() {
    try {
      change(await navigator.clipboard.readText(), true)
    } catch {
      setPasteHint(true)
    }
    inputRef.current?.focus()
  }

  function clear() {
    change('', true)
    inputRef.current?.focus()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitRef.current || !value) return
    if (checkJoinCode(value)) {
      setAttempted(true)
      inputRef.current?.select()
      return
    }
    // State updates on the next render; Enter plus a click would slip past `disabled`.
    submitRef.current = true
    setPhase('joining')
    setServerError(null)
    try {
      await onJoin(value)
      setPhase('opening')
    } catch (cause) {
      const kind = joinErrorKind(cause)
      setServerError({ kind, workspaceId: kind === 'already-member' ? alreadyMemberWorkspaceId(cause) : undefined })
      setPhase('idle')
      if (kind !== 'already-member') requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select() })
    } finally { submitRef.current = false }
  }

  const note = <p id={NOTE_ID} className="join-note">You’ll join as a <strong>Reviewer</strong>: you can read its policies and pull requests but not change them. The owner can give you more access later.</p>
  const openExisting = alreadyIn && serverError?.workspaceId
  const primary = phase === 'opening' ? <Button type="submit" className="primary-action" disabled>Opening workspace…</Button>
    : openExisting ? <Button type="button" className="primary-action" onClick={() => onOpenWorkspace(serverError.workspaceId!)}>Open workspace</Button>
    : alreadyIn ? <Button type="button" className="primary-action" onClick={onCancel}>Close</Button>
    : <Button type="submit" className="primary-action" disabled={joining || !value}>{phase === 'joining' || isMutating ? 'Joining…' : 'Join workspace'}</Button>
  const cancel = <Button type="button" variant={layout === 'sheet' ? 'ghost' : 'outline'} disabled={joining} onClick={onCancel}>Cancel</Button>

  return <form className="join-form" onSubmit={(event) => void submit(event)} noValidate>
    <div className="join-label-row">
      <label htmlFor={FIELD_ID}>Join code</label>
      {value === '' ? canPaste && <button type="button" disabled={joining} onClick={() => void pasteFromClipboard()}>Paste</button>
        : <button type="button" aria-label="Clear code" disabled={joining} onClick={clear}>Clear</button>}
    </div>
    <div className="join-code-field" data-invalid={invalid || undefined}>
      <input ref={inputRef} id={FIELD_ID} value={value} readOnly={joining} maxLength={48} placeholder={JOIN_CODE_PLACEHOLDER} aria-invalid={invalid} aria-describedby={`${HINT_ID} ${NOTE_ID}`}
        autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" inputMode="text"
        onChange={(event) => change(event.target.value, event.target.selectionStart === event.target.value.length)}
        onBlur={() => setValue((current) => formatJoinCode(current))} onPaste={paste} />
    </div>
    <p id={HINT_ID} className="join-hint" aria-live="polite" data-tone={phase === 'opening' ? 'success' : invalid ? 'error' : undefined}>
      {phase === 'opening' ? <><Check aria-hidden="true" />Joined. Opening the workspace…</> : error || (pasteHint ? `Press ${pasteShortcut()} to paste` : JOIN_FORM_HINT)}
    </p>
    {note}
    <div className="join-actions" data-layout={layout}>{layout === 'sheet' ? <>{primary}{cancel}</> : <>{cancel}{primary}</>}</div>
  </form>
}
