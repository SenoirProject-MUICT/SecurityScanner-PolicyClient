import { useRef, useState } from 'react'
import { Info, Mail, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  EmailFeatureRows,
  FeatureStatusRow,
  StatusBadgeWithTip,
  StillWorksRows,
} from '@/components/settings/feature-status-row'
import {
  EMAIL_SERVICE_LIMIT,
  emailFailureReason,
  emailStatusTips,
  getProviderSpec,
  isLocalEmailHostname,
} from '@/libs/platform/email'
import { formatDateTime, formatShortDate } from '@/libs/platform/format'
import { isForbiddenError, usePlatformEmail } from '@/libs/platform/hooks'
import type { EmailProvider, EmailServiceItem, EmailSettings } from '@/libs/platform/types'
import { useAuth } from '@/stores/auth-store'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import {
  AddEmailServiceDialog,
  DeleteEmailServiceDialog,
  EditEmailServiceDialog,
  TestEmailDialog,
  TurnOffEmailDialog,
} from './admin-email-dialogs'
import { EmailProviderLogo } from './email-logos'
import { RecentChanges } from './recent-changes'
import './admin.css'
import './admin-email.css'
import '@/components/settings/settings-button.css'

type ActiveDialog =
  | { kind: 'none' }
  | { kind: 'add'; initialProvider?: EmailProvider }
  | { kind: 'edit'; service: EmailServiceItem }
  | { kind: 'test'; service: EmailServiceItem; mode: 'switch' | 'test' }
  | { kind: 'turn-off' }
  | { kind: 'delete'; service: EmailServiceItem }

export default function AdminEmailSection() {
  const section = sectionById('admin-email')
  const query = usePlatformEmail()
  const { user } = useAuth()
  const ownerEmail = user?.email ?? ''

  const [dialog, setDialog] = useState<ActiveDialog>({ kind: 'none' })
  const [liveNotice, setLiveNotice] = useState<string | null>(null)
  const inUseHeadingRef = useRef<HTMLHeadingElement>(null)

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  function handleActivated(label: string) {
    setDialog({ kind: 'none' })
    setLiveNotice(`Emails now go through ${label}.`)
    window.requestAnimationFrame(() => {
      inUseHeadingRef.current?.focus()
    })
  }

  const data = query.data
  const atLimit = Boolean(data && data.services.length >= EMAIL_SERVICE_LIMIT)

  return (
    <>
      <SectionHeader section={section} />

      {liveNotice && (
        <p className="em-live-notice" role="status">{liveNotice}</p>
      )}

      {query.isPending ? (
        <div className="adm-skeleton" aria-busy="true">
          <span className="sr-only">Loading email settings</span>
          <Skeleton className="adm-skeleton-bar" style={{ width: '36%' }} />
          <Skeleton className="adm-skeleton-bar" style={{ width: '62%' }} />
          <Skeleton className="adm-skeleton-bar" style={{ width: '54%' }} />
          <Skeleton className="adm-skeleton-bar" style={{ width: '48%' }} />
        </div>
      ) : query.isError || !data ? (
        <PlainState
          role="alert"
          title="Couldn’t load email settings"
          body="Check your connection and try again."
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <EmailBody
          data={data}
          atLimit={atLimit}
          inUseHeadingRef={inUseHeadingRef}
          onOpenAdd={(initialProvider) => setDialog({ kind: 'add', initialProvider })}
          onOpenEdit={(service) => setDialog({ kind: 'edit', service })}
          onOpenTest={(service, mode) => setDialog({ kind: 'test', service, mode })}
          onOpenTurnOff={() => setDialog({ kind: 'turn-off' })}
          onOpenDelete={(service) => setDialog({ kind: 'delete', service })}
        />
      )}

      <RecentChanges area="email" />

      {data && dialog.kind === 'add' && (
        <AddEmailServiceDialog
          open
          initialProvider={dialog.initialProvider}
          settings={data}
          ownerEmail={ownerEmail}
          onClose={() => setDialog({ kind: 'none' })}
          onActivated={handleActivated}
        />
      )}

      {data && dialog.kind === 'edit' && (
        <EditEmailServiceDialog
          service={dialog.service}
          activeService={data.services.find((s) => s.id === data.activeServiceId) ?? null}
          onClose={() => setDialog({ kind: 'none' })}
        />
      )}

      {data && dialog.kind === 'test' && (
        <TestEmailDialog
          service={dialog.service}
          mode={dialog.mode}
          settings={data}
          ownerEmail={ownerEmail}
          onClose={() => setDialog({ kind: 'none' })}
          onActivated={handleActivated}
          onEditInstead={(service) => setDialog({ kind: 'edit', service })}
        />
      )}

      {data && dialog.kind === 'turn-off' && (
        <TurnOffEmailDialog
          open
          generation={data.generation}
          onClose={() => setDialog({ kind: 'none' })}
        />
      )}

      {data && dialog.kind === 'delete' && (
        <DeleteEmailServiceDialog
          service={dialog.service}
          activeService={data.services.find((s) => s.id === data.activeServiceId) ?? null}
          onClose={() => setDialog({ kind: 'none' })}
        />
      )}
    </>
  )
}

function EmailBody({
  data,
  atLimit,
  inUseHeadingRef,
  onOpenAdd,
  onOpenEdit,
  onOpenTest,
  onOpenTurnOff,
  onOpenDelete,
}: {
  data: EmailSettings
  atLimit: boolean
  inUseHeadingRef: React.RefObject<HTMLHeadingElement | null>
  onOpenAdd: (initialProvider?: EmailProvider) => void
  onOpenEdit: (service: EmailServiceItem) => void
  onOpenTest: (service: EmailServiceItem, mode: 'switch' | 'test') => void
  onOpenTurnOff: () => void
  onOpenDelete: (service: EmailServiceItem) => void
}) {
  const activeService = data.services.find((s) => s.id === data.activeServiceId) ?? null
  const otherServices = data.services.filter((s) => s.id !== data.activeServiceId)
  const isHttp = data.emailLinkState === 'https_required' && !isLocalEmailHostname(window.location.hostname)
  const isFailing = Boolean(activeService && data.failing && data.failing.serviceId === activeService.id)
  const isConnected = Boolean(activeService && !isHttp && !isFailing)

  if (isHttp) {
    const tips = emailStatusTips('https_required', 'owner')
    return (
      <>
        <div className="em-group is-first">
          <ul className="fsr-list">
            <FeatureStatusRow
              icon={<Mail strokeWidth={1.75} />}
              name="Email"
              status="cant-use"
              tip={tips.email}
            />
          </ul>
          <EmailFeatureRows available={false} reason="https_required" audience="owner" indented />
          <p className="em-http-note">
            To turn on encryption, run <code className="adm-code">sudo zentra address</code> on the server.
          </p>
          {activeService && (
            <div className="em-actions">
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-danger"
                onClick={onOpenTurnOff}
              >
                Turn off email
              </Button>
            </div>
          )}
        </div>

        <div className="em-group is-plain">
          <div className="em-group-head">
            <h3>Still works</h3>
          </div>
          <StillWorksRows />
        </div>

        {otherServices.length > 0 && (
          <div className="em-group">
            <div className="em-group-head">
              <h3>Saved services</h3>
              <p>Saved services can be deleted over http, but changing or testing them needs encryption.</p>
            </div>
            <ul className="em-saved-list">
              {otherServices.map((service) => (
                <li key={service.id} className="em-saved-item">
                  <EmailProviderLogo provider={service.provider} size={26} />
                  <div className="em-service-head-main">
                    <span className="em-service-name">{service.label}</span>
                    <span className="em-service-meta">
                      From {service.fromEmail}
                      {service.createdAt ? ` · Added ${formatShortDate(service.createdAt)}` : ''}
                    </span>
                  </div>
                  <div className="em-saved-actions">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="settings-button settings-button-danger"
                      aria-label={`Delete ${service.label}…`}
                      onClick={() => onOpenDelete(service)}
                    >
                      <Trash2 aria-hidden="true" strokeWidth={1.75} />
                      Delete…
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </>
    )
  }

  if (!activeService) {
    const hasSaved = data.services.length > 0
    const reason = hasSaved ? 'turned_off' : 'off'
    return (
      <>
        <div className="em-group is-first">
          <ul className="fsr-list">
            <FeatureStatusRow
              icon={<Mail strokeWidth={1.75} />}
              name="Email"
              status={hasSaved ? 'off' : 'not-connected'}
            />
          </ul>
          <EmailFeatureRows available={false} reason={reason} audience="owner" indented />
          {!hasSaved && (
            <div className="em-actions">
              <Button
                type="button"
                className="settings-button settings-button-primary"
                onClick={() => onOpenAdd()}
              >
                Connect email
              </Button>
            </div>
          )}
        </div>

        <div className="em-group is-plain">
          <div className="em-group-head">
            <h3>Still works</h3>
          </div>
          <StillWorksRows />
        </div>

        {hasSaved && (
          <div className="em-group">
            <div className="em-group-head">
              <h3>Saved services</h3>
              <p>Choose one to turn email on again.</p>
            </div>
            <SavedServicesList
              services={otherServices}
              onUse={(service) => onOpenTest(service, 'switch')}
              onTest={(service) => onOpenTest(service, 'test')}
              onEdit={onOpenEdit}
              onDelete={onOpenDelete}
            />
            <AddServiceAction atLimit={atLimit} onAdd={() => onOpenAdd()} />
          </div>
        )}
      </>
    )
  }

  const lastSent = data.lastSentAt ? `Last sent ${formatDateTime(data.lastSentAt)}.` : null
  const failingTip = isFailing && data.failing
    ? emailFailureReason(data.failing.reason, activeService.label)
    : undefined
  const firstOther = otherServices[0] ?? null
  const providerName = getProviderSpec(activeService.provider).name

  return (
    <>
      <div className="em-group is-first">
        <div className="em-group-head">
          <h3 ref={inUseHeadingRef} tabIndex={-1}>In use</h3>
          <p>Sends every email from this Zentra.</p>
        </div>

        <div className="em-service-head">
          <EmailProviderLogo provider={activeService.provider} size={28} />
          <div className="em-service-head-main">
            <span className="em-service-name">{activeService.label}</span>
            <span className="em-service-meta">
              From {activeService.fromEmail}
              {!isFailing && lastSent ? `. ${lastSent}` : ''}
            </span>
          </div>
          <div className="em-service-status">
            <StatusBadgeWithTip
              featureName={activeService.label}
              status={isFailing ? 'cant-send' : 'connected'}
              tip={failingTip}
            />
          </div>
        </div>

        <EmailFeatureRows
          available={isConnected}
          reason={isFailing ? 'failing' : undefined}
          serviceName={activeService.label}
          audience="owner"
          indented
        />

        <div className="em-actions">
          {isFailing && firstOther && (
            <Button
              type="button"
              className="settings-button settings-button-primary"
              onClick={() => onOpenTest(firstOther, 'switch')}
            >
              Switch to {firstOther.label}
            </Button>
          )}
          {isFailing && (
            <Button
              type="button"
              variant="outline"
              className="settings-button settings-button-secondary"
              onClick={() => onOpenAdd(activeService.provider)}
            >
              Add {providerName} again
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            className="settings-button settings-button-secondary"
            onClick={() => onOpenTest(activeService, 'test')}
          >
            Send a test email
          </Button>
          <Button
            type="button"
            variant="outline"
            className="settings-button settings-button-danger"
            onClick={onOpenTurnOff}
          >
            Turn off email
          </Button>
        </div>

        {!isFailing && (
          <p className="em-hint">
            New key or address? Add {providerName} again, then switch.
          </p>
        )}
      </div>

      {isFailing && (
        <div className="em-group is-plain">
          <div className="em-group-head">
            <h3>Still works</h3>
            <p>These don’t need email.</p>
          </div>
          <StillWorksRows />
        </div>
      )}

      <div className="em-group">
        <div className="em-group-head">
          <h3>Other saved services</h3>
          <p>
            {otherServices.length > 0
              ? 'Zentra sends a test email before it switches.'
              : 'A second service helps when the first one can’t send.'}
          </p>
        </div>
        {otherServices.length > 0 && (
          <SavedServicesList
            services={otherServices}
            onUse={(service) => onOpenTest(service, 'switch')}
            onTest={(service) => onOpenTest(service, 'test')}
            onEdit={onOpenEdit}
            onDelete={onOpenDelete}
          />
        )}
        <AddServiceAction atLimit={atLimit} onAdd={() => onOpenAdd()} />
      </div>
    </>
  )
}

function SavedServicesList({
  services,
  onUse,
  onTest,
  onEdit,
  onDelete,
}: {
  services: EmailServiceItem[]
  onUse: (service: EmailServiceItem) => void
  onTest: (service: EmailServiceItem) => void
  onEdit: (service: EmailServiceItem) => void
  onDelete: (service: EmailServiceItem) => void
}) {
  return (
    <ul className="em-saved-list">
      {services.map((service) => (
        <li key={service.id} className="em-saved-item">
          <EmailProviderLogo provider={service.provider} size={26} />
          <div className="em-service-head-main">
            <span className="em-service-name">{service.label}</span>
            <span className="em-service-meta">
              From {service.fromEmail}
              {service.createdAt ? ` · Added ${formatShortDate(service.createdAt)}` : ''}
            </span>
          </div>
          <div className="em-saved-actions">
            <Button type="button" variant="outline" size="sm" onClick={() => onUse(service)}>
              Use this one
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Actions for ${service.label}`}
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" strokeWidth={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onTest(service)}>
                  <Mail aria-hidden="true" strokeWidth={1.75} />
                  Send a test email
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onEdit(service)}>
                  <Pencil aria-hidden="true" strokeWidth={1.75} />
                  Edit details
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="em-menu-danger" onClick={() => onDelete(service)}>
                  <Trash2 aria-hidden="true" strokeWidth={1.75} />
                  Delete…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>
      ))}
    </ul>
  )
}

function AddServiceAction({
  atLimit,
  onAdd,
}: {
  atLimit: boolean
  onAdd: () => void
}) {
  return (
    <div className="em-add-wrap">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={atLimit}
        aria-describedby={atLimit ? 'em-limit-reason' : undefined}
        onClick={onAdd}
      >
        <Plus aria-hidden="true" strokeWidth={2} />
        Add a service
      </Button>
      {atLimit && (
        <span className="em-limit-wrap">
          <span id="em-limit-reason" className="adm-muted">
            You reached the limit of 20 saved services.
          </span>
          <TooltipProvider delay={200}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button type="button" className="fsr-status-btn" aria-label="Why Add a service is disabled">
                    <Info className="fsr-info-icon" aria-hidden="true" strokeWidth={1.8} />
                  </button>
                }
              />
              <TooltipContent role="tooltip" side="top" className="fsr-tip-content">
                Delete a saved service before adding another.
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </span>
      )}
    </div>
  )
}
