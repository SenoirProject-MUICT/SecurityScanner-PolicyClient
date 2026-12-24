import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputNumber } from '@/components/ui/input-number'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { ApiError, HttpStatus } from '@/libs/api/client'
import {
  API_KEY_TYPES,
  findApiKeyType,
  formatExpiryPreview,
  formatShortDate,
  getApiKeyTypeLabel,
} from '@/libs/api-keys/describe'
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  API_KEY_DEFAULT_SCOPE,
  API_KEY_EXPIRY_PRESETS,
  API_KEY_MAX_ACTIVE,
  API_KEY_MAX_EXPIRY_DAYS,
  API_KEY_MAX_NAME_LENGTH,
  API_KEY_MIN_EXPIRY_DAYS,
  API_KEY_NAME_COUNTER_THRESHOLD,
  type ApiKey,
  type ApiKeyScope,
  type CreateApiKeyInput,
  type CreatedApiKey,
} from '@/libs/api-keys/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { newTabProps } from '@/libs/new-tab'

type ExpiryChoice = '30' | '90' | '365' | 'custom'

export interface ApiKeyCreateDialogProps {
  open: boolean
  workspaceName: string
  activeCount: number
  replacingKey: ApiKey | null
  sessionScopeKey: string
  onClose: () => void
  onCreate: (input: CreateApiKeyInput) => Promise<CreatedApiKey>
  onRefreshKeys: () => Promise<unknown>
  onCreatedMetadata: (key: ApiKey, replaced: ApiKey | null) => void
  onForbidden: () => void
}

interface RevealedSecret {
  metadata: ApiKey
  /** Ephemeral plaintext secret held strictly in component memory for show-once reveal. */
  secret: string
}

export function ApiKeyCreateDialog({
  open,
  workspaceName,
  activeCount,
  replacingKey,
  sessionScopeKey,
  onClose,
  onCreate,
  onRefreshKeys,
  onCreatedMetadata,
  onForbidden,
}: ApiKeyCreateDialogProps) {
  const isMobile = useIsMobile()
  const [name, setName] = useState(replacingKey?.name ?? '')
  const [expiryChoice, setExpiryChoice] = useState<ExpiryChoice>(String(API_KEY_DEFAULT_EXPIRY_DAYS) as ExpiryChoice)
  const [customDays, setCustomDays] = useState('180')
  const [chosenScope, setChosenScope] = useState<ApiKeyScope>(API_KEY_DEFAULT_SCOPE)
  const [busy, setBusy] = useState(false)
  const [nameError, setNameError] = useState('')
  const [expiryError, setExpiryError] = useState('')
  const [submitError, setSubmitError] = useState('')
  const [capReached, setCapReached] = useState(false)
  const [revealed, setRevealed] = useState<RevealedSecret | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyBlocked, setCopyBlocked] = useState(false)
  const [confirmingClose, setConfirmingClose] = useState(false)

  const secretRef = useRef<HTMLDivElement>(null)
  const scopeRef = useRef(sessionScopeKey)
  const mountedRef = useRef(true)

  useEffect(() => {
    scopeRef.current = sessionScopeKey
  }, [sessionScopeKey])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Clear the secret immediately without showing the guard if session/workspace/access changes.
  const prevScopeRef = useRef(sessionScopeKey)
  useEffect(() => {
    if (prevScopeRef.current !== sessionScopeKey) {
      prevScopeRef.current = sessionScopeKey
      setRevealed(null)
      setConfirmingClose(false)
      setCopied(false)
      setCopyBlocked(false)
    }
  }, [sessionScopeKey])

  const trimmedName = name.trim()
  const parsedCustomDays = /^[0-9]+$/.test(customDays.trim()) ? Number(customDays.trim()) : Number.NaN
  const selectedDays = expiryChoice === 'custom' ? parsedCustomDays : Number(expiryChoice)
  const validPreviewDays =
    Number.isInteger(selectedDays) &&
    selectedDays >= API_KEY_MIN_EXPIRY_DAYS &&
    selectedDays <= API_KEY_MAX_EXPIRY_DAYS
      ? selectedDays
      : null
  const previewDate = validPreviewDays ? formatExpiryPreview(validPreviewDays) : null
  const showCounter = name.length >= API_KEY_NAME_COUNTER_THRESHOLD
  const nameOver = trimmedName.length > API_KEY_MAX_NAME_LENGTH
  // A replacement keeps the old key's scopes as they are, known to this app or not.
  const scopes = replacingKey?.scopes ?? [chosenScope]
  const typeLabel = getApiKeyTypeLabel(scopes)
  const typeOptions = replacingKey && !findApiKeyType(scopes)
    ? [{ scope: typeLabel, label: typeLabel, description: '' }]
    : API_KEY_TYPES

  function clearAndClose() {
    setRevealed(null)
    setConfirmingClose(false)
    setCopied(false)
    setCopyBlocked(false)
    setBusy(false)
    onClose()
  }

  function handleRequestClose() {
    if (busy) return
    if (revealed) {
      setConfirmingClose(true)
      return
    }
    clearAndClose()
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) return
    handleRequestClose()
  }

  function selectSecretText() {
    const node = secretRef.current
    if (!node) return
    const selection = window.getSelection()
    if (!selection) return
    const range = document.createRange()
    range.selectNodeContents(node)
    selection.removeAllRanges()
    selection.addRange(range)
  }

  async function handleCopySecret() {
    if (!revealed) return
    try {
      await navigator.clipboard.writeText(revealed.secret)
      if (!mountedRef.current) return
      setCopied(true)
      setCopyBlocked(false)
    } catch {
      if (!mountedRef.current) return
      setCopied(false)
      setCopyBlocked(true)
      selectSecretText()
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy || capReached) return

    let hasError = false
    if (!trimmedName) {
      setNameError('Enter a tool name.')
      hasError = true
    } else if (trimmedName.length > API_KEY_MAX_NAME_LENGTH) {
      setNameError(`Use ${API_KEY_MAX_NAME_LENGTH} characters or fewer.`)
      hasError = true
    } else {
      setNameError('')
    }

    const daysValue = expiryChoice === 'custom' ? parsedCustomDays : Number(expiryChoice)
    if (
      !Number.isInteger(daysValue) ||
      daysValue < API_KEY_MIN_EXPIRY_DAYS ||
      daysValue > API_KEY_MAX_EXPIRY_DAYS
    ) {
      setExpiryError(`Choose ${API_KEY_MIN_EXPIRY_DAYS} to ${API_KEY_MAX_EXPIRY_DAYS} days.`)
      hasError = true
    } else {
      setExpiryError('')
    }

    setSubmitError('')
    if (hasError) return

    const requestScope = sessionScopeKey
    setBusy(true)
    try {
      const created = await onCreate({
        name: trimmedName,
        expiresInDays: daysValue,
        scopes,
      })
      // Drop the secret silently if the user switched workspace, signed out, or closed while waiting.
      if (!mountedRef.current || scopeRef.current !== requestScope) return
      const { key: secret, ...metadata } = created
      setRevealed({ metadata, secret })
      setConfirmingClose(false)
      setCopied(false)
      setCopyBlocked(false)
      onCreatedMetadata(metadata, replacingKey)
    } catch (cause) {
      if (!mountedRef.current || scopeRef.current !== requestScope) return
      if (cause instanceof ApiError && cause.status === HttpStatus.Forbidden) {
        clearAndClose()
        onForbidden()
        return
      }
      if (cause instanceof ApiError && cause.status === HttpStatus.Conflict) {
        setCapReached(true)
        setSubmitError(
          `The workspace reached ${API_KEY_MAX_ACTIVE} active keys while you were filling this in, so no key was created. Revoke a key you don’t use, then create this one.`,
        )
        void onRefreshKeys()
        return
      }
      if (cause instanceof ApiError && cause.status === HttpStatus.UnprocessableEntity) {
        setSubmitError(cause.message)
        return
      }
      setSubmitError(
        cause instanceof Error
          ? `${cause.message} We refreshed the list so you can check before trying again.`
          : 'Could not create the API key. Check your connection and try again.',
      )
      void onRefreshKeys()
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const titleText = revealed
    ? 'Copy your new key'
    : replacingKey
      ? `Replace ‘${replacingKey.name}’`
      : 'Create API key'

  const headerSubtitle = revealed ? (
    `${revealed.metadata.name} · ${getApiKeyTypeLabel(revealed.metadata.scopes)} · Expires ${formatShortDate(revealed.metadata.expiresAt)}`
  ) : replacingKey ? (
    <>
      For <strong>{workspaceName}</strong>. The old key (
      <code className="api-key-prefix">{replacingKey.prefix}</code>) keeps working until you revoke it.
    </>
  ) : (
    <>
      For <strong>{workspaceName}</strong>.
    </>
  )

  const formBody = (
    <form id="api-key-create-form" className="api-key-dialog-body" onSubmit={(event) => void handleSubmit(event)} noValidate>
      {replacingKey && (
        <ol className="api-key-steps">
          <li className="is-current">Create the new key here.</li>
          <li>Put it in your tool and check that a request succeeds.</li>
          <li>Revoke the old key once its “last used” stops changing.</li>
        </ol>
      )}

      <div className="api-key-field">
        <label className="api-key-label" htmlFor="api-key-name-input">
          <span>Tool name</span>
          {showCounter && (
            <span className={`api-key-counter${nameOver ? ' is-over' : ''}`}>
              {trimmedName.length} / {API_KEY_MAX_NAME_LENGTH}
            </span>
          )}
        </label>
        <Input
          id="api-key-name-input"
          autoFocus={!isMobile}
          autoComplete="off"
          placeholder="e.g. Jenkins nightly scan"
          value={name}
          aria-invalid={Boolean(nameError) || undefined}
          onChange={(event) => {
            setName(event.currentTarget.value)
            if (nameError) setNameError('')
          }}
        />
        {nameError ? (
          <p className="api-key-error" role="alert">{nameError}</p>
        ) : (
          <p className="api-key-help">Shown in this list so you know which tool uses the key.</p>
        )}
      </div>

      <fieldset className="api-key-types" disabled={Boolean(replacingKey)}>
        <legend className="api-key-label">Key type</legend>
        {typeOptions.map((type, index) => (
          <label className="api-key-type-option" key={type.scope}>
            <input
              type="radio"
              name="api-key-type"
              checked={type.label === typeLabel}
              onChange={() => setChosenScope(type.scope)}
              aria-labelledby={`api-key-type-${index}`}
              aria-describedby={type.description ? `api-key-type-${index}-help` : undefined}
            />
            <span>
              <strong id={`api-key-type-${index}`}>{type.label}</strong>
              {type.description && <small id={`api-key-type-${index}-help`}>{type.description}</small>}
            </span>
          </label>
        ))}
        {replacingKey && <p className="api-key-help">A replacement keeps the type of the old key.</p>}
      </fieldset>

      <div className="api-key-field">
        <span className="api-key-label">Expires after</span>
        <ToggleGroup
          className="api-key-expiry-group"
          value={[expiryChoice]}
          onValueChange={(values) => {
            const next = values.at(-1) as ExpiryChoice | undefined
            if (!next) return
            setExpiryChoice(next)
            setExpiryError('')
          }}
          aria-label="Expires after"
          spacing={0}
        >
          {API_KEY_EXPIRY_PRESETS.map((days) => (
            <ToggleGroupItem key={days} value={String(days)}>
              {isMobile ? `${days} d` : `${days} days`}
            </ToggleGroupItem>
          ))}
          <ToggleGroupItem value="custom">Custom</ToggleGroupItem>
        </ToggleGroup>

        {expiryChoice === 'custom' && (
          <div className="api-key-custom-days">
            <InputNumber
              id="api-key-custom-days-input"
              aria-label="Custom expiry in days"
              value={customDays}
              aria-invalid={Boolean(expiryError) || undefined}
              onValueChange={(draft) => {
                const days = draft.trim()
                if (!/^[0-9]{0,3}$/.test(days)) return
                setCustomDays(days)
                if (expiryError) setExpiryError('')
              }}
            />
            <span className="text-sm text-(--text-secondary)">days</span>
          </div>
        )}

        {expiryError ? (
          <p className="api-key-error" role="alert">{expiryError}</p>
        ) : (
          <p className="api-key-help">
            {expiryChoice === 'custom'
              ? `${API_KEY_MIN_EXPIRY_DAYS} to ${API_KEY_MAX_EXPIRY_DAYS} whole days.${previewDate ? ` Expires on ${previewDate}.` : ''}`
              : `${previewDate ? `Expires on ${previewDate}. ` : ''}You can replace it before then.`}
          </p>
        )}
      </div>

      {submitError && (
        <p className="api-key-error" role="alert">{submitError}</p>
      )}
    </form>
  )

  const revealBody = revealed ? (
    <div className="api-key-dialog-body">
      <div className="api-key-secret-row">
        <div
          ref={secretRef}
          className="api-key-secret-value"
          data-testid="api-key-secret"
          data-sentry-mask="true"
          tabIndex={0}
          aria-label="New API key secret"
        >
          {revealed.secret}
        </div>
        <Button
          type="button"
          variant="outline"
          className={`api-key-secret-copy${copied ? ' is-copied' : ''}`}
          onClick={() => void handleCopySecret()}
        >
          {copied ? <Check data-icon="inline-start" aria-hidden="true" /> : <Copy data-icon="inline-start" aria-hidden="true" />}
          {copied ? 'Copied' : isMobile ? 'Copy key' : 'Copy'}
        </Button>
      </div>

      {copyBlocked && (
        <p className="api-key-error" role="alert">
          Your browser blocked copying. The key is selected: press ⌘C or Ctrl+C.
        </p>
      )}

      <p className="api-key-warning-line">
        Save this key in your tool’s secret store now. You won’t see it again. Clipboard history may retain it.
      </p>

      <p className="flex flex-wrap gap-x-5 gap-y-1">
        <a
          className="api-keys-link"
          href={findApiKeyType(revealed.metadata.scopes)?.guidePath ?? '/help/api'}
          {...newTabProps('See how to call it')}
        >
          See how to call it
        </a>
        <a
          className="api-keys-link"
          href={findApiKeyType(revealed.metadata.scopes)?.tryPath ?? '/help/api/try'}
          {...newTabProps('Try it')}
        >
          Try it
        </a>
      </p>
      <p className="api-key-help">Opens in a new tab. The key is not passed along; you paste it.</p>
    </div>
  ) : null

  const footerContent = revealed ? (
    confirmingClose ? (
      <div className="api-key-guard-footer">
        <p className="api-key-guard-question">
          Have you saved this key?
          <small>Once this closes, no one can see it again.</small>
        </p>
        <Button type="button" variant="outline" onClick={() => setConfirmingClose(false)}>
          Go back
        </Button>
        <Button type="button" onClick={clearAndClose}>
          Yes, close
        </Button>
      </div>
    ) : (
      <Button type="button" className={isMobile ? 'h-11 w-full' : undefined} onClick={handleRequestClose}>
        Done
      </Button>
    )
  ) : (
    <>
      {replacingKey && !isMobile && (
        <span className="api-keys-capacity mr-auto">
          Uses 1 free slot · {activeCount} of {API_KEY_MAX_ACTIVE} now
        </span>
      )}
      <Button type="button" variant="outline" className={isMobile ? 'h-11 w-full' : undefined} disabled={busy} onClick={clearAndClose}>
        {capReached ? 'Close' : 'Cancel'}
      </Button>
      <Button
        type="submit"
        form="api-key-create-form"
        className={isMobile ? 'h-11 w-full' : undefined}
        disabled={busy || capReached}
      >
        {busy ? 'Creating…' : replacingKey ? 'Create replacement' : 'Create key'}
      </Button>
    </>
  )

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="max-h-[92vh] overflow-y-auto rounded-t-2xl px-5 pb-6"
        >
          <SheetGrab onDismiss={handleRequestClose} />
          <SheetHeader className="px-0 pt-2">
            <div className="flex items-start justify-between gap-3">
              <div className="grid gap-1">
                <SheetTitle>{titleText}</SheetTitle>
                <SheetDescription>{headerSubtitle}</SheetDescription>
              </div>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={handleRequestClose}>
                <X aria-hidden="true" />
              </Button>
            </div>
          </SheetHeader>
          <div className="pt-2">{revealed ? revealBody : formBody}</div>
          <div className={revealed && confirmingClose ? 'mt-4' : 'mt-5 grid gap-2'}>{footerContent}</div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-[540px] gap-4 p-6">
        <DialogHeader className="flex-row items-start justify-between gap-4 space-y-0">
          <div className="grid gap-1">
            <DialogTitle>{titleText}</DialogTitle>
            <DialogDescription>{headerSubtitle}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={handleRequestClose}>
            <X aria-hidden="true" />
          </Button>
        </DialogHeader>
        {revealed ? revealBody : formBody}
        {revealed && confirmingClose ? (
          footerContent
        ) : (
          <DialogFooter className="-mx-6 -mb-6 rounded-b-xl px-6 py-4">
            {footerContent}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
