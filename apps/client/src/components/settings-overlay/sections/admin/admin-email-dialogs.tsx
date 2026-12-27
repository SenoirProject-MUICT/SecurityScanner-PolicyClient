import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  EmailFeatureRows,
  FeatureStatusRow,
  StillWorksRows,
} from '@/components/settings/feature-status-row'
import { ApiError, HttpStatus } from '@/libs/api/client'
import {
  EMAIL_PROVIDERS,
  SES_REGIONS,
  emailFailureReason,
  formatEmailRateLimit,
  getProviderSpec,
  pollEmailTest,
  portTlsMode,
  presetHost,
  validateEmailServiceDraft,
  type EmailFormErrors,
} from '@/libs/platform/email'
import { platformService } from '@/libs/platform'
import {
  isForbiddenError,
  useCreateEmailService,
  useDeleteEmailService,
  useRefreshEmailStatus,
  useSetActiveEmail,
  useStartEmailTest,
  useUpdateEmailService,
} from '@/libs/platform/hooks'
import type {
  EmailProvider,
  EmailServiceItem,
  EmailSettings,
  EmailTestResult,
  EmailTlsMode,
} from '@/libs/platform/types'
import { EmailProviderLogo } from './email-logos'
import './admin.css'
import './admin-email.css'
import '@/components/settings/settings-button.css'

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function mapServerError(error: unknown): {
  passwordError?: string
  formError?: string
  fieldErrors?: EmailFormErrors
} {
  if (!(error instanceof ApiError)) {
    return { formError: 'Couldn’t reach Zentra. Check your connection and try again.' }
  }
  if (error.status === HttpStatus.TooManyRequests) {
    return { formError: formatEmailRateLimit(error.retryAfterSeconds) }
  }
  if (error.code === 'current_password_incorrect' || (error.status === HttpStatus.BadRequest && /password/i.test(error.message))) {
    return { passwordError: 'That password isn’t right.' }
  }
  if (error.code === 'https_required') {
    return { formError: 'Set up HTTPS before you set up email. Run sudo zentra address on the server.' }
  }
  if (error.code === 'service_limit_reached') {
    return { formError: 'You already have 20 saved services. Delete one before adding another.' }
  }
  if (error.code === 'revision_conflict' || error.code === 'generation_conflict') {
    return { formError: 'These email settings changed elsewhere. Close this window and reload.' }
  }
  if (error.code === 'service_active') {
    return { formError: 'This service is in use. Switch or turn off email first.' }
  }
  if (error.code === 'secret_required') {
    return { fieldErrors: { secret: error.message } }
  }
  if (error.code === 'smtp_destination_not_allowed') {
    return { fieldErrors: { host: error.message } }
  }
  if (error.fields) {
    const mapped: EmailFormErrors = {}
    for (const [key, msg] of Object.entries(error.fields)) {
      if (
        key === 'label'
        || key === 'fromEmail'
        || key === 'fromName'
        || key === 'username'
        || key === 'secret'
        || key === 'region'
        || key === 'host'
        || key === 'port'
        || key === 'tlsMode'
        || key === 'currentPassword'
      ) {
        mapped[key] = msg
      }
    }
    if (Object.keys(mapped).length > 0) return { fieldErrors: mapped }
  }
  return { formError: error.message || 'Couldn’t save right now. Try again.' }
}

function serverSummary(provider: EmailProvider, region: string): string {
  const spec = getProviderSpec(provider)
  if (!spec.host) return ''
  return `Server: ${presetHost(provider, region)}, port ${spec.defaultPort}, encrypted.`
}

type TestPhase =
  | { kind: 'idle' }
  | { kind: 'running'; state: 'queued' | 'sending' }
  | { kind: 'pending'; result: EmailTestResult }
  | { kind: 'submitted'; result: EmailTestResult }
  | { kind: 'failed'; result: EmailTestResult }

export function AddEmailServiceDialog({
  open,
  initialProvider,
  settings,
  ownerEmail,
  onClose,
  onActivated,
}: {
  open: boolean
  initialProvider?: EmailProvider | null
  settings: EmailSettings
  ownerEmail: string
  onClose: () => void
  onActivated: (label: string) => void
}) {
  const createMutation = useCreateEmailService()
  const testMutation = useStartEmailTest()
  const activeMutation = useSetActiveEmail()
  const refreshEmailStatus = useRefreshEmailStatus()
  const activeService = settings.services.find((s) => s.id === settings.activeServiceId) ?? null

  const [step, setStep] = useState<'pick' | 'details'>(initialProvider ? 'details' : 'pick')
  const [provider, setProvider] = useState<EmailProvider>(initialProvider ?? 'brevo')
  const [savedService, setSavedService] = useState<EmailServiceItem | null>(null)

  const [label, setLabel] = useState(() => (initialProvider ? getProviderSpec(initialProvider).name : 'Brevo'))
  const [fromName, setFromName] = useState('Zentra')
  const [fromEmail, setFromEmail] = useState('')
  const [region, setRegion] = useState('us-east-1')
  const [host, setHost] = useState('')
  const [port, setPort] = useState(() => String(getProviderSpec(initialProvider ?? 'brevo').defaultPort))
  const [tlsMode, setTlsMode] = useState<EmailTlsMode>(() => (initialProvider === 'resend' ? 'implicit' : 'starttls'))
  const [username, setUsername] = useState('')
  const [secret, setSecret] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')

  const [fieldErrors, setFieldErrors] = useState<EmailFormErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [phase, setPhase] = useState<TestPhase>({ kind: 'idle' })

  const abortRef = useRef<AbortController | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    abortRef.current?.abort()
    setSecret('')
    setCurrentPassword('')
  }, [])

  const spec = getProviderSpec(provider)
  const isBusy = createMutation.isPending || testMutation.isPending || activeMutation.isPending || phase.kind === 'running'

  function clearSecrets() {
    setSecret('')
    setCurrentPassword('')
  }

  function handleClose() {
    if (phase.kind === 'running') {
      abortRef.current?.abort()
      setPhase({ kind: 'idle' })
    }
    if (createMutation.isPending || activeMutation.isPending) return
    clearSecrets()
    onClose()
  }

  function selectProvider(next: EmailProvider) {
    const nextSpec = getProviderSpec(next)
    setProvider(next)
    setLabel(next === 'other' ? '' : nextSpec.name)
    setPort(String(nextSpec.defaultPort))
    setTlsMode(portTlsMode(nextSpec.defaultPort) ?? 'starttls')
    setFieldErrors({})
    setFormError(null)
  }

  async function runSaveAndTest(event: FormEvent) {
    event.preventDefault()
    if (isBusy) return
    setFormError(null)
    setFieldErrors({})

    // If the service was already saved on the previous try (e.g. test failed or rate-limited), only re-test it.
    if (!savedService) {
      const errors = validateEmailServiceDraft({
        mode: 'create',
        provider,
        label,
        fromEmail,
        fromName,
        username,
        secret,
        region,
        host,
        port,
        tlsMode,
        currentPassword,
        hostChanged: false,
      })
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors)
        return
      }
    } else if (!currentPassword) {
      setFieldErrors({ currentPassword: 'Enter your Zentra password.' })
      passwordRef.current?.focus()
      return
    }

    const passwordCopy = currentPassword
    const secretCopy = secret
    const usernameCopy = username
    setCurrentPassword('')

    try {
      let target = savedService
      if (!target) {
        const portNum = Number(port.trim())
        target = await createMutation.mutateAsync({
          provider,
          label: label.trim(),
          fromEmail: fromEmail.trim(),
          fromName: fromName.trim(),
          username: provider === 'resend' ? undefined : usernameCopy.trim(),
          secret: secretCopy,
          region: provider === 'ses' ? region : undefined,
          host: provider === 'other' ? host.trim() : undefined,
          port: portNum,
          tlsMode: portTlsMode(portNum) ?? tlsMode,
          currentPassword: passwordCopy,
        })
        setSavedService(target)
        // Clear only after the server has actually saved the service and its key.
        setSecret('')
      }

      const controller = new AbortController()
      abortRef.current = controller
      setPhase({ kind: 'running', state: 'queued' })

      const started = await testMutation.mutateAsync({
        id: target.id,
        input: {
          revision: target.revision,
          generation: settings.generation,
          currentPassword: passwordCopy,
        },
        idempotencyKey: makeIdempotencyKey(),
      })

      const outcome = await pollEmailTest(started, {
        signal: controller.signal,
        fetchTest: (testId) => platformService.getEmailTest(testId),
        onProgress: (update) => {
          if (update.delivery.state === 'queued' || update.delivery.state === 'sending') {
            setPhase({ kind: 'running', state: update.delivery.state })
          }
        },
      })
      if (!outcome) return

      refreshEmailStatus()
      if (outcome.timedOut) {
        setPhase({ kind: 'pending', result: outcome.result })
      } else if (outcome.result.delivery.state === 'submitted') {
        setPhase({ kind: 'submitted', result: outcome.result })
      } else {
        setPhase({ kind: 'failed', result: outcome.result })
      }
    } catch (error) {
      setPhase({ kind: 'idle' })
      if (isForbiddenError(error)) {
        clearSecrets()
        onClose()
        return
      }
      const mapped = mapServerError(error)
      if (mapped.fieldErrors) setFieldErrors((prev) => ({ ...prev, ...mapped.fieldErrors }))
      if (mapped.passwordError) {
        setFieldErrors((prev) => ({ ...prev, currentPassword: mapped.passwordError }))
        passwordRef.current?.focus()
      }
      if (mapped.formError) setFormError(mapped.formError)
    } finally {
      createMutation.reset()
      testMutation.reset()
    }
  }

  async function confirmUseSaved(result: EmailTestResult) {
    if (!savedService || activeMutation.isPending) return
    setFormError(null)
    try {
      await activeMutation.mutateAsync({
        serviceId: savedService.id,
        testId: result.id,
        generation: result.generation,
      })
      clearSecrets()
      onActivated(savedService.label)
    } catch (error) {
      if (isForbiddenError(error)) {
        onClose()
        return
      }
      const mapped = mapServerError(error)
      setFormError(mapped.formError ?? 'Couldn’t switch email services. Try again.')
    }
  }

  function clearFieldError(key: keyof EmailFormErrors) {
    if (fieldErrors[key]) setFieldErrors((prev) => ({ ...prev, [key]: undefined }))
    if (formError) setFormError(null)
  }

  const title = phase.kind === 'submitted'
    ? 'Did the test email arrive?'
    : phase.kind === 'pending'
      ? 'Test email is taking longer than expected'
      : phase.kind === 'failed'
        ? (phase.result.delivery.state === 'cancelled'
          ? 'Test email was cancelled'
          : `${savedService?.label ?? spec.name} can’t send email`)
        : step === 'pick'
          ? 'Add an email service'
          : `Add ${spec.name}`

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) handleClose() }}>
      <DialogContent
        layer="nested"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md"
        showCloseButton={!activeMutation.isPending && !createMutation.isPending}
      >
        {phase.kind === 'submitted' && savedService ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={savedService.provider} size={24} />
                <span>{title}</span>
              </DialogTitle>
              <DialogDescription>
                Look for “Zentra test email” in the inbox of {ownerEmail || 'your email address'}, and in the spam folder.
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? `${activeService.label} is still in use. It stays saved after you switch.`
                : 'The mail server accepted the test email. Email isn’t turned on until you confirm.'}
            </p>
            {formError && <p className="adm-field-error" style={{ marginTop: 10 }} role="alert">{formError}</p>}
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={activeMutation.isPending} onClick={handleClose}>
                It didn’t arrive
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={activeMutation.isPending}
                onClick={() => void confirmUseSaved(phase.result)}
              >
                {activeMutation.isPending ? 'Switching…' : `It arrived, use ${savedService.label}`}
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'pending' && savedService ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={savedService.provider} size={24} />
                <span>{title}</span>
              </DialogTitle>
              <DialogDescription>
                Zentra is still waiting for the result. It will show on the Email page once the mail server answers.
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? `${activeService.label} stays in use.`
                : 'Email stays off until a test email succeeds.'}
            </p>
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'failed' && savedService ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={savedService.provider} size={24} />
                <span>{title}</span>
              </DialogTitle>
              <DialogDescription>
                {activeService ? 'Zentra didn’t switch.' : 'Email wasn’t turned on.'} The service details were saved so you can fix them and try again.
              </DialogDescription>
            </DialogHeader>
            <ul className="em-fail-list">
              <FeatureStatusRow
                icon={<EmailProviderLogo provider={savedService.provider} size={22} />}
                name={savedService.label}
                meta={phase.result.delivery.state === 'cancelled'
                  ? 'The test email was cancelled before it finished.'
                  : emailFailureReason(phase.result.delivery.failureCode, savedService.label)}
                status="cant-send"
              />
              {activeService && (
                <FeatureStatusRow
                  icon={<EmailProviderLogo provider={activeService.provider} size={22} />}
                  name={activeService.label}
                  meta="In use"
                  status="connected"
                />
              )}
            </ul>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>Close</Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => {
                  setPhase({ kind: 'idle' })
                  setFormError(null)
                }}
              >
                Try again
              </Button>
            </DialogFooter>
          </>
        ) : step === 'pick' ? (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {activeService
                  ? `${activeService.label} stays in use until you switch.`
                  : 'Choose the service that will send Zentra’s emails.'}
              </DialogDescription>
            </DialogHeader>
            <div className="em-provider-list" role="radiogroup" aria-label="Email service provider">
              {EMAIL_PROVIDERS.map((item) => {
                const selected = provider === item.id
                return (
                  <label
                    key={item.id}
                    className={`em-provider-option${selected ? ' is-selected' : ''}`}
                  >
                    <input
                      type="radio"
                      name="email-provider"
                      className="em-provider-radio"
                      value={item.id}
                      checked={selected}
                      onChange={() => selectProvider(item.id)}
                    />
                    <EmailProviderLogo provider={item.id} size={26} />
                    <span className="em-provider-copy">
                      <strong>{item.name}</strong>
                      <small>{item.subtitle}</small>
                    </span>
                  </label>
                )
              })}
            </div>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>Cancel</Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => setStep('details')}
              >
                Continue with {spec.name}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => void runSaveAndTest(e)} noValidate>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={provider} size={24} />
                <span>{title}</span>
              </DialogTitle>
              {provider !== 'other' && (
                <DialogDescription>{serverSummary(provider, region)}</DialogDescription>
              )}
            </DialogHeader>

            <div className="em-form-grid">
              {!savedService && (
                <>
                  {provider === 'other' && (
                    <>
                      <div className="adm-dialog-field">
                        <label htmlFor="em-add-label">Name</label>
                        <Input
                          id="em-add-label"
                          value={label}
                          disabled={isBusy}
                          placeholder="Office mail server"
                          aria-invalid={fieldErrors.label ? true : undefined}
                          aria-describedby={fieldErrors.label ? 'em-add-label-err' : 'em-add-label-help'}
                          onChange={(e) => { setLabel(e.target.value); clearFieldError('label') }}
                        />
                        {fieldErrors.label
                          ? <span id="em-add-label-err" className="adm-field-error" role="alert">{fieldErrors.label}</span>
                          : <small id="em-add-label-help">Only you see this name.</small>}
                      </div>

                      <div className="em-form-two">
                        <div className="adm-dialog-field">
                          <label htmlFor="em-add-host">Server address</label>
                          <Input
                            id="em-add-host"
                            value={host}
                            disabled={isBusy}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="smtp.example.org"
                            aria-invalid={fieldErrors.host ? true : undefined}
                            aria-describedby={fieldErrors.host ? 'em-add-host-err' : undefined}
                            onChange={(e) => { setHost(e.target.value); clearFieldError('host') }}
                          />
                          {fieldErrors.host && <span id="em-add-host-err" className="adm-field-error" role="alert">{fieldErrors.host}</span>}
                        </div>
                        <div className="adm-dialog-field">
                          <label htmlFor="em-add-port">Port</label>
                          <InputNumber
                            id="em-add-port"
                            value={port}
                            disabled={isBusy}
                            aria-invalid={fieldErrors.port ? true : undefined}
                            aria-describedby={fieldErrors.port ? 'em-add-port-err' : undefined}
                            onValueChange={(next) => {
                              setPort(next)
                              const matched = portTlsMode(Number(next))
                              if (matched) setTlsMode(matched)
                              clearFieldError('port')
                              clearFieldError('tlsMode')
                            }}
                          />
                          {fieldErrors.port && <span id="em-add-port-err" className="adm-field-error" role="alert">{fieldErrors.port}</span>}
                        </div>
                      </div>

                      <div className="adm-dialog-field">
                        <label htmlFor="em-add-tls">Encryption</label>
                        <Select
                          value={tlsMode}
                          onValueChange={(value) => {
                            if (value === 'starttls' || value === 'implicit') {
                              setTlsMode(value)
                              clearFieldError('tlsMode')
                            }
                          }}
                          disabled={isBusy}
                        >
                          <SelectTrigger id="em-add-tls" className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="starttls">STARTTLS (ports 587 and 2525)</SelectItem>
                            <SelectItem value="implicit">Implicit TLS (port 465)</SelectItem>
                          </SelectContent>
                        </Select>
                        {fieldErrors.tlsMode && <span id="em-add-tls-err" className="adm-field-error" role="alert">{fieldErrors.tlsMode}</span>}
                      </div>
                    </>
                  )}

                  {provider === 'ses' && (
                    <div className="adm-dialog-field">
                      <label htmlFor="em-add-region">Region</label>
                      <Select
                        value={region}
                        onValueChange={(value) => {
                          if (value) {
                            setRegion(value)
                            clearFieldError('region')
                          }
                        }}
                        disabled={isBusy}
                      >
                        <SelectTrigger id="em-add-region" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SES_REGIONS.map((item) => (
                            <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {fieldErrors.region && <span id="em-add-region-err" className="adm-field-error" role="alert">{fieldErrors.region}</span>}
                    </div>
                  )}

                  {spec.usernameLabel && (
                    <div className="adm-dialog-field">
                      <label htmlFor="em-add-username">{spec.usernameLabel}</label>
                      <Input
                        id="em-add-username"
                        value={username}
                        disabled={isBusy}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={fieldErrors.username ? true : undefined}
                        aria-describedby={fieldErrors.username ? 'em-add-username-err' : spec.usernameHelp ? 'em-add-username-help' : undefined}
                        onChange={(e) => { setUsername(e.target.value); clearFieldError('username') }}
                      />
                      {fieldErrors.username
                        ? <span id="em-add-username-err" className="adm-field-error" role="alert">{fieldErrors.username}</span>
                        : spec.usernameHelp ? <small id="em-add-username-help">{spec.usernameHelp}</small> : null}
                    </div>
                  )}

                  <div className="adm-dialog-field">
                    <label htmlFor="em-add-secret">{spec.secretLabel}</label>
                    <Input
                      id="em-add-secret"
                      type="password"
                      value={secret}
                      disabled={isBusy}
                      autoComplete="new-password"
                      aria-invalid={fieldErrors.secret ? true : undefined}
                      aria-describedby={fieldErrors.secret ? 'em-add-secret-err' : 'em-add-secret-help'}
                      onChange={(e) => { setSecret(e.target.value); clearFieldError('secret') }}
                    />
                    {fieldErrors.secret
                      ? <span id="em-add-secret-err" className="adm-field-error" role="alert">{fieldErrors.secret}</span>
                      : <small id="em-add-secret-help">{spec.secretHelp}</small>}
                  </div>

                  <div className="adm-dialog-field">
                    <label htmlFor="em-add-from">Send emails from</label>
                    <Input
                      id="em-add-from"
                      type="email"
                      value={fromEmail}
                      disabled={isBusy}
                      placeholder="zentra@acme.example"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={fieldErrors.fromEmail ? true : undefined}
                      aria-describedby={fieldErrors.fromEmail ? 'em-add-from-err' : 'em-add-from-help'}
                      onChange={(e) => { setFromEmail(e.target.value); clearFieldError('fromEmail') }}
                    />
                    {fieldErrors.fromEmail
                      ? <span id="em-add-from-err" className="adm-field-error" role="alert">{fieldErrors.fromEmail}</span>
                      : <small id="em-add-from-help">{spec.fromHelp}</small>}
                  </div>

                  {provider !== 'other' && (
                    <div className="adm-dialog-field">
                      <label htmlFor="em-add-label">Label</label>
                      <Input
                        id="em-add-label"
                        value={label}
                        disabled={isBusy}
                        aria-invalid={fieldErrors.label ? true : undefined}
                        aria-describedby={fieldErrors.label ? 'em-add-label-err' : 'em-add-label-help'}
                        onChange={(e) => { setLabel(e.target.value); clearFieldError('label') }}
                      />
                      {fieldErrors.label
                        ? <span id="em-add-label-err" className="adm-field-error" role="alert">{fieldErrors.label}</span>
                        : <small id="em-add-label-help">Shown in Settings. Helpful when you save more than one {spec.name} service.</small>}
                    </div>
                  )}

                  <div className="adm-dialog-field">
                    <label htmlFor="em-add-from-name">Sender name</label>
                    <Input
                      id="em-add-from-name"
                      value={fromName}
                      disabled={isBusy}
                      aria-invalid={fieldErrors.fromName ? true : undefined}
                      aria-describedby={fieldErrors.fromName ? 'em-add-from-name-err' : undefined}
                      onChange={(e) => { setFromName(e.target.value); clearFieldError('fromName') }}
                    />
                    {fieldErrors.fromName && <span id="em-add-from-name-err" className="adm-field-error" role="alert">{fieldErrors.fromName}</span>}
                  </div>
                </>
              )}

              {savedService && (
                <p className="adm-muted" style={{ marginTop: 8 }}>
                  {savedService.label} is saved. Enter your password to send the test email again.
                </p>
              )}

              <div className="adm-dialog-field">
                <label htmlFor="em-add-password">Your Zentra password</label>
                <Input
                  ref={passwordRef}
                  id="em-add-password"
                  type="password"
                  value={currentPassword}
                  disabled={isBusy}
                  autoComplete="current-password"
                  aria-invalid={fieldErrors.currentPassword ? true : undefined}
                  aria-describedby={fieldErrors.currentPassword ? 'em-add-password-err' : 'em-add-password-help'}
                  onChange={(e) => { setCurrentPassword(e.target.value); clearFieldError('currentPassword') }}
                />
                {fieldErrors.currentPassword
                  ? <span id="em-add-password-err" className="adm-field-error" role="alert">{fieldErrors.currentPassword}</span>
                  : (
                    <small id="em-add-password-help">
                      The test email goes to {ownerEmail || 'your email address'}, your own address.
                    </small>
                  )}
              </div>
            </div>

            {provider === 'ses' && (
              <p className="em-sandbox-note">
                A new Amazon SES account only delivers to addresses you verified there. Ask Amazon for production access before you invite people.
              </p>
            )}

            {phase.kind === 'running' && (
              <p className="em-test-progress" role="status">
                <LoaderCircle aria-hidden="true" strokeWidth={1.9} />
                <span>{phase.state === 'queued' ? 'Waiting to send test email…' : 'Sending test email…'}</span>
              </p>
            )}

            {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

            <DialogFooter className="mt-5">
              {!savedService && !initialProvider ? (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={isBusy} onClick={() => setStep('pick')}>
                  Back
                </Button>
              ) : (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={createMutation.isPending} onClick={handleClose}>
                  Cancel
                </Button>
              )}
              <Button type="submit" className="settings-button settings-button-primary" disabled={isBusy}>
                {phase.kind === 'running'
                  ? 'Sending test email…'
                  : savedService
                    ? 'Send test email'
                    : 'Save and send test email'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function EditEmailServiceDialog({
  service,
  activeService,
  onClose,
}: {
  service: EmailServiceItem
  activeService: EmailServiceItem | null
  onClose: () => void
}) {
  const updateMutation = useUpdateEmailService()
  const spec = getProviderSpec(service.provider)

  const [label, setLabel] = useState(service.label)
  const [fromEmail, setFromEmail] = useState(service.fromEmail)
  const [fromName, setFromName] = useState(service.fromName)
  const [region, setRegion] = useState(service.region ?? 'us-east-1')
  const [host, setHost] = useState(service.host)
  const [port, setPort] = useState(String(service.port))
  const [tlsMode, setTlsMode] = useState<EmailTlsMode>(service.tlsMode)
  const [username, setUsername] = useState('')
  const [secret, setSecret] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<EmailFormErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    setSecret('')
    setCurrentPassword('')
  }, [])

  const nextHost = service.provider === 'other' ? host.trim().toLowerCase() : presetHost(service.provider, region)
  const hostChanged = nextHost !== service.host.toLowerCase()

  function handleClose() {
    if (updateMutation.isPending) return
    setSecret('')
    setCurrentPassword('')
    onClose()
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (updateMutation.isPending) return
    setFieldErrors({})
    setFormError(null)

    const errors = validateEmailServiceDraft({
      mode: 'edit',
      provider: service.provider,
      label,
      fromEmail,
      fromName,
      username,
      secret,
      region,
      host,
      port,
      tlsMode,
      currentPassword,
      hostChanged,
    })
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      return
    }

    const passwordCopy = currentPassword
    const secretCopy = secret
    const usernameCopy = username
    setCurrentPassword('')

    try {
      const portNum = Number(port.trim())
      await updateMutation.mutateAsync({
        id: service.id,
        input: {
          revision: service.revision,
          label: label.trim(),
          fromEmail: fromEmail.trim(),
          fromName: fromName.trim(),
          ...(service.provider === 'ses' ? { region } : {}),
          ...(service.provider === 'other' ? { host: host.trim() } : {}),
          port: portNum,
          tlsMode: portTlsMode(portNum) ?? tlsMode,
          ...(usernameCopy.trim() && service.provider !== 'resend' ? { username: usernameCopy.trim() } : {}),
          ...(secretCopy ? { secret: secretCopy } : {}),
          currentPassword: passwordCopy,
        },
      })
      // Keep the typed key until the save succeeds so retrying a wrong password never drops it.
      setSecret('')
      onClose()
    } catch (error) {
      if (isForbiddenError(error)) {
        setSecret('')
        onClose()
        return
      }
      const mapped = mapServerError(error)
      if (mapped.fieldErrors) setFieldErrors((prev) => ({ ...prev, ...mapped.fieldErrors }))
      if (mapped.passwordError) {
        setFieldErrors((prev) => ({ ...prev, currentPassword: mapped.passwordError }))
        passwordRef.current?.focus()
      }
      if (mapped.formError) setFormError(mapped.formError)
    } finally {
      updateMutation.reset()
    }
  }

  function clearFieldError(key: keyof EmailFormErrors) {
    if (fieldErrors[key]) setFieldErrors((prev) => ({ ...prev, [key]: undefined }))
    if (formError) setFormError(null)
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) handleClose() }}>
      <DialogContent
        layer="nested"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md"
        showCloseButton={!updateMutation.isPending}
      >
        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          <DialogHeader>
            <DialogTitle className="em-dialog-title">
              <EmailProviderLogo provider={service.provider} size={24} />
              <span>Edit {service.label}</span>
            </DialogTitle>
            <DialogDescription>
              {activeService ? `${activeService.label} stays in use.` : 'Saved keys are never shown again.'}
            </DialogDescription>
          </DialogHeader>

          <div className="em-form-grid">
            {service.provider === 'ses' && (
              <div className="adm-dialog-field">
                <label htmlFor="em-edit-region">Region</label>
                <Select
                  value={region}
                  onValueChange={(value) => { if (value) { setRegion(value); clearFieldError('region') } }}
                  disabled={updateMutation.isPending}
                >
                  <SelectTrigger id="em-edit-region" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SES_REGIONS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.region && <span className="adm-field-error" role="alert">{fieldErrors.region}</span>}
              </div>
            )}

            {service.provider === 'other' && (
              <>
                <div className="adm-dialog-field">
                  <label htmlFor="em-edit-label">Name</label>
                  <Input
                    id="em-edit-label"
                    value={label}
                    disabled={updateMutation.isPending}
                    aria-invalid={fieldErrors.label ? true : undefined}
                    onChange={(e) => { setLabel(e.target.value); clearFieldError('label') }}
                  />
                  {fieldErrors.label && <span className="adm-field-error" role="alert">{fieldErrors.label}</span>}
                </div>
                <div className="em-form-two">
                  <div className="adm-dialog-field">
                    <label htmlFor="em-edit-host">Server address</label>
                    <Input
                      id="em-edit-host"
                      value={host}
                      disabled={updateMutation.isPending}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={fieldErrors.host ? true : undefined}
                      onChange={(e) => { setHost(e.target.value); clearFieldError('host') }}
                    />
                    {fieldErrors.host && <span className="adm-field-error" role="alert">{fieldErrors.host}</span>}
                  </div>
                  <div className="adm-dialog-field">
                    <label htmlFor="em-edit-port">Port</label>
                    <InputNumber
                      id="em-edit-port"
                      value={port}
                      disabled={updateMutation.isPending}
                      aria-invalid={fieldErrors.port ? true : undefined}
                      onValueChange={(next) => {
                        setPort(next)
                        const matched = portTlsMode(Number(next))
                        if (matched) setTlsMode(matched)
                        clearFieldError('port')
                        clearFieldError('tlsMode')
                      }}
                    />
                    {fieldErrors.port && <span className="adm-field-error" role="alert">{fieldErrors.port}</span>}
                  </div>
                </div>
                <div className="adm-dialog-field">
                  <label htmlFor="em-edit-tls">Encryption</label>
                  <Select
                    value={tlsMode}
                    onValueChange={(value) => { if (value === 'starttls' || value === 'implicit') { setTlsMode(value); clearFieldError('tlsMode') } }}
                    disabled={updateMutation.isPending}
                  >
                    <SelectTrigger id="em-edit-tls" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="starttls">STARTTLS (ports 587 and 2525)</SelectItem>
                      <SelectItem value="implicit">Implicit TLS (port 465)</SelectItem>
                    </SelectContent>
                  </Select>
                  {fieldErrors.tlsMode && <span className="adm-field-error" role="alert">{fieldErrors.tlsMode}</span>}
                </div>
              </>
            )}

            {spec.usernameLabel && (
              <div className="adm-dialog-field">
                <label htmlFor="em-edit-username">New {spec.usernameLabel.toLowerCase()}</label>
                <Input
                  id="em-edit-username"
                  value={username}
                  disabled={updateMutation.isPending}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={fieldErrors.username ? true : undefined}
                  aria-describedby={fieldErrors.username ? 'em-edit-username-err' : 'em-edit-username-help'}
                  onChange={(e) => { setUsername(e.target.value); clearFieldError('username') }}
                />
                {fieldErrors.username
                  ? <span id="em-edit-username-err" className="adm-field-error" role="alert">{fieldErrors.username}</span>
                  : (
                    <small id="em-edit-username-help">
                      {service.hasSecret && !hostChanged
                        ? 'Leave this empty to keep the saved login.'
                        : 'Enter the login again for the new server.'}
                    </small>
                  )}
              </div>
            )}

            <div className="adm-dialog-field">
              <label htmlFor="em-edit-secret">{spec.newSecretLabel}</label>
              <Input
                id="em-edit-secret"
                type="password"
                value={secret}
                disabled={updateMutation.isPending}
                autoComplete="new-password"
                aria-invalid={fieldErrors.secret ? true : undefined}
                aria-describedby={fieldErrors.secret ? 'em-edit-secret-err' : 'em-edit-secret-help'}
                onChange={(e) => { setSecret(e.target.value); clearFieldError('secret') }}
              />
              {fieldErrors.secret
                ? <span id="em-edit-secret-err" className="adm-field-error" role="alert">{fieldErrors.secret}</span>
                : (
                  <small id="em-edit-secret-help">
                    {!service.hasSecret
                      ? 'The saved key can’t be read. Enter a new key.'
                      : hostChanged
                        ? 'Enter the key again for the new server.'
                        : 'A key is saved. Leave this empty to keep it.'}
                  </small>
                )}
            </div>

            <div className="adm-dialog-field">
              <label htmlFor="em-edit-from">Send emails from</label>
              <Input
                id="em-edit-from"
                type="email"
                value={fromEmail}
                disabled={updateMutation.isPending}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={fieldErrors.fromEmail ? true : undefined}
                aria-describedby={fieldErrors.fromEmail ? 'em-edit-from-err' : 'em-edit-from-help'}
                onChange={(e) => { setFromEmail(e.target.value); clearFieldError('fromEmail') }}
              />
              {fieldErrors.fromEmail
                ? <span id="em-edit-from-err" className="adm-field-error" role="alert">{fieldErrors.fromEmail}</span>
                : <small id="em-edit-from-help">{spec.fromHelp}</small>}
            </div>

            <div className="adm-dialog-field">
              <label htmlFor="em-edit-from-name">Sender name</label>
              <Input
                id="em-edit-from-name"
                value={fromName}
                disabled={updateMutation.isPending}
                aria-invalid={fieldErrors.fromName ? true : undefined}
                aria-describedby={fieldErrors.fromName ? 'em-edit-from-name-err' : undefined}
                onChange={(e) => { setFromName(e.target.value); clearFieldError('fromName') }}
              />
              {fieldErrors.fromName && <span id="em-edit-from-name-err" className="adm-field-error" role="alert">{fieldErrors.fromName}</span>}
            </div>

            <div className="adm-dialog-field">
              <label htmlFor="em-edit-password">Your Zentra password</label>
              <Input
                ref={passwordRef}
                id="em-edit-password"
                type="password"
                value={currentPassword}
                disabled={updateMutation.isPending}
                autoComplete="current-password"
                aria-invalid={fieldErrors.currentPassword ? true : undefined}
                aria-describedby={fieldErrors.currentPassword ? 'em-edit-password-err' : 'em-edit-password-help'}
                onChange={(e) => { setCurrentPassword(e.target.value); clearFieldError('currentPassword') }}
              />
              {fieldErrors.currentPassword
                ? <span id="em-edit-password-err" className="adm-field-error" role="alert">{fieldErrors.currentPassword}</span>
                : <small id="em-edit-password-help">Zentra asks again before it changes a saved service.</small>}
            </div>
          </div>

          {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

          <DialogFooter className="mt-5">
            <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={updateMutation.isPending} onClick={handleClose}>
              Cancel
            </Button>
            <Button type="submit" className="settings-button settings-button-primary" disabled={updateMutation.isPending}>
              {updateMutation.isPending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function TestEmailDialog({
  service,
  mode,
  settings,
  ownerEmail,
  onClose,
  onActivated,
  onEditInstead,
}: {
  service: EmailServiceItem
  mode: 'switch' | 'test'
  settings: EmailSettings
  ownerEmail: string
  onClose: () => void
  onActivated: (label: string) => void
  onEditInstead?: (service: EmailServiceItem) => void
}) {
  const testMutation = useStartEmailTest()
  const activeMutation = useSetActiveEmail()
  const refreshEmailStatus = useRefreshEmailStatus()
  const activeService = settings.services.find((s) => s.id === settings.activeServiceId) ?? null
  const isSwitch = mode === 'switch' && service.id !== settings.activeServiceId

  const [password, setPassword] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [phase, setPhase] = useState<TestPhase>({ kind: 'idle' })
  const abortRef = useRef<AbortController | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    abortRef.current?.abort()
    setPassword('')
  }, [])

  const isBusy = testMutation.isPending || activeMutation.isPending || phase.kind === 'running'

  function handleClose() {
    abortRef.current?.abort()
    setPassword('')
    onClose()
  }

  async function handleSendTest(event: FormEvent) {
    event.preventDefault()
    if (isBusy) return
    setPasswordError(null)
    setFormError(null)
    if (!password) {
      setPasswordError('Enter your Zentra password.')
      passwordRef.current?.focus()
      return
    }

    const passwordCopy = password
    setPassword('')
    const controller = new AbortController()
    abortRef.current = controller
    setPhase({ kind: 'running', state: 'queued' })

    try {
      const started = await testMutation.mutateAsync({
        id: service.id,
        input: {
          revision: service.revision,
          generation: settings.generation,
          currentPassword: passwordCopy,
        },
        idempotencyKey: makeIdempotencyKey(),
      })

      const outcome = await pollEmailTest(started, {
        signal: controller.signal,
        fetchTest: (testId) => platformService.getEmailTest(testId),
        onProgress: (update) => {
          if (update.delivery.state === 'queued' || update.delivery.state === 'sending') {
            setPhase({ kind: 'running', state: update.delivery.state })
          }
        },
      })
      if (!outcome) return

      refreshEmailStatus()
      if (outcome.timedOut) {
        setPhase({ kind: 'pending', result: outcome.result })
      } else if (outcome.result.delivery.state === 'submitted') {
        setPhase({ kind: 'submitted', result: outcome.result })
      } else {
        setPhase({ kind: 'failed', result: outcome.result })
      }
    } catch (error) {
      setPhase({ kind: 'idle' })
      if (isForbiddenError(error)) {
        handleClose()
        return
      }
      const mapped = mapServerError(error)
      if (mapped.passwordError) {
        setPasswordError(mapped.passwordError)
        passwordRef.current?.focus()
      }
      if (mapped.formError) setFormError(mapped.formError)
    } finally {
      testMutation.reset()
    }
  }

  async function handleConfirmSwitch(result: EmailTestResult) {
    if (activeMutation.isPending) return
    setFormError(null)
    try {
      await activeMutation.mutateAsync({
        serviceId: service.id,
        testId: result.id,
        generation: result.generation,
      })
      onActivated(service.label)
    } catch (error) {
      if (isForbiddenError(error)) {
        handleClose()
        return
      }
      const mapped = mapServerError(error)
      setFormError(mapped.formError ?? 'Couldn’t switch email services. Try again.')
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) handleClose() }}>
      <DialogContent
        layer="nested"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md"
        showCloseButton={!activeMutation.isPending}
      >
        {phase.kind === 'submitted' && isSwitch ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>Did the test email arrive?</span>
              </DialogTitle>
              <DialogDescription>
                Look for “Zentra test email” in the inbox of {ownerEmail || 'your email address'}, and in the spam folder.
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? `${activeService.label} is still in use. It stays saved after you switch.`
                : 'Email stays off until you confirm.'}
            </p>
            {formError && <p className="adm-field-error" style={{ marginTop: 10 }} role="alert">{formError}</p>}
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={activeMutation.isPending} onClick={handleClose}>
                It didn’t arrive
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={activeMutation.isPending}
                onClick={() => void handleConfirmSwitch(phase.result)}
              >
                {activeMutation.isPending ? 'Switching…' : `It arrived, use ${service.label}`}
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'submitted' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>Test email accepted</span>
              </DialogTitle>
              <DialogDescription>
                {service.label} accepted the test email to {ownerEmail || 'your email address'}. Check your inbox and spam folder.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'pending' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>Test email is taking longer than expected</span>
              </DialogTitle>
              <DialogDescription>
                Zentra is still waiting for the result. It will show on the Email page once the mail server answers.
              </DialogDescription>
            </DialogHeader>
            {isSwitch && (
              <p className="adm-muted" style={{ marginTop: 8 }}>
                {activeService ? `${activeService.label} stays in use.` : 'Email stays off until a test email succeeds.'}
              </p>
            )}
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'failed' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{phase.result.delivery.state === 'cancelled' ? 'Test email was cancelled' : `${service.label} can’t send email`}</span>
              </DialogTitle>
              <DialogDescription>
                {isSwitch ? 'Zentra didn’t switch.' : 'The test email wasn’t accepted.'}
              </DialogDescription>
            </DialogHeader>
            <ul className="em-fail-list">
              <FeatureStatusRow
                icon={<EmailProviderLogo provider={service.provider} size={22} />}
                name={service.label}
                meta={phase.result.delivery.state === 'cancelled'
                  ? 'The test email was cancelled before it finished.'
                  : emailFailureReason(phase.result.delivery.failureCode, service.label)}
                status="cant-send"
              />
              {isSwitch && activeService && (
                <FeatureStatusRow
                  icon={<EmailProviderLogo provider={activeService.provider} size={22} />}
                  name={activeService.label}
                  meta="In use"
                  status="connected"
                />
              )}
            </ul>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>Close</Button>
              {isSwitch && onEditInstead && (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={() => onEditInstead(service)}>
                  Edit {service.label}
                </Button>
              )}
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => {
                  setPhase({ kind: 'idle' })
                  setFormError(null)
                }}
              >
                Try again
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => void handleSendTest(e)} noValidate>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{isSwitch ? `Switch to ${service.label}?` : 'Send a test email'}</span>
              </DialogTitle>
              <DialogDescription>
                {isSwitch
                  ? `Zentra sends a test email first.${activeService ? ` ${activeService.label} stays in use until it arrives.` : ''}`
                  : `Zentra sends a test email through ${service.label}.`}
              </DialogDescription>
            </DialogHeader>
            <div className="adm-dialog-field">
              <label htmlFor="em-test-password">Your Zentra password</label>
              <Input
                ref={passwordRef}
                id="em-test-password"
                type="password"
                value={password}
                disabled={isBusy}
                autoComplete="current-password"
                aria-invalid={passwordError ? true : undefined}
                aria-describedby={passwordError ? 'em-test-password-err' : 'em-test-password-help'}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (passwordError) setPasswordError(null)
                  if (formError) setFormError(null)
                }}
              />
              {passwordError
                ? <span id="em-test-password-err" className="adm-field-error" role="alert">{passwordError}</span>
                : (
                  <small id="em-test-password-help">
                    The test email goes to {ownerEmail || 'your email address'}, your own address.
                  </small>
                )}
            </div>

            {phase.kind === 'running' && (
              <p className="em-test-progress" role="status">
                <LoaderCircle aria-hidden="true" strokeWidth={1.9} />
                <span>{phase.state === 'queued' ? 'Waiting to send test email…' : 'Sending test email…'}</span>
              </p>
            )}

            {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>Cancel</Button>
              <Button type="submit" className="settings-button settings-button-primary" disabled={isBusy}>
                {phase.kind === 'running' ? 'Sending test email…' : 'Send test email'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function TurnOffEmailDialog({
  open,
  generation,
  onClose,
}: {
  open: boolean
  generation: number
  onClose: () => void
}) {
  const activeMutation = useSetActiveEmail()
  const [error, setError] = useState<string | null>(null)
  const keepRef = useRef<HTMLButtonElement>(null)

  async function handleTurnOff() {
    if (activeMutation.isPending) return
    setError(null)
    try {
      await activeMutation.mutateAsync({
        serviceId: null,
        testId: null,
        generation,
      })
      onClose()
    } catch (err) {
      if (isForbiddenError(err)) {
        onClose()
        return
      }
      const mapped = mapServerError(err)
      setError(mapped.formError ?? 'Couldn’t turn off email. Try again.')
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !activeMutation.isPending) onClose() }}>
      <AlertDialogContent initialFocus={keepRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off email?</AlertDialogTitle>
          <AlertDialogDescription>Your saved services stay here.</AlertDialogDescription>
        </AlertDialogHeader>
        <div>
          <p className="em-confirm-subhead">Can’t use without email</p>
          <EmailFeatureRows available={false} reason="confirm_off" audience="owner" tipSide="bottom" />
          <p className="em-confirm-subhead">Still works</p>
          <StillWorksRows />
        </div>
        {error && <p className="adm-field-error" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepRef} disabled={activeMutation.isPending}>Keep it on</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={activeMutation.isPending}
            onClick={() => void handleTurnOff()}
          >
            {activeMutation.isPending ? 'Turning off…' : 'Turn off email'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function DeleteEmailServiceDialog({
  service,
  activeService,
  onClose,
}: {
  service: EmailServiceItem
  activeService: EmailServiceItem | null
  onClose: () => void
}) {
  const deleteMutation = useDeleteEmailService()
  const [error, setError] = useState<string | null>(null)
  const keepRef = useRef<HTMLButtonElement>(null)

  async function handleDelete() {
    if (deleteMutation.isPending) return
    setError(null)
    try {
      await deleteMutation.mutateAsync(service.id)
      onClose()
    } catch (err) {
      if (isForbiddenError(err)) {
        onClose()
        return
      }
      const mapped = mapServerError(err)
      setError(mapped.formError ?? 'Couldn’t delete this service. Try again.')
    }
  }

  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !deleteMutation.isPending) onClose() }}>
      <AlertDialogContent initialFocus={keepRef}>
        <AlertDialogHeader>
          <AlertDialogTitle className="em-dialog-title">
            <EmailProviderLogo provider={service.provider} size={22} />
            <span>Delete {service.label}?</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            Zentra forgets its key.{activeService ? ` ${activeService.label} stays in use.` : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="adm-field-error" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepRef} disabled={deleteMutation.isPending}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleteMutation.isPending}
            onClick={() => void handleDelete()}
          >
            {deleteMutation.isPending ? 'Deleting…' : `Delete ${service.label}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
