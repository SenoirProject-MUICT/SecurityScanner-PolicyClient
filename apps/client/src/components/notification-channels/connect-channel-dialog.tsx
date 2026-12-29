import { useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert, LoaderCircle, X } from 'lucide-react'
import { BrandMark } from '@/components/brand-logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ApiError } from '@/libs/api/client'
import { formatHourMinute } from '@/libs/format'
import { apiErrorMessage } from '@/libs/i18n/api-errors'
import { notificationChannels } from '@/libs/notification-channels/api'
import { useNotificationChannelActions } from '@/libs/notification-channels/hooks'
import {
  CHANNEL_PROVIDER_LABEL,
  cleanChannelLabel,
  formatChannelHandle,
  validateChannelLabel,
  validateWebhookUrlInput,
} from '@/libs/notification-channels/events'
import {
  DEFAULT_ENABLED_EVENTS,
  type ChannelProvider,
  type NotificationChannel,
} from '@/libs/notification-channels/types'
import { ChannelEventToggles } from './channel-event-toggles'
import { ChannelSetupInstructions } from './channel-instructions'
import { ChannelLogo } from './channel-logos'
import { ChannelPrivacySummary } from './channel-privacy'
import '@/components/settings/settings-button.css'

type Step = 'details' | 'confirm' | 'pick'

type Props = {
  workspaceId: string
  initialProvider: ChannelProvider
  onClose: () => void
  onConnected: (channel: NotificationChannel) => void
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error || (typeof error === 'object' && error !== null)) return apiErrorMessage(error, { fallback })
  return fallback
}

export function ConnectChannelDialog({
  workspaceId,
  initialProvider,
  onClose,
  onConnected,
}: Props) {
  const { t } = useTranslation('settings')
  const id = useId()
  const [step, setStep] = useState<Step>('details')
  const [provider, setProvider] = useState<ChannelProvider>(initialProvider)
  const [label, setLabel] = useState('')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [testToken, setTestToken] = useState<string | null>(null)
  const [testedAt, setTestedAt] = useState<string | null>(null)
  const [enabledEvents, setEnabledEvents] = useState<string[]>([...DEFAULT_ENABLED_EVENTS])
  const [hideNames, setHideNames] = useState(false)
  const [labelError, setLabelError] = useState<string | null>(null)
  const [urlError, setUrlError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const labelRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const testRequestRef = useRef(0)
  const { create } = useNotificationChannelActions(workspaceId)

  const handle = formatChannelHandle(label) || t('notificationChannels.connect.defaultHandle')
  const providerName = CHANNEL_PROVIDER_LABEL[provider]
  const clock = testedAt
    ? formatHourMinute(testedAt)
    : t('notificationChannels.connect.now')

  function switchProvider(next: ChannelProvider) {
    if (busy || next === provider) return
    testRequestRef.current += 1
    setProvider(next)
    setTestToken(null)
    setUrlError(null)
    setFormError(null)
  }

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const nextLabelError = validateChannelLabel(label)
    const testedUrl = webhookUrl.trim()
    const testedProvider = provider
    const nextUrlError = validateWebhookUrlInput(testedProvider, testedUrl)
    setLabelError(nextLabelError)
    setUrlError(nextUrlError)
    setFormError(null)
    if (nextLabelError) {
      labelRef.current?.focus()
      return
    }
    if (nextUrlError) {
      urlRef.current?.focus()
      return
    }
    const requestId = ++testRequestRef.current
    setBusy(true)
    try {
      // Never leak the workspace name or internal channel label to an unconfirmed webhook destination.
      const result = await notificationChannels.testCandidate(workspaceId, {
        provider: testedProvider,
        webhookUrl: testedUrl,
        hideNames: true,
      })
      if (requestId !== testRequestRef.current) return
      if (!result.ok || !result.testToken) {
        setUrlError(result.errorDetail || t('notificationChannels.connect.rejected', { provider: providerName }))
        urlRef.current?.focus()
        return
      }
      setTestToken(result.testToken)
      setTestedAt(result.testedAt)
      setStep('confirm')
    } catch (error) {
      if (requestId !== testRequestRef.current) return
      if (error instanceof ApiError && error.code === 'webhook_url_invalid') {
        setUrlError(error.message)
        urlRef.current?.focus()
      } else {
        setFormError(errorMessage(error, t('notificationChannels.connect.sendTestFailed')))
      }
    } finally {
      if (requestId === testRequestRef.current) setBusy(false)
    }
  }

  async function saveChannel() {
    if (busy || !testToken) return
    setBusy(true)
    setFormError(null)
    try {
      const created = await create.mutateAsync({
        provider,
        label: cleanChannelLabel(label),
        webhookUrl: webhookUrl.trim(),
        testToken,
        hideNames,
        enabledEvents,
      })
      onConnected(created)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'successful_test_required') {
        setTestToken(null)
        setStep('details')
        setFormError(t('notificationChannels.connect.testExpired'))
      } else {
        setFormError(errorMessage(error, t('notificationChannels.connect.connectFailed')))
      }
    } finally {
      setBusy(false)
    }
  }

  const title = step === 'details'
    ? t('notificationChannels.connect.titleDetails')
    : step === 'confirm'
      ? t('notificationChannels.connect.titleConfirm', { handle })
      : t('notificationChannels.connect.titlePick', { handle })

  const description = step === 'details'
    ? t('notificationChannels.connect.descDetails')
    : step === 'confirm'
      ? t('notificationChannels.connect.descConfirm', { provider: providerName })
      : t('notificationChannels.connect.descPick')

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        className={`nc-dialog${step === 'confirm' ? ' nc-dialog-narrow' : ''}`}
        showCloseButton={false}
      >
        <div className="nc-dialog-head">
          <div>
            <DialogTitle className="nc-dialog-title">{title}</DialogTitle>
            <DialogDescription className="nc-dialog-desc">{description}</DialogDescription>
          </div>
          <DialogClose
            render={<Button type="button" variant="ghost" size="icon-sm" className="nc-close" />}
            aria-label={t('notificationChannels.connect.close')}
            disabled={busy}
          >
            <X aria-hidden="true" />
          </DialogClose>
        </div>

        {step === 'details' && (
          <form onSubmit={(event) => void sendTest(event)} noValidate style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
            <div className="nc-dialog-body">
              <div className="nc-two">
                <div>
                  <fieldset className="nc-field nc-provider-pick">
                    <legend className="nc-field-legend">{t('notificationChannels.connect.service')}</legend>
                    {(['slack', 'discord'] as const).map((option) => (
                      <label
                        key={option}
                        className={`nc-provider-option${provider === option ? ' is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`${id}-provider`}
                          checked={provider === option}
                          disabled={busy}
                          onChange={() => switchProvider(option)}
                        />
                        <ChannelLogo provider={option} size={18} />
                        <span>{CHANNEL_PROVIDER_LABEL[option]}</span>
                      </label>
                    ))}
                  </fieldset>

                  <div className="nc-field">
                    <label htmlFor={`${id}-label`}>{t('notificationChannels.connect.channelName')}</label>
                    <input
                      ref={labelRef}
                      id={`${id}-label`}
                      className="nc-input"
                      type="text"
                      value={label}
                      maxLength={80}
                      disabled={busy}
                      autoComplete="off"
                      placeholder={provider === 'slack' ? '#security' : '#policy-news'}
                      aria-invalid={Boolean(labelError) || undefined}
                      aria-describedby={labelError ? `${id}-label-error` : `${id}-label-help`}
                      onChange={(event) => {
                        setLabel(event.target.value)
                        if (labelError) setLabelError(null)
                      }}
                    />
                    {labelError ? (
                      <p id={`${id}-label-error`} className="nc-field-error" role="alert">
                        <CircleAlert aria-hidden="true" />
                        <span>{labelError}</span>
                      </p>
                    ) : (
                      <p id={`${id}-label-help`} className="nc-help">{t('notificationChannels.connect.labelHelp')}</p>
                    )}
                  </div>

                  <div className="nc-field">
                    <label htmlFor={`${id}-url`}>{t('notificationChannels.connect.webhookAddress')}</label>
                    <input
                      ref={urlRef}
                      id={`${id}-url`}
                      className="nc-input"
                      type="url"
                      value={webhookUrl}
                      maxLength={512}
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        provider === 'slack'
                          ? 'https://hooks.slack.com/services/...'
                          : 'https://discord.com/api/webhooks/...'
                      }
                      aria-invalid={Boolean(urlError) || undefined}
                      aria-describedby={urlError ? `${id}-url-error` : `${id}-url-help`}
                      onChange={(event) => {
                        testRequestRef.current += 1
                        setWebhookUrl(event.target.value)
                        setTestToken(null)
                        if (urlError) setUrlError(null)
                      }}
                    />
                    {urlError && (
                      <p id={`${id}-url-error`} className="nc-field-error" role="alert">
                        <CircleAlert aria-hidden="true" />
                        <span>{urlError}</span>
                      </p>
                    )}
                    <p id={`${id}-url-help`} className="nc-help">
                      {t('notificationChannels.connect.secretHelp')}
                    </p>
                  </div>

                  {formError && (
                    <p className="nc-field-error" role="alert">
                      <CircleAlert aria-hidden="true" />
                      <span>{formError}</span>
                    </p>
                  )}
                </div>

                <ChannelSetupInstructions provider={provider} mode="connect" />
              </div>
            </div>

            <div className="nc-dialog-foot">
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-secondary"
                disabled={busy}
                onClick={onClose}
              >
                {t('notificationChannels.connect.cancel')}
              </Button>
              <Button
                type="submit"
                className="settings-button settings-button-primary"
                disabled={busy}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? t('notificationChannels.connect.sending') : t('notificationChannels.connect.sendTest')}
              </Button>
            </div>
          </form>
        )}

        {step === 'confirm' && (
          <>
            <div className="nc-dialog-body">
              <div className={`nc-chat is-${provider}`}>
                <div className="nc-chat-msg">
                  <span className="nc-chat-av" aria-hidden="true">
                    <BrandMark />
                  </span>
                  <div className="nc-chat-body">
                    <div className="nc-chat-name">
                      <b>Zentra</b>
                      <i>APP</i>
                      <time>{clock}</time>
                    </div>
                    <p>
                      {t('notificationChannels.connect.testMessage')}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="nc-dialog-foot">
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-secondary"
                onClick={() => {
                  setTestToken(null)
                  setStep('details')
                  setFormError(t('notificationChannels.connect.notSaved'))
                }}
              >
                {t('notificationChannels.connect.didNotArrive')}
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => {
                  setFormError(null)
                  setStep('pick')
                }}
              >
                {t('notificationChannels.connect.arrived')}
              </Button>
            </div>
          </>
        )}

        {step === 'pick' && (
          <>
            <div className="nc-dialog-body">
              <ChannelEventToggles
                enabledEvents={enabledEvents}
                hideNames={hideNames}
                disabled={busy}
                onToggleEvent={(eventKey, enabled) => {
                  setEnabledEvents((current) =>
                    enabled
                      ? (current.includes(eventKey) ? current : [...current, eventKey])
                      : current.filter((key) => key !== eventKey),
                  )
                }}
                onToggleHideNames={setHideNames}
              />
              <section className="nc-privacy" aria-labelledby={`${id}-leaves`}>
                <h3 id={`${id}-leaves`}>{t('notificationChannels.connect.whatLeaves')}</h3>
                <ChannelPrivacySummary />
              </section>
              {formError && (
                <p className="nc-field-error" style={{ marginTop: 14 }} role="alert">
                  <CircleAlert aria-hidden="true" />
                  <span>{formError}</span>
                </p>
              )}
            </div>

            <div className="nc-dialog-foot">
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-secondary"
                disabled={busy}
                onClick={onClose}
              >
                {t('notificationChannels.connect.cancel')}
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={busy}
                onClick={() => void saveChannel()}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? t('notificationChannels.connect.turningOn') : t('notificationChannels.connect.turnOn')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
