import { useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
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

const MESSAGE_KEYS = {
  short: 'workspaces.join.tooShort',
  long: 'workspaces.join.tooLong',
  characters: 'workspaces.join.characters',
  'not-working': 'workspaces.join.notWorking',
  'already-member': 'workspaces.join.alreadyMember',
  'access-off': 'workspaces.join.accessOff',
  invalid: 'workspaces.join.invalid',
  network: 'workspaces.join.network',
} as const

/** The Join with code form without its container, so one body serves the desktop dialog and the phone sheet. */
export function JoinWorkspaceForm({ onJoin, onCancel, onOpenWorkspace, isMutating, layout }: Props) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const submitRef = useRef(false)
  const [value, setValue] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [serverError, setServerError] = useState<{ kind: JoinErrorKind; workspaceId?: string } | null>(null)
  const [phase, setPhase] = useState<'idle' | 'joining' | 'opening'>('idle')
  const [pasteHint, setPasteHint] = useState(false)

  const joining = phase !== 'idle' || isMutating
  const problem = attempted ? checkJoinCode(value) : null
  const localMessage = problem && problem !== 'empty' ? t(MESSAGE_KEYS[problem]) : ''
  const alreadyIn = serverError?.kind === 'already-member'
  const error = localMessage || (serverError ? t(MESSAGE_KEYS[serverError.kind]) : '')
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

  const note = <p id={NOTE_ID} className="join-note">{t('workspaces.join.notePrefix')}<strong>{t('roles.reviewer')}</strong>{t('workspaces.join.noteSuffix')}</p>
  const openExisting = alreadyIn && serverError?.workspaceId
  const primary = phase === 'opening' ? <Button type="submit" className="primary-action" disabled>{t('workspaces.join.opening')}</Button>
    : openExisting ? <Button type="button" className="primary-action" onClick={() => onOpenWorkspace(serverError.workspaceId!)}>{t('workspaces.join.openWorkspace')}</Button>
    : alreadyIn ? <Button type="button" className="primary-action" onClick={onCancel}>{t('workspaces.join.close')}</Button>
    : <Button type="submit" className="primary-action" disabled={joining || !value}>{phase === 'joining' || isMutating ? t('workspaces.join.joining') : t('workspaces.join.join')}</Button>
  const cancel = <Button type="button" variant={layout === 'sheet' ? 'ghost' : 'outline'} disabled={joining} onClick={onCancel}>{t('actions.cancel')}</Button>

  return <form className="join-form" onSubmit={(event) => void submit(event)} noValidate>
    <div className="join-label-row">
      <label htmlFor={FIELD_ID}>{t('workspaces.join.label')}</label>
      {value === '' ? canPaste && <button type="button" disabled={joining} onClick={() => void pasteFromClipboard()}>{t('workspaces.join.paste')}</button>
        : <button type="button" aria-label={t('workspaces.join.clearCode')} disabled={joining} onClick={clear}>{t('workspaces.join.clear')}</button>}
    </div>
    <div className="join-code-field" data-invalid={invalid || undefined}>
      <input ref={inputRef} id={FIELD_ID} value={value} readOnly={joining} maxLength={48} placeholder={t('workspaces.join.placeholder')} aria-invalid={invalid} aria-describedby={`${HINT_ID} ${NOTE_ID}`}
        autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" inputMode="text"
        onChange={(event) => change(event.target.value, event.target.selectionStart === event.target.value.length)}
        onBlur={() => setValue((current) => formatJoinCode(current))} onPaste={paste} />
    </div>
    <p id={HINT_ID} className="join-hint" aria-live="polite" data-tone={phase === 'opening' ? 'success' : invalid ? 'error' : undefined}>
      {phase === 'opening' ? <><Check aria-hidden="true" />{t('workspaces.join.joinedOpening')}</> : error || (pasteHint ? t('workspaces.join.pasteHint', { shortcut: pasteShortcut() }) : t('workspaces.join.hint'))}
    </p>
    {note}
    <div className="join-actions" data-layout={layout}>{layout === 'sheet' ? <>{primary}{cancel}</> : <>{cancel}{primary}</>}</div>
  </form>
}
