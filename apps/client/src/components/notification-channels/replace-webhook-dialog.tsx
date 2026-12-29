import { useId, useRef, useState, type FormEvent } from 'react'
import { CircleAlert, LoaderCircle, X } from 'lucide-react'
import { BrandMark } from '@/components/brand-logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ApiError } from '@/libs/api/client'
import { formatHourMinute } from '@/libs/format'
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
  workspaceName: string
  channel: NotificationChannel
  onClose: () => void
  onReplaced: (channel: NotificationChannel) => void
}

export function ReplaceWebhookDialog({
  workspaceId,
  workspaceName,
  channel,
  onClose,
  onReplaced,
}: Props) {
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
    : 'now'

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
      const result = await notificationChannels.testCandidate(workspaceId, {
        provider: channel.provider,
        webhookUrl: testedUrl,
        label: channel.label,
        hideNames: channel.hideNames,
      })
      if (requestId !== testRequestRef.current) return
      if (!result.ok || !result.testToken) {
        setUrlError(result.errorDetail || `${providerName} rejected the test message. Check the new address and try again.`)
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
        setFormError(error instanceof Error && error.message ? error.message : 'Couldn’t send the test message. Try again.')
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
        setFormError('Your test expired. Send a new test message before replacing the address.')
      } else {
        setFormError(error instanceof Error && error.message ? error.message : 'Couldn’t replace the address. Try again.')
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
                ? `Replace the address of ${handle}`
                : `Did the test message arrive in ${handle}?`}
            </DialogTitle>
            <DialogDescription className="nc-dialog-desc">
              {step === 'url'
                ? 'Your message choices stay. The old address works until the new one is tested.'
                : `Look in ${providerName}. It says:`}
            </DialogDescription>
          </div>
          <DialogClose
            render={<Button type="button" variant="ghost" size="icon-sm" className="nc-close" />}
            aria-label="Close"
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
                    <label htmlFor={`${id}-new-url`}>New webhook address</label>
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
                      Keep it secret like a password. Zentra encrypts it and never shows it again.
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
                Cancel
              </Button>
              <Button
                type="submit"
                className="settings-button settings-button-primary"
                disabled={busy}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? 'Sending…' : 'Send test message'}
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
                      {channel.hideNames
                        ? 'Test message from Zentra. Messages sent to this channel will appear here.'
                        : `Test message from Zentra. This channel can now receive messages from the workspace ${workspaceName}.`}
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
                  setFormError('The old address is still saved. Check the new address and try again.')
                }}
              >
                It didn’t arrive
              </Button>
              <Button
                type="button"
                className="settings-button settings-button-primary"
                disabled={busy}
                onClick={() => void confirmReplace()}
              >
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? 'Saving…' : 'Yes, it arrived'}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
