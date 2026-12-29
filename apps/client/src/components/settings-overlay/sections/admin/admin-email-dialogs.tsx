import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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

function mapServerError(error: unknown, t: TFunction<'settings'>): {
  passwordError?: string
  formError?: string
  fieldErrors?: EmailFormErrors
} {
  if (!(error instanceof ApiError)) {
    return { formError: t('admin.emailDialogs.reachFailed') }
  }
  if (error.status === HttpStatus.TooManyRequests) {
    return { formError: formatEmailRateLimit(error.retryAfterSeconds) }
  }
  if (error.code === 'current_password_incorrect' || (error.status === HttpStatus.BadRequest && /password/i.test(error.message))) {
    return { passwordError: t('admin.emailDialogs.wrongPassword') }
  }
  if (error.code === 'https_required') {
    return { formError: t('admin.emailDialogs.httpsRequired') }
  }
  if (error.code === 'service_limit_reached') {
    return { formError: t('admin.emailDialogs.serviceLimit') }
  }
  if (error.code === 'revision_conflict' || error.code === 'generation_conflict') {
    return { formError: t('admin.emailDialogs.changedElsewhere') }
  }
  if (error.code === 'service_active') {
    return { formError: t('admin.emailDialogs.serviceActive') }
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
  return { formError: error.message || t('admin.emailDialogs.saveFailed') }
}

function serverSummary(provider: EmailProvider, region: string, t: TFunction<'settings'>): string {
  const spec = getProviderSpec(provider)
  if (!spec.host) return ''
  return t('admin.emailDialogs.serverLine', { host: presetHost(provider, region), port: spec.defaultPort })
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
  const { t } = useTranslation('settings')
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
      setFieldErrors({ currentPassword: t('admin.emailDialogs.passwordRequired') })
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
      const mapped = mapServerError(error, t)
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
      const mapped = mapServerError(error, t)
      setFormError(mapped.formError ?? t('admin.emailDialogs.switchFailed'))
    }
  }

  function clearFieldError(key: keyof EmailFormErrors) {
    if (fieldErrors[key]) setFieldErrors((prev) => ({ ...prev, [key]: undefined }))
    if (formError) setFormError(null)
  }

  const title = phase.kind === 'submitted'
    ? t('admin.emailDialogs.titleArrive')
    : phase.kind === 'pending'
      ? t('admin.emailDialogs.titlePending')
      : phase.kind === 'failed'
        ? (phase.result.delivery.state === 'cancelled'
          ? t('admin.emailDialogs.titleCancelled')
          : t('admin.emailDialogs.titleCantSend', { name: savedService?.label ?? spec.name }))
        : step === 'pick'
          ? t('admin.emailDialogs.titleAddService')
          : t('admin.emailDialogs.titleAddProvider', { name: spec.name })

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
                {t('admin.emailDialogs.lookFor', { email: ownerEmail || t('admin.emailDialogs.yourEmail') })}
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? t('admin.emailDialogs.staysSavedAfterSwitch', { name: activeService.label })
                : t('admin.emailDialogs.emailStaysOffUntilConfirm')}
            </p>
            {formError && <p className="adm-field-error" style={{ marginTop: 10 }} role="alert">{formError}</p>}
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={activeMutation.isPending} onClick={handleClose}>
                {t('admin.emailDialogs.didNotArrive')}
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={activeMutation.isPending}
                onClick={() => void confirmUseSaved(phase.result)}
              >
                {activeMutation.isPending ? t('admin.emailDialogs.switching') : t('admin.emailDialogs.arrivedUse', { label: savedService.label })}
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
                {t('admin.emailDialogs.waitingResult')}
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? t('admin.emailDialogs.staysInUse', { name: activeService.label })
                : t('admin.emailDialogs.emailStaysOffUntilSuccess')}
            </p>
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                {t('admin.emailDialogs.close')}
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
                {activeService ? t('admin.emailDialogs.failedSwitched') : t('admin.emailDialogs.failedNotOn')}
              </DialogDescription>
            </DialogHeader>
            <ul className="em-fail-list">
              <FeatureStatusRow
                icon={<EmailProviderLogo provider={savedService.provider} size={22} />}
                name={savedService.label}
                meta={phase.result.delivery.state === 'cancelled'
                  ? t('admin.emailDialogs.cancelledBefore')
                  : emailFailureReason(phase.result.delivery.failureCode, savedService.label)}
                status="cant-send"
              />
              {activeService && (
                <FeatureStatusRow
                  icon={<EmailProviderLogo provider={activeService.provider} size={22} />}
                  name={activeService.label}
                  meta={t('admin.emailDialogs.inUse')}
                  status="connected"
                />
              )}
            </ul>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>{t('admin.emailDialogs.close')}</Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => {
                  setPhase({ kind: 'idle' })
                  setFormError(null)
                }}
              >
                {t('admin.emailDialogs.tryAgain')}
              </Button>
            </DialogFooter>
          </>
        ) : step === 'pick' ? (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {activeService
                  ? t('admin.emailDialogs.staysInUseUntilSwitch', { name: activeService.label })
                  : t('admin.emailDialogs.chooseService')}
              </DialogDescription>
            </DialogHeader>
            <div className="em-provider-list" role="radiogroup" aria-label={t('admin.emailDialogs.providerGroup')}>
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
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>{t('admin.emailDialogs.cancel')}</Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => setStep('details')}
              >
                {t('admin.emailDialogs.continueWith', { name: spec.name })}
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
                <DialogDescription>{serverSummary(provider, region, t)}</DialogDescription>
              )}
            </DialogHeader>

            <div className="em-form-grid">
              {!savedService && (
                <>
                  {provider === 'other' && (
                    <>
                      <div className="adm-dialog-field">
                        <label htmlFor="em-add-label">{t('admin.emailDialogs.nameLabel')}</label>
                        <Input
                          id="em-add-label"
                          value={label}
                          disabled={isBusy}
                          placeholder={t('admin.emailDialogs.officeServer')}
                          aria-invalid={fieldErrors.label ? true : undefined}
                          aria-describedby={fieldErrors.label ? 'em-add-label-err' : 'em-add-label-help'}
                          onChange={(e) => { setLabel(e.target.value); clearFieldError('label') }}
                        />
                        {fieldErrors.label
                          ? <span id="em-add-label-err" className="adm-field-error" role="alert">{fieldErrors.label}</span>
                          : <small id="em-add-label-help">{t('admin.emailDialogs.onlyYouSee')}</small>}
                      </div>

                      <div className="em-form-two">
                        <div className="adm-dialog-field">
                          <label htmlFor="em-add-host">{t('admin.emailDialogs.serverAddress')}</label>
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
                          <label htmlFor="em-add-port">{t('admin.emailDialogs.port')}</label>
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
                        <label htmlFor="em-add-tls">{t('admin.emailDialogs.encryption')}</label>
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
                            <SelectItem value="starttls">{t('admin.emailDialogs.tlsStarttls')}</SelectItem>
                            <SelectItem value="implicit">{t('admin.emailDialogs.tlsImplicit')}</SelectItem>
                          </SelectContent>
                        </Select>
                        {fieldErrors.tlsMode && <span id="em-add-tls-err" className="adm-field-error" role="alert">{fieldErrors.tlsMode}</span>}
                      </div>
                    </>
                  )}

                  {provider === 'ses' && (
                    <div className="adm-dialog-field">
                      <label htmlFor="em-add-region">{t('admin.emailDialogs.region')}</label>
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
                    <label htmlFor="em-add-from">{t('admin.emailDialogs.sendFrom')}</label>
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
                      <label htmlFor="em-add-label">{t('admin.emailDialogs.label')}</label>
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
                        : <small id="em-add-label-help">{t('admin.emailDialogs.labelHelp', { name: spec.name })}</small>}
                    </div>
                  )}

                  <div className="adm-dialog-field">
                    <label htmlFor="em-add-from-name">{t('admin.emailDialogs.senderName')}</label>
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
                  {t('admin.emailDialogs.savedPasswordPrompt', { label: savedService.label })}
                </p>
              )}

              <div className="adm-dialog-field">
                <label htmlFor="em-add-password">{t('admin.emailDialogs.passwordLabel')}</label>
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
                      {t('admin.emailDialogs.passwordTestHelp', { email: ownerEmail || t('admin.emailDialogs.yourEmail') })}
                    </small>
                  )}
              </div>
            </div>

            {provider === 'ses' && (
              <p className="em-sandbox-note">
                {t('admin.emailDialogs.sesNote')}
              </p>
            )}

            {phase.kind === 'running' && (
              <p className="em-test-progress" role="status">
                <LoaderCircle aria-hidden="true" strokeWidth={1.9} />
                <span>{phase.state === 'queued' ? t('admin.emailDialogs.waitingToSend') : t('admin.emailDialogs.sendingTest')}</span>
              </p>
            )}

            {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

            <DialogFooter className="mt-5">
              {!savedService && !initialProvider ? (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={isBusy} onClick={() => setStep('pick')}>
                  {t('admin.emailDialogs.back')}
                </Button>
              ) : (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={createMutation.isPending} onClick={handleClose}>
                  {t('admin.emailDialogs.cancel')}
                </Button>
              )}
              <Button type="submit" className="settings-button settings-button-primary" disabled={isBusy}>
                {phase.kind === 'running'
                  ? t('admin.emailDialogs.sendingTest')
                  : savedService
                    ? t('admin.emailDialogs.sendTest')
                    : t('admin.emailDialogs.saveAndSend')}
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
  const { t } = useTranslation('settings')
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
      const mapped = mapServerError(error, t)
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
              <span>{t('admin.emailDialogs.editTitle', { label: service.label })}</span>
            </DialogTitle>
            <DialogDescription>
              {activeService ? t('admin.emailDialogs.staysInUse', { name: activeService.label }) : t('admin.emailDialogs.savedKeysNever')}
            </DialogDescription>
          </DialogHeader>

          <div className="em-form-grid">
            {service.provider === 'ses' && (
              <div className="adm-dialog-field">
                <label htmlFor="em-edit-region">{t('admin.emailDialogs.region')}</label>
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
                  <label htmlFor="em-edit-label">{t('admin.emailDialogs.nameLabel')}</label>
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
                    <label htmlFor="em-edit-host">{t('admin.emailDialogs.serverAddress')}</label>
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
                    <label htmlFor="em-edit-port">{t('admin.emailDialogs.port')}</label>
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
                  <label htmlFor="em-edit-tls">{t('admin.emailDialogs.encryption')}</label>
                  <Select
                    value={tlsMode}
                    onValueChange={(value) => { if (value === 'starttls' || value === 'implicit') { setTlsMode(value); clearFieldError('tlsMode') } }}
                    disabled={updateMutation.isPending}
                  >
                    <SelectTrigger id="em-edit-tls" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="starttls">{t('admin.emailDialogs.tlsStarttls')}</SelectItem>
                      <SelectItem value="implicit">{t('admin.emailDialogs.tlsImplicit')}</SelectItem>
                    </SelectContent>
                  </Select>
                  {fieldErrors.tlsMode && <span className="adm-field-error" role="alert">{fieldErrors.tlsMode}</span>}
                </div>
              </>
            )}

            {spec.usernameLabel && (
              <div className="adm-dialog-field">
                <label htmlFor="em-edit-username">{t('admin.emailDialogs.newUsername', { label: spec.usernameLabel.toLowerCase() })}</label>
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
                        ? t('admin.emailDialogs.leaveEmptyLogin')
                        : t('admin.emailDialogs.enterLoginAgain')}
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
                      ? t('admin.emailDialogs.secretCantRead')
                      : hostChanged
                        ? t('admin.emailDialogs.secretAgainNewServer')
                        : t('admin.emailDialogs.secretSavedEmptyKeep')}
                  </small>
                )}
            </div>

            <div className="adm-dialog-field">
              <label htmlFor="em-edit-from">{t('admin.emailDialogs.sendFrom')}</label>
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
              <label htmlFor="em-edit-from-name">{t('admin.emailDialogs.senderName')}</label>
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
              <label htmlFor="em-edit-password">{t('admin.emailDialogs.passwordLabel')}</label>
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
                : <small id="em-edit-password-help">{t('admin.emailDialogs.passwordReask')}</small>}
            </div>
          </div>

          {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

          <DialogFooter className="mt-5">
            <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={updateMutation.isPending} onClick={handleClose}>
              {t('admin.emailDialogs.cancel')}
            </Button>
            <Button type="submit" className="settings-button settings-button-primary" disabled={updateMutation.isPending}>
              {updateMutation.isPending ? t('admin.emailDialogs.saving') : t('admin.emailDialogs.save')}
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
  const { t } = useTranslation('settings')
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
      setPasswordError(t('admin.emailDialogs.passwordRequired'))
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
      const mapped = mapServerError(error, t)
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
      const mapped = mapServerError(error, t)
      setFormError(mapped.formError ?? t('admin.emailDialogs.switchFailed'))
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
                <span>{t('admin.emailDialogs.titleArrive')}</span>
              </DialogTitle>
              <DialogDescription>
                {t('admin.emailDialogs.lookFor', { email: ownerEmail || t('admin.emailDialogs.yourEmail') })}
              </DialogDescription>
            </DialogHeader>
            <p className="adm-muted" style={{ marginTop: 8 }}>
              {activeService
                ? t('admin.emailDialogs.staysSavedAfterSwitch', { name: activeService.label })
                : t('admin.emailDialogs.emailStaysOffUntilConfirm')}
            </p>
            {formError && <p className="adm-field-error" style={{ marginTop: 10 }} role="alert">{formError}</p>}
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" disabled={activeMutation.isPending} onClick={handleClose}>
                {t('admin.emailDialogs.didNotArrive')}
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={activeMutation.isPending}
                onClick={() => void handleConfirmSwitch(phase.result)}
              >
                {activeMutation.isPending ? t('admin.emailDialogs.switching') : t('admin.emailDialogs.arrivedUse', { label: service.label })}
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'submitted' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{t('admin.emailDialogs.testAccepted')}</span>
              </DialogTitle>
              <DialogDescription>
                {t('admin.emailDialogs.acceptedTo', { label: service.label, email: ownerEmail || t('admin.emailDialogs.yourEmail') })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                {t('admin.emailDialogs.done')}
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'pending' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{t('admin.emailDialogs.titlePending')}</span>
              </DialogTitle>
              <DialogDescription>
                {t('admin.emailDialogs.waitingResult')}
              </DialogDescription>
            </DialogHeader>
            {isSwitch && (
              <p className="adm-muted" style={{ marginTop: 8 }}>
                {activeService ? t('admin.emailDialogs.staysInUse', { name: activeService.label }) : t('admin.emailDialogs.emailStaysOffUntilSuccess')}
              </p>
            )}
            <DialogFooter className="mt-5">
              <Button type="button" className="settings-button settings-button-primary" onClick={handleClose}>
                {t('admin.emailDialogs.close')}
              </Button>
            </DialogFooter>
          </>
        ) : phase.kind === 'failed' ? (
          <>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{phase.result.delivery.state === 'cancelled' ? t('admin.emailDialogs.titleCancelled') : t('admin.emailDialogs.titleCantSend', { name: service.label })}</span>
              </DialogTitle>
              <DialogDescription>
                {isSwitch ? t('admin.emailDialogs.failedSwitched') : t('admin.emailDialogs.failedNotAccepted')}
              </DialogDescription>
            </DialogHeader>
            <ul className="em-fail-list">
              <FeatureStatusRow
                icon={<EmailProviderLogo provider={service.provider} size={22} />}
                name={service.label}
                meta={phase.result.delivery.state === 'cancelled'
                  ? t('admin.emailDialogs.cancelledBefore')
                  : emailFailureReason(phase.result.delivery.failureCode, service.label)}
                status="cant-send"
              />
              {isSwitch && activeService && (
                <FeatureStatusRow
                  icon={<EmailProviderLogo provider={activeService.provider} size={22} />}
                  name={activeService.label}
                  meta={t('admin.emailDialogs.inUse')}
                  status="connected"
                />
              )}
            </ul>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>{t('admin.emailDialogs.close')}</Button>
              {isSwitch && onEditInstead && (
                <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={() => onEditInstead(service)}>
                  {t('admin.emailDialogs.editLabel', { label: service.label })}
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
                {t('admin.emailDialogs.tryAgain')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => void handleSendTest(e)} noValidate>
            <DialogHeader>
              <DialogTitle className="em-dialog-title">
                <EmailProviderLogo provider={service.provider} size={24} />
                <span>{isSwitch ? t('admin.emailDialogs.switchTo', { label: service.label }) : t('admin.emailDialogs.sendTestTitle')}</span>
              </DialogTitle>
              <DialogDescription>
                {isSwitch
                  ? (activeService
                    ? t('admin.emailDialogs.switchDescTwo', { name: activeService.label })
                    : t('admin.emailDialogs.switchDescOne'))
                  : t('admin.emailDialogs.testDesc', { label: service.label })}
              </DialogDescription>
            </DialogHeader>
            <div className="adm-dialog-field">
              <label htmlFor="em-test-password">{t('admin.emailDialogs.passwordLabel')}</label>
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
                    {t('admin.emailDialogs.passwordTestHelp', { email: ownerEmail || t('admin.emailDialogs.yourEmail') })}
                  </small>
                )}
            </div>

            {phase.kind === 'running' && (
              <p className="em-test-progress" role="status">
                <LoaderCircle aria-hidden="true" strokeWidth={1.9} />
                <span>{phase.state === 'queued' ? t('admin.emailDialogs.waitingToSend') : t('admin.emailDialogs.sendingTest')}</span>
              </p>
            )}

            {formError && <p className="adm-field-error" style={{ marginTop: 12 }} role="alert">{formError}</p>}

            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" className="settings-button settings-button-secondary" onClick={handleClose}>{t('admin.emailDialogs.cancel')}</Button>
              <Button type="submit" className="settings-button settings-button-primary" disabled={isBusy}>
                {phase.kind === 'running' ? t('admin.emailDialogs.sendingTest') : t('admin.emailDialogs.sendTest')}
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
  const { t } = useTranslation('settings')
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
      const mapped = mapServerError(err, t)
      setError(mapped.formError ?? t('admin.emailDialogs.turnOffFailed'))
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !activeMutation.isPending) onClose() }}>
      <AlertDialogContent initialFocus={keepRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('admin.emailDialogs.turnOffTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('admin.emailDialogs.turnOffDesc')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div>
          <p className="em-confirm-subhead">{t('admin.emailDialogs.cantUseWithoutEmail')}</p>
          <EmailFeatureRows available={false} reason="confirm_off" audience="owner" tipSide="bottom" />
          <p className="em-confirm-subhead">{t('admin.emailDialogs.stillWorks')}</p>
          <StillWorksRows />
        </div>
        {error && <p className="adm-field-error" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepRef} disabled={activeMutation.isPending}>{t('admin.emailDialogs.keepItOn')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={activeMutation.isPending}
            onClick={() => void handleTurnOff()}
          >
            {activeMutation.isPending ? t('admin.emailDialogs.turningOff') : t('admin.emailDialogs.turnOffEmail')}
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
  const { t } = useTranslation('settings')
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
      const mapped = mapServerError(err, t)
      setError(mapped.formError ?? t('admin.emailDialogs.deleteFailed'))
    }
  }

  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !deleteMutation.isPending) onClose() }}>
      <AlertDialogContent initialFocus={keepRef}>
        <AlertDialogHeader>
          <AlertDialogTitle className="em-dialog-title">
            <EmailProviderLogo provider={service.provider} size={22} />
            <span>{t('admin.emailDialogs.deleteTitle', { label: service.label })}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {activeService ? t('admin.emailDialogs.deleteDescStays', { name: activeService.label }) : t('admin.emailDialogs.deleteDesc')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="adm-field-error" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepRef} disabled={deleteMutation.isPending}>{t('admin.emailDialogs.keepIt')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleteMutation.isPending}
            onClick={() => void handleDelete()}
          >
            {deleteMutation.isPending ? t('admin.emailDialogs.deleting') : t('admin.emailDialogs.deleteLabel', { label: service.label })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
