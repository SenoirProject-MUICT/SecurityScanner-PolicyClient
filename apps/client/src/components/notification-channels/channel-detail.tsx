import { useState } from 'react'
import { ChevronLeft, CircleAlert, LoaderCircle, Lock, Pause, Play } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatShortDateTime } from '@/libs/format'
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
  workspaceName: string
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
  workspaceName,
  channel,
  canManage,
  backHref,
  onDeleted,
}: Props) {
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
    metaParts.push(`Last sent ${formatShortDateTime(channel.lastDeliveryAt)}`)
  } else if (channel.lastTestAt) {
    metaParts.push(`Last tested ${formatShortDateTime(channel.lastTestAt)}`)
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
      setActionNotice('Channel saved.')
    } catch (error) {
      setSaveError(
        error instanceof Error && error.message
          ? error.message
          : 'Couldn’t save your changes. They are still here. Check your connection and try again.',
      )
    }
  }

  async function handleTest() {
    if (!canManage || testSaved.isPending) return
    setSaveError(null)
    setActionNotice(null)
    try {
      const result = await testSaved.mutateAsync(channel.id)
      if (result.ok) {
        toast.success(`Test message sent to ${handle}`)
        setActionNotice(`Test message sent to ${handle}.`)
      } else {
        setSaveError(result.errorDetail || `Test message failed in ${providerName}.`)
      }
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : 'Couldn’t send a test message.')
    }
  }

  async function handleTogglePause() {
    if (!canManage || pause.isPending || resume.isPending) return
    setSaveError(null)
    setActionNotice(null)
    try {
      if (channel.paused) {
        await resume.mutateAsync(channel.id)
        toast.success(`${handle} resumed`)
        setActionNotice(`${handle} is on again.`)
      } else {
        await pause.mutateAsync(channel.id)
        toast.success(`${handle} is paused`)
        setActionNotice(`${handle} is paused.`)
      }
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : 'Couldn’t update the channel.')
    }
  }

  async function handleDisconnect() {
    setDisconnectError(null)
    try {
      await remove.mutateAsync(channel.id)
      setDisconnectOpen(false)
      toast.success(`${handle} disconnected`)
      onDeleted()
    } catch (error) {
      setDisconnectError(error instanceof Error && error.message ? error.message : 'Couldn’t disconnect this channel. Try again.')
    }
  }

  return (
    <div className="nc-detail">
      <Link to={backHref} className="nc-back">
        <ChevronLeft aria-hidden="true" />
        <span>Integrations</span>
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
                Replace address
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
                  Send test message
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="settings-button settings-button-secondary settings-button-sm"
                  disabled={pause.isPending || resume.isPending}
                  onClick={() => void handleTogglePause()}
                >
                  {channel.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                  {channel.paused ? 'Resume' : 'Pause'}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {!canManage && (
        <p className="nc-readonly" style={{ marginBottom: 20 }}>
          <Lock aria-hidden="true" />
          <span>Only the workspace owner can change this</span>
        </p>
      )}

      {broken && (
        <p className="nc-broken-note" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{channel.brokenReason || `This ${providerName} webhook stopped working. Replace the address to resume sending.`}</span>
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
            {update.isPending ? 'Saving…' : 'Save changes'}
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
            Cancel
          </Button>
          {channel.paused && <p>Messages that happen while paused are not sent later.</p>}
        </div>
      )}

      <section className="nc-connection" aria-labelledby="nc-connection-heading">
        <h3 id="nc-connection-heading">Connection</h3>
        <div className="nc-conn-row">
          <div className="nc-conn-copy">
            <b>Webhook address</b>
            <span>
              <Lock aria-hidden="true" />
              Saved and hidden{channel.webhookHint ? ` (ends in ${channel.webhookHint})` : ''}
            </span>
          </div>
          {canManage && (
            <Button
              type="button"
              variant="outline"
              className="settings-button settings-button-secondary settings-button-sm"
              onClick={() => setReplaceOpen(true)}
            >
              Replace…
            </Button>
          )}
        </div>
        {canManage && (
          <div className="nc-conn-row">
            <div className="nc-conn-copy">
              <b>Disconnect this channel</b>
              <span>Zentra forgets the address and stops sending.</span>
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
              Disconnect…
            </Button>
          </div>
        )}
      </section>

      <section className="nc-privacy" aria-labelledby="nc-leaves-heading">
        <h3 id="nc-leaves-heading">What leaves Zentra</h3>
        <ChannelPrivacySummary />
      </section>

      {replaceOpen && (
        <ReplaceWebhookDialog
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          channel={channel}
          onClose={() => setReplaceOpen(false)}
          onReplaced={() => {
            setReplaceOpen(false)
            toast.success(`Address updated for ${handle}`)
            setActionNotice(`Address updated for ${handle}.`)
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
