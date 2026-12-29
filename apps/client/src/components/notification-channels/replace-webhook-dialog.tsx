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
  formatChannelHandle,
  validateWebhookUrlInput,
} from '@/libs/notification-channels/events'
import type { NotificationChannel } from '@/libs/notification-channels/types'
import { ChannelSetupInstructions } from './channel-instructions'
import '@/components/settings/settings-button.css'

type Props = {
  workspaceId: string
  channel: NotificationChannel
  onClose: () => void
  onReplaced: (channel: NotificationChannel) => void
}

export function ReplaceWebhookDialog({
  workspaceId,
  channel,
  onClose,
  onReplaced,
}: Props) {
  const { t } = useTranslation('settings')
  const id = useId()
  const [step, setStep] = useState<'url' | 'confirm'>('url')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [testToken, setTestToken] = useState<string | null>(null)
  const [testedAt, setTestedAt] = useState<string | null>(null)
  const [urlError, setUrlError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const urlRef = useRef<HTMLInputElement>(null)
  const testRequestRef = useRef(0)
  const { replaceWebhook } = useNotificationChannelActions(workspaceId)

  const handle = formatChannelHandle(channel.label)
  const providerName = CHANNEL_PROVIDER_LABEL[channel.provider]
  const clock = testedAt
    ? formatHourMinute(testedAt)
    : t('notificationChannels.replace.now')

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const testedUrl = webhookUrl.trim()
    const validation = validateWebhookUrlInput(channel.provider, testedUrl)
    setUrlError(validation)
    setFormError(null)
    if (validation) {
      urlRef.current?.focus()
      return
    }
    const requestId = ++testRequestRef.current
    setBusy(true)
    try {
      // Never leak the workspace name or internal channel label to an unconfirmed webhook destination.
      const result = await notificationChannels.testCandidate(workspaceId, {
        provider: channel.provider,
        webhookUrl: testedUrl,
        hideNames: true,
      })
      if (requestId !== testRequestRef.current) return
      if (!result.ok || !result.testToken) {
        setUrlError(result.errorDetail || t('notificationChannels.replace.rejected', { provider: providerName }))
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
        setFormError(apiErrorMessage(error, { fallback: t('notificationChannels.replace.sendFailed') }))
      }
    } finally {
      if (requestId === testRequestRef.current) setBusy(false)
    }
  }

  async function confirmReplace() {
    if (busy || !testToken) return
    setBusy(true)
    setFormError(null)
    try {
      const updated = await replaceWebhook.mutateAsync({
        channelId: channel.id,
        input: {
          webhookUrl: webhookUrl.trim(),
          testToken,
          expectedRevision: channel.revision,
        },
      })
      onReplaced(updated)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'successful_test_required') {
        setTestToken(null)
        setStep('url')
        setFormError(t('notificationChannels.replace.testExpired'))
      } else {
        setFormError(apiErrorMessage(error, { fallback: t('notificationChannels.replace.replaceFailed') }))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        className={`nc-dialog${step === 'confirm' ? ' nc-dialog-narrow' : ''}`}
        showCloseButton={false}
      >
        <div className="nc-dialog-head">
          <div>
            <DialogTitle className="nc-dialog-title">
              {step === 'url'
                ? t('notificationChannels.replace.titleUrl', { handle })
                : t('notificationChannels.replace.titleConfirm', { handle })}
            </DialogTitle>
            <DialogDescription className="nc-dialog-desc">
              {step === 'url'
                ? t('notificationChannels.replace.descUrl')
                : t('notificationChannels.replace.descConfirm', { provider: providerName })}
            </DialogDescription>
          </div>
          <DialogClose
            render={<Button type="button" variant="ghost" size="icon-sm" className="nc-close" />}
            aria-label={t('notificationChannels.replace.close')}
            disabled={busy}
          >
            <X aria-hidden="true" />
          </DialogClose>
        </div>

        {step === 'url' ? (
          <form onSubmit={(event) => void sendTest(event)} noValidate style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
            <div className="nc-dialog-body">
              <div className="nc-two">
                <div>
                  <div className="nc-field">
                    <label htmlFor={`${id}-new-url`}>{t('notificationChannels.replace.newAddress')}</label>
                    <input
                      ref={urlRef}
                      id={`${id}-new-url`}
                      className="nc-input"
                      type="url"
                      value={webhookUrl}
                      maxLength={512}
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        channel.provider === 'slack'
                          ? 'https://hooks.slack.com/services/...'
                          : 'https://discord.com/api/webhooks/...'
                      }
                      aria-invalid={Boolean(urlError) || undefined}
                      aria-describedby={urlError ? `${id}-new-url-error` : `${id}-new-url-help`}
                      onChange={(event) => {
                        testRequestRef.current += 1
                        setWebhookUrl(event.target.value)
                        setTestToken(null)
                        if (urlError) setUrlError(null)
                      }}
                    />
                    {urlError && (
                      <p id={`${id}-new-url-error`} className="nc-field-error" role="alert">
                        <CircleAlert aria-hidden="true" />
                        <span>{urlError}</span>
                      </p>
                    )}
                    <p id={`${id}-new-url-help`} className="nc-help">
                      {t('notificationChannels.replace.secretHelp')}
                    </p>
                  </div>
                  {formError && (
                    <p className="nc-field-error" role="alert">
                      <CircleAlert aria-hidden="true" />
                      <span>{formError}</span>
                    </p>
                  )}
                </div>

                <ChannelSetupInstructions provider={channel.provider} mode="replace" />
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
                {t('notificationChannels.replace.cancel')}
              </Button>
              <Button
                type="submit"
                className="settings-button settings-button-primary"
                disabled={busy}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? t('notificationChannels.replace.sending') : t('notificationChannels.replace.sendTest')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="nc-dialog-body">
              <div className={`nc-chat is-${channel.provider}`}>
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
                      {t('notificationChannels.replace.testMessage')}
                    </p>
                  </div>
                </div>
              </div>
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
                onClick={() => {
                  setTestToken(null)
                  setStep('url')
                  setFormError(t('notificationChannels.replace.stillSaved'))
                }}
              >
                {t('notificationChannels.replace.didNotArrive')}
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={busy}
                onClick={() => void confirmReplace()}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? t('notificationChannels.replace.saving') : t('notificationChannels.replace.arrived')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
