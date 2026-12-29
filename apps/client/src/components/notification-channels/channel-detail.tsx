import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, CircleAlert, LoaderCircle, Lock, Pause, Play } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatShortDateTime } from '@/libs/format'
import { apiErrorMessage } from '@/libs/i18n/api-errors'
import { useNotificationChannelActions } from '@/libs/notification-channels/hooks'
import { CHANNEL_PROVIDER_LABEL, formatChannelHandle } from '@/libs/notification-channels/events'
import type { NotificationChannel } from '@/libs/notification-channels/types'
import { ChannelEventToggles } from './channel-event-toggles'
import { ChannelLogo } from './channel-logos'
import { ChannelPrivacySummary } from './channel-privacy'
import { ChannelStatusLabel } from './channel-status'
import { DisconnectChannelDialog } from './disconnect-channel-dialog'
import { ReplaceWebhookDialog } from './replace-webhook-dialog'
import '@/components/settings/settings-button.css'

type Props = {
  workspaceId: string
  channel: NotificationChannel
  canManage: boolean
  backHref: string
  onDeleted: () => void
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  return a.every((item) => setB.has(item))
}

type DraftState = {
  events: string[]
  hideNames: boolean
  baseRevision: number
}

export function ChannelDetail({
  workspaceId,
  channel,
  canManage,
  backHref,
  onDeleted,
}: Props) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)

  const { update, pause, resume, testSaved, remove } = useNotificationChannelActions(workspaceId)
  const currentEvents = draft ? draft.events : channel.enabledEvents
  const currentHideNames = draft ? draft.hideNames : channel.hideNames
  const dirty = draft !== null && (
    draft.baseRevision !== channel.revision
    || draft.hideNames !== channel.hideNames
    || !sameStringSet(draft.events, channel.enabledEvents)
  )
  const handle = formatChannelHandle(channel.label)
  const providerName = CHANNEL_PROVIDER_LABEL[channel.provider]
  const broken = channel.status === 'broken'

  const metaParts: string[] = [providerName]
  if (channel.lastDeliveryAt) {
    metaParts.push(t('notificationChannels.detail.lastSent', { date: formatShortDateTime(channel.lastDeliveryAt) }))
  } else if (channel.lastTestAt) {
    metaParts.push(t('notificationChannels.detail.lastTested', { date: formatShortDateTime(channel.lastTestAt) }))
  }

  async function handleSave() {
    if (!canManage || !draft || update.isPending) return
    setSaveError(null)
    setActionNotice(null)
    try {
      await update.mutateAsync({
        channelId: channel.id,
        input: {
          enabledEvents: draft.events,
          hideNames: draft.hideNames,
          expectedRevision: draft.baseRevision,
        },
      })
      setDraft(null)
      setActionNotice(t('notificationChannels.detail.saved'))
    } catch (error) {
      setSaveError(apiErrorMessage(error, { fallback: t('notificationChannels.detail.saveFailed') }))
    }
  }

  async function handleTest() {
    if (!canManage || testSaved.isPending) return
    setSaveError(null)
    setActionNotice(null)
    try {
      const result = await testSaved.mutateAsync(channel.id)
      if (result.ok) {
        toast.success(t('notificationChannels.detail.testSentToast', { handle }))
        setActionNotice(t('notificationChannels.detail.testSent', { handle }))
      } else {
        setSaveError(result.errorDetail || t('notificationChannels.detail.testFailed', { provider: providerName }))
      }
    } catch (error) {
      setSaveError(apiErrorMessage(error, { fallback: t('notificationChannels.detail.testSendFailed') }))
    }
  }

  async function handleTogglePause() {
    if (!canManage || pause.isPending || resume.isPending) return
    setSaveError(null)
    setActionNotice(null)
    try {
      if (channel.paused) {
        await resume.mutateAsync(channel.id)
        toast.success(t('notificationChannels.detail.resumedToast', { handle }))
        setActionNotice(t('notificationChannels.detail.resumed', { handle }))
      } else {
        await pause.mutateAsync(channel.id)
        toast.success(t('notificationChannels.detail.pausedToast', { handle }))
        setActionNotice(t('notificationChannels.detail.paused', { handle }))
      }
    } catch (error) {
      setSaveError(apiErrorMessage(error, { fallback: t('notificationChannels.detail.updateFailed') }))
    }
  }

  async function handleDisconnect() {
    setDisconnectError(null)
    try {
      await remove.mutateAsync(channel.id)
      setDisconnectOpen(false)
      toast.success(t('notificationChannels.detail.disconnectedToast', { handle }))
      onDeleted()
    } catch (error) {
      setDisconnectError(apiErrorMessage(error, { fallback: t('notificationChannels.detail.disconnectFailed') }))
    }
  }

  return (
    <div className="nc-detail">
      <Link to={backHref} className="nc-back">
        <ChevronLeft aria-hidden="true" />
        <span>{t('notificationChannels.detail.back')}</span>
      </Link>

      <div className="nc-detail-head">
        <div>
          <div className="nc-detail-title">
            <ChannelLogo provider={channel.provider} size={24} />
            <h2>{handle}</h2>
          </div>
          <p className="nc-detail-meta">
            <ChannelStatusLabel channel={channel} />
            <span>{metaParts.join(' · ')}</span>
          </p>
        </div>

        {canManage && (
          <div className="nc-detail-acts">
            {broken ? (
              <Button
                type="button"
                className="settings-button settings-button-primary settings-button-sm"
                onClick={() => setReplaceOpen(true)}
              >
                {t('notificationChannels.detail.replaceAddress')}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="settings-button settings-button-secondary settings-button-sm"
                  disabled={testSaved.isPending}
                  onClick={() => void handleTest()}
                >
                  {testSaved.isPending && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                  {t('notificationChannels.detail.sendTest')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="settings-button settings-button-secondary settings-button-sm"
                  disabled={pause.isPending || resume.isPending}
                  onClick={() => void handleTogglePause()}
                >
                  {channel.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                  {channel.paused ? t('notificationChannels.detail.resume') : t('notificationChannels.detail.pause')}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {!canManage && (
        <p className="nc-readonly" style={{ marginBottom: 20 }}>
          <Lock aria-hidden="true" />
          <span>{t('notificationChannels.detail.ownerOnly')}</span>
        </p>
      )}

      {broken && (
        <p className="nc-broken-note" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{channel.brokenReason || t('notificationChannels.detail.brokenWebhook', { provider: providerName })}</span>
        </p>
      )}

      {actionNotice && (
        <p className="nc-help" role="status" style={{ marginBottom: 14, color: 'var(--success-text, var(--brand))' }}>
          {actionNotice}
        </p>
      )}

      <ChannelEventToggles
        enabledEvents={currentEvents}
        hideNames={currentHideNames}
        disabled={!canManage || update.isPending}
        broken={broken}
        onToggleEvent={(eventKey, enabled) => {
          setActionNotice(null)
          setSaveError(null)
          setDraft((current) => {
            const baseEvents = current ? current.events : channel.enabledEvents
            const baseHideNames = current ? current.hideNames : channel.hideNames
            const baseRevision = current ? current.baseRevision : channel.revision
            const nextEvents = enabled
              ? (baseEvents.includes(eventKey) ? baseEvents : [...baseEvents, eventKey])
              : baseEvents.filter((key) => key !== eventKey)
            return { events: nextEvents, hideNames: baseHideNames, baseRevision }
          })
        }}
        onToggleHideNames={(next) => {
          setActionNotice(null)
          setSaveError(null)
          setDraft((current) => ({
            events: current ? current.events : channel.enabledEvents,
            hideNames: next,
            baseRevision: current ? current.baseRevision : channel.revision,
          }))
        }}
      />

      {saveError && (
        <p className="nc-field-error nc-save-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{saveError}</span>
        </p>
      )}

      {canManage && (
        <div className="nc-save-bar">
          <Button
            type="button"
            className="settings-button settings-button-primary"
            disabled={!dirty || update.isPending}
            onClick={() => void handleSave()}
          >
            {update.isPending && <LoaderCircle className="animate-spin" aria-hidden="true" />}
            {update.isPending ? t('notificationChannels.detail.saving') : t('notificationChannels.detail.saveChanges')}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="settings-button settings-button-secondary"
            disabled={!dirty || update.isPending}
            onClick={() => {
              setDraft(null)
              setSaveError(null)
            }}
          >
            {t('notificationChannels.detail.cancel')}
          </Button>
          {channel.paused && <p>{t('notificationChannels.detail.pausedNote')}</p>}
        </div>
      )}

      <section className="nc-connection" aria-labelledby="nc-connection-heading">
        <h3 id="nc-connection-heading">{t('notificationChannels.detail.connection')}</h3>
        <div className="nc-conn-row">
          <div className="nc-conn-copy">
            <b>{t('notificationChannels.detail.webhookAddress')}</b>
            <span>
              <Lock aria-hidden="true" />
              {t('notificationChannels.detail.savedHidden')}{channel.webhookHint ? t('notificationChannels.detail.endsIn', { hint: channel.webhookHint }) : ''}
            </span>
          </div>
          {canManage && (
            <Button
              type="button"
              variant="outline"
              className="settings-button settings-button-secondary settings-button-sm"
              onClick={() => setReplaceOpen(true)}
            >
              {t('notificationChannels.detail.replace')}
            </Button>
          )}
        </div>
        {canManage && (
          <div className="nc-conn-row">
            <div className="nc-conn-copy">
              <b>{t('notificationChannels.detail.disconnectTitle')}</b>
              <span>{t('notificationChannels.detail.disconnectDesc')}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              className="settings-button settings-button-danger settings-button-sm"
              onClick={() => {
                setDisconnectError(null)
                setDisconnectOpen(true)
              }}
            >
              {t('notificationChannels.detail.disconnectButton')}
            </Button>
          </div>
        )}
      </section>

      <section className="nc-privacy" aria-labelledby="nc-leaves-heading">
        <h3 id="nc-leaves-heading">{t('notificationChannels.detail.whatLeaves')}</h3>
        <ChannelPrivacySummary />
      </section>

      {replaceOpen && (
        <ReplaceWebhookDialog
          workspaceId={workspaceId}
          channel={channel}
          onClose={() => setReplaceOpen(false)}
          onReplaced={() => {
            setReplaceOpen(false)
            toast.success(t('notificationChannels.detail.addressUpdatedToast', { handle }))
            setActionNotice(t('notificationChannels.detail.addressUpdated', { handle }))
          }}
        />
      )}

      <DisconnectChannelDialog
        channel={channel}
        open={disconnectOpen}
        busy={remove.isPending}
        error={disconnectError}
        onClose={() => setDisconnectOpen(false)}
        onConfirm={() => void handleDisconnect()}
      />
    </div>
  )
}
