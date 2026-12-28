import { CopySelectionHint } from '@/components/ui/copy-selection'
import { useState } from 'react'
import { Check, ChevronDown, ChevronUp, CircleHelp, Copy, TextSelect, Pencil, Send, Upload } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { policySeverity } from '@/libs/policies'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { getPolicyLifecycle, type Policy, type PolicyApprovalAction, type PolicyApprovalEvent, type PolicyReadConfirmationsReport } from '@/libs/policies'
import { READ_CONFIRMATION_COPY, readConfirmationVersion } from '@/libs/policies/read-confirmation'
import { formatAppliesWhen, formatDateTime, formatDay, formatRelative, type PolicyStatusView } from '@/libs/policies/status-view'

const NOTE_FOLD_CHARS = 220
const VISIBLE_PAST_EVENTS = 3

type SpineTone = 'done' | 'ok' | 'warn' | 'bad' | 'today' | 'future' | 'fold'

type SpineNode = {
  id: string
  tone: SpineTone
  actor?: string
  verb?: string
  title?: string
  detail?: string
  dateTime?: string
  dateTitle?: string
  note?: string
  selfApproved?: boolean
  actions?: 'decide' | 'resubmit' | 'submit' | 'publish' | 'edit-dates'
}

export type PolicySpineProps = {
  policy: Policy
  view: PolicyStatusView
  events: PolicyApprovalEvent[]
  historyLoading: boolean
  historyError: string
  currentUserId: string
  canEdit: boolean
  canManageReadConfirmation?: boolean
  readReport?: PolicyReadConfirmationsReport
  readReportLoading?: boolean
  readReportError?: boolean
  isReadSettingUpdating?: boolean
  onSetReadConfirmation?: (required: boolean) => void
  onOpenReaders?: () => void
  offline: boolean
  isStatusUpdating: boolean
  isBusy: boolean
  announcement: string
  onEdit: () => void
  onToggle: (checked: boolean) => void
  onPublish: () => void
  onSubmit: () => void
  onApprove: () => void
  onReject: () => void
  onRetrySettings: () => void
  onRetryHistory: () => void
  onCopyId: () => void
  policyIdTarget: React.RefObject<HTMLElement | null>
  selectPolicyId: boolean
  policyIdSelected: boolean
  /** Show workflow action buttons inside the spine nodes (desktop). Phone uses the bottom dock. */
  showNodeActions?: boolean
  /** Include the "now" block at the top (desktop). Phone renders a compact summary under the byline. */
  showNow?: boolean
  /** Include labels and policy ID facts below the spine. */
  showFacts?: boolean
  id?: string
}

const actionVerbs: Record<PolicyApprovalAction, (version: number) => string> = {
  submitted: (v) => `submitted v${v}`,
  approved: (v) => `approved v${v}`,
  rejected: (v) => `rejected v${v}`,
  reopened: () => 'edited the approved policy',
  deactivated: () => 'turned it off',
  reactivated: () => 'turned it on',
  published: (v) => `published v${v}`,
  returned_to_draft: () => 'moved it back to draft',
  labels_changed: () => 'changed the labels',
}

function actionTone(action: PolicyApprovalAction): SpineTone {
  switch (action) {
    case 'approved':
    case 'reactivated':
      return 'ok'
    case 'submitted':
      return 'warn'
    case 'rejected':
    case 'reopened':
      return 'bad'
    default:
      return 'done'
  }
}

function parseLocalDay(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value)
}

function daysFromToday(value: string, now = new Date()): number {
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const target = parseLocalDay(value)
  const startTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
  return Math.round((startTarget - startToday) / 86_400_000)
}

function formatDayDistance(days: number): string {
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  if (days > 1) return `in ${days} days`
  return `${Math.abs(days)} days ago`
}

export function PolicySpine({
  policy,
  view,
  events,
  historyLoading,
  historyError,
  currentUserId,
  canEdit,
  canManageReadConfirmation = false,
  readReport,
  readReportLoading = false,
  readReportError = false,
  isReadSettingUpdating = false,
  onSetReadConfirmation,
  onOpenReaders,
  offline,
  isStatusUpdating,
  isBusy,
  announcement,
  onEdit,
  onToggle,
  onPublish,
  onSubmit,
  onApprove,
  onReject,
  onRetrySettings,
  onRetryHistory,
  onCopyId,
  policyIdTarget,
  selectPolicyId,
  policyIdSelected,
  showNodeActions = true,
  showNow = true,
  showFacts = true,
  id,
}: PolicySpineProps) {
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [labelsExpanded, setLabelsExpanded] = useState(false)
  const [readDialog, setReadDialog] = useState<'on' | 'off' | null>(null)
  const lifecycle = getPolicyLifecycle(policy)
  const readRequired = Boolean(policy.readConfirmationRequired)
  const isActivePolicy = policy.status === 'active'
  const currentReadVersion = readConfirmationVersion(policy)
  const matchingReadReport = readReport && readReport.readConfirmationVersion === currentReadVersion ? readReport : undefined
  const readPendingCount = matchingReadReport ? matchingReadReport.pending.length : null
  const formatPeople = (count: number) => (count === 1 ? '1 person' : `${count} people`)
  const disabled = offline || isBusy
  const saving = isStatusUpdating
  const nowTitle = saving ? (policy.status === 'active' ? 'Turning off…' : 'Turning on…') : view.title

  // Build chronological past events (oldest first for the top-down timeline).
  const chronological = [...events].sort(
    (a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime(),
  )

  const pastNodes: SpineNode[] = chronological.map((event) => ({
    id: event.id,
    tone: actionTone(event.action),
    actor: event.actorId && event.actorId === currentUserId ? 'You' : event.actorName || 'A workspace member',
    verb: actionVerbs[event.action](event.policyVersion),
    detail: formatRelative(event.occurredAt),
    dateTime: event.occurredAt,
    dateTitle: formatDateTime(event.occurredAt),
    note: event.note || undefined,
    selfApproved: event.selfApproved,
  }))

  // Attach the primary decision/resubmit action to the node it belongs to, or create a clear next-step node.
  if (view.control.kind === 'decide') {
    const idx = findLastIndex(pastNodes, (_, i) => chronological[i]?.action === 'submitted')
    if (idx !== -1) {
      pastNodes[idx].actions = 'decide'
    } else {
      pastNodes.push({
        id: 'pending-decision',
        tone: 'warn',
        actor: policy.submittedBy === currentUserId ? 'You' : 'Someone',
        verb: `submitted v${policy.version}`,
        detail: policy.submittedAt ? formatRelative(policy.submittedAt) : 'awaiting review',
        dateTime: policy.submittedAt ?? undefined,
        dateTitle: policy.submittedAt ? formatDateTime(policy.submittedAt) : undefined,
        note: view.note?.text,
        actions: 'decide',
      })
    }
  } else if (view.control.kind === 'submit' && view.state === 'rejected') {
    const idx = findLastIndex(pastNodes, (_, i) => chronological[i]?.action === 'rejected')
    if (idx !== -1) {
      pastNodes[idx].actions = 'resubmit'
    } else {
      pastNodes.push({
        id: 'rejected-step',
        tone: 'bad',
        title: 'Changes requested',
        note: view.note?.text,
        actions: 'resubmit',
      })
    }
  } else if (view.control.kind === 'submit' && view.state === 'draft-submit') {
    pastNodes.push({
      id: 'next-submit',
      tone: 'warn',
      actor: 'Next:',
      verb: 'submit for approval',
      detail: 'A security admin or the owner approves it.',
      actions: 'submit',
    })
  } else if (view.control.kind === 'publish') {
    pastNodes.push({
      id: 'next-publish',
      tone: 'warn',
      actor: 'Next:',
      verb: 'publish',
      detail: 'It applies to AI checks as soon as it’s published.',
      actions: 'publish',
    })
  }

  // If the policy has an end date in the past while active, add an Ended node before Today.
  if (lifecycle === 'inactive' && policy.status === 'active' && policy.effectiveUntil) {
    const distance = daysFromToday(policy.effectiveUntil)
    pastNodes.push({
      id: 'ended-date',
      tone: 'done',
      title: `Ended ${formatDay(policy.effectiveUntil)}`,
      detail: formatDayDistance(distance),
      dateTime: policy.effectiveUntil,
      dateTitle: formatDay(policy.effectiveUntil),
      actions: view.control.kind === 'edit-dates' ? 'edit-dates' : undefined,
    })
  }

  // Build future nodes (after Today).
  const futureNodes: SpineNode[] = []
  if (lifecycle === 'scheduled' && policy.effectiveFrom) {
    const distance = daysFromToday(policy.effectiveFrom)
    futureNodes.push({
      id: 'starts-date',
      tone: 'future',
      title: `Starts ${formatDay(policy.effectiveFrom)}`,
      detail: formatDayDistance(distance),
      dateTime: policy.effectiveFrom,
      dateTitle: formatDay(policy.effectiveFrom),
    })
  }
  if (policy.effectiveUntil && (lifecycle === 'active' || lifecycle === 'scheduled')) {
    const distance = daysFromToday(policy.effectiveUntil)
    futureNodes.push({
      id: 'ends-date',
      tone: 'future',
      title: `Ends ${formatDay(policy.effectiveUntil)}`,
      detail: formatDayDistance(distance),
      dateTime: policy.effectiveUntil,
      dateTitle: formatDay(policy.effectiveUntil),
    })
  }
  if (lifecycle === 'draft') {
    futureNodes.push({
      id: 'future-draft',
      tone: 'future',
      title: view.state === 'draft-publish' ? 'Applies after publishing' : 'Applies after approval',
    })
  } else if (lifecycle === 'pending') {
    futureNodes.push({
      id: 'future-pending',
      tone: 'future',
      title: 'Applies once approved',
    })
  }

  // Keep the most recent events visible; fold older ones when there are more than VISIBLE_PAST_EVENTS.
  const canFold = pastNodes.length > VISIBLE_PAST_EVENTS
  const hiddenCount = canFold && !historyExpanded ? pastNodes.length - VISIBLE_PAST_EVENTS : 0
  const visiblePastNodes = hiddenCount > 0 ? pastNodes.slice(hiddenCount) : pastNodes

  const MAX_SHOWN_LABELS = 12
  const shownLabels = labelsExpanded ? policy.labels : policy.labels.slice(0, MAX_SHOWN_LABELS)

  function renderNodeActions(action: SpineNode['actions']) {
    if (!showNodeActions || !action) return null
    if (action === 'decide' && view.control.kind === 'decide') {
      return (
        <div className="policy-spine-actions">
          <Button variant="outline" size="sm" className="approval-reject" disabled={disabled} onClick={onReject}>
            Reject…
          </Button>
          <Button
            size="sm"
            className="primary-action"
            disabled={disabled}
            aria-disabled={!view.control.canApprove || undefined}
            aria-describedby={view.control.canApprove ? undefined : 'policy-status-description'}
            onClick={view.control.canApprove ? onApprove : undefined}
          >
            <Check data-icon="inline-start" aria-hidden="true" />
            Approve v{policy.version}
          </Button>
        </div>
      )
    }
    if (action === 'resubmit' && view.control.kind === 'submit') {
      return (
        <div className="policy-spine-actions">
          <Button variant="outline" size="sm" disabled={disabled} onClick={onSubmit}>
            <Pencil data-icon="inline-start" aria-hidden="true" />
            {view.control.label}
          </Button>
        </div>
      )
    }
    if (action === 'submit' && view.control.kind === 'submit') {
      return (
        <div className="policy-spine-actions">
          <Button size="sm" className="primary-action" disabled={disabled} onClick={onSubmit}>
            <Send data-icon="inline-start" aria-hidden="true" />
            {view.control.label}
          </Button>
        </div>
      )
    }
    if (action === 'publish' && view.control.kind === 'publish') {
      return (
        <div className="policy-spine-actions">
          <Button size="sm" className="primary-action" disabled={disabled} onClick={onPublish}>
            <Upload data-icon="inline-start" aria-hidden="true" />
            Publish
          </Button>
        </div>
      )
    }
    if (action === 'edit-dates') {
      return (
        <div className="policy-spine-actions">
          <Button variant="outline" size="sm" disabled={disabled} onClick={onEdit}>
            Edit dates
          </Button>
        </div>
      )
    }
    return null
  }

  return (
    <div id={id} className="policy-spine-inner">
      {showNow && (
        view.control.kind === 'loading' ? (
          <section className="policy-now" id="policy-status" tabIndex={-1} aria-label="Approval status">
            <LoadingStatus className="policy-status-skeleton" label="Loading policy review setting">
              <Skeleton className="h-5 w-44" />
              <Skeleton className="h-4 w-full max-w-[260px]" />
            </LoadingStatus>
          </section>
        ) : (
          <section
            className="policy-now"
            id="policy-status"
            tabIndex={-1}
            aria-labelledby="policy-status-title"
            data-state={view.state}
          >
            <span className="sr-only" aria-live="polite" role="status">{announcement}</span>
            <div className="policy-now-copy" role={view.control.kind === 'retry' ? 'alert' : undefined}>
              <h2 id="policy-status-title" key={nowTitle}>
                <PolicyStatusMark status={lifecycle} />
                <span>{nowTitle}</span>
              </h2>
              <p id="policy-status-description" key={view.description}>{view.description}</p>
              {offline && <p className="policy-status-offline">You’re offline. Changes are paused until you reconnect.</p>}
            </div>
            {view.control.kind === 'switch' && (
              <div className="policy-now-ctrl">
                <Switch
                  checked={saving ? policy.status !== 'active' : view.control.checked}
                  disabled={disabled}
                  aria-label="Applies to AI checks"
                  aria-describedby="policy-status-description"
                  onCheckedChange={onToggle}
                />
                <span>{saving ? 'Saving…' : view.control.checked ? 'On' : 'Off'}</span>
                {!saving && (
                  <span className="policy-now-hint">
                    · {view.control.checked ? 'turn off to stop it' : 'turn on to apply'}
                  </span>
                )}
              </div>
            )}
            {view.control.kind === 'retry' && (
              <div className="policy-now-acts">
                <Button variant="outline" size="sm" onClick={onRetrySettings}>Try again</Button>
              </div>
            )}
          </section>
        )
      )}

      <section className="policy-spine-section" aria-label="Timeline">
        {!showNow && <h2 className="policy-spine-heading">Timeline</h2>}
        {historyLoading ? (
          <LoadingStatus className="policy-spine-skeleton" label="Loading timeline">
            {[0, 1, 2].map((item) => (
              <div key={item} className="policy-spine-skeleton-row">
                <Skeleton className="size-2.5 rounded-full" />
                <div className="grid gap-1.5">
                  <Skeleton className="h-3.5 w-4/5" />
                  <Skeleton className="h-3 w-2/5" />
                </div>
              </div>
            ))}
          </LoadingStatus>
        ) : historyError ? (
          <p className="policy-history-empty" role="alert">
            Couldn’t load the history. {historyError}{' '}
            <Button type="button" variant="ghost" size="sm" onClick={onRetryHistory}>Try again</Button>
          </p>
        ) : (
          <>
            <ol className="policy-spine" aria-label="Policy lifecycle">
              {canFold && !historyExpanded && (
                <li className="fold">
                  <button
                    type="button"
                    className="policy-spine-fold"
                    onClick={() => setHistoryExpanded(true)}
                  >
                    {hiddenCount} earlier {hiddenCount === 1 ? 'event' : 'events'}
                  </button>
                </li>
              )}
              {canFold && historyExpanded && (
                <li className="fold">
                  <button
                    type="button"
                    className="policy-spine-fold"
                    onClick={() => setHistoryExpanded(false)}
                  >
                    Show fewer events
                  </button>
                </li>
              )}
              {visiblePastNodes.length === 0 && (
                <li className="done">
                  <b>Created</b>
                  <small>
                    <time dateTime={policy.createdAt} title={formatDateTime(policy.createdAt)}>
                      {formatDay(policy.createdAt)}
                    </time>
                  </small>
                </li>
              )}
              {visiblePastNodes.map((node) => (
                <li key={node.id} className={node.tone}>
                  {node.title ? (
                    <b>{node.title}</b>
                  ) : (
                    <>
                      <b>{node.actor}</b> {node.verb}
                      {node.selfApproved && <span className="policy-self-tag">Self-approved</span>}
                    </>
                  )}
                  {(node.detail || node.dateTime) && (
                    <small>
                      {node.dateTime ? (
                        <time dateTime={node.dateTime} title={node.dateTitle}>
                          {node.detail || formatDay(node.dateTime)}
                        </time>
                      ) : (
                        node.detail
                      )}
                    </small>
                  )}
                  {node.note && <SpineNote text={node.note} />}
                  {renderNodeActions(node.actions)}
                </li>
              ))}
              <li className="today">
                <b>Today</b>
              </li>
              {futureNodes.map((node) => (
                <li key={node.id} className={node.tone}>
                  <span>{node.title}</span>
                  {(node.detail || node.dateTime) && (
                    <small>
                      {node.dateTime ? (
                        <time dateTime={node.dateTime} title={node.dateTitle}>
                          {node.detail || formatDay(node.dateTime)}
                        </time>
                      ) : (
                        node.detail
                      )}
                    </small>
                  )}
                </li>
              ))}
            </ol>
            {events.length === 0 && (
              <p className="policy-history-empty policy-spine-empty-hint">
                No history yet. Changes from now on appear here.
              </p>
            )}
          </>
        )}
      </section>

      {showFacts && (
        <div className="policy-facts">
          {canManageReadConfirmation && onSetReadConfirmation && (
            <>
              <div>
                <div className="policy-facts-k">Ask everyone to read this</div>
                <div className="rd-fact">
                  <Switch
                    checked={readRequired}
                    disabled={offline || isReadSettingUpdating}
                    aria-label="Ask everyone to read this"
                    onCheckedChange={(nextChecked) => {
                      if (nextChecked) {
                        if (isActivePolicy) setReadDialog('on')
                        else onSetReadConfirmation(true)
                      } else {
                        setReadDialog('off')
                      }
                    }}
                  />
                  <span>{isReadSettingUpdating ? 'Saving…' : readRequired ? 'On' : 'Off'}</span>
                </div>
              </div>
              {readRequired && (
                <div>
                  <div className="policy-facts-k">Read by</div>
                  {!isActivePolicy ? (
                    <p className="rd-fact-note">{READ_CONFIRMATION_COPY.notApproved}</p>
                  ) : matchingReadReport ? (
                    <div className="rd-fact">
                      <span>{matchingReadReport.confirmedCount} of {formatPeople(matchingReadReport.totalCount)}</span>
                      {onOpenReaders && (
                        <button type="button" className="rd-link rd-fact-link" onClick={onOpenReaders}>
                          See who has not
                        </button>
                      )}
                    </div>
                  ) : readReportLoading || (readReport && !readReportError) ? (
                    <Skeleton className="h-4 w-28" />
                  ) : readReportError && onOpenReaders ? (
                    <div className="rd-fact">
                      <button type="button" className="rd-link rd-fact-link" onClick={onOpenReaders}>
                        See who has not
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
              <AlertDialog open={readDialog === 'on'} onOpenChange={(open) => { if (!open) setReadDialog(null) }}>
                <AlertDialogContent className="delete-dialog">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Ask everyone to read this policy?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {readPendingCount === null
                        ? `People who have not read version ${currentReadVersion} yet are asked in Zentra. New members are asked when they join.`
                        : readPendingCount === 0
                          ? `Everyone has read version ${currentReadVersion}. New members are asked when they join.`
                          : `${formatPeople(readPendingCount)} ${readPendingCount === 1 ? 'has' : 'have'} not read version ${currentReadVersion} yet. They are asked in Zentra. New members are asked when they join.`}
                    </AlertDialogDescription>
                    <AlertDialogDescription>
                      If the text changes, everyone is asked again.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="primary-action"
                      onClick={() => {
                        setReadDialog(null)
                        onSetReadConfirmation(true)
                      }}
                    >
                      {readPendingCount === null
                        ? 'Ask people'
                        : readPendingCount === 0
                          ? 'Turn on'
                          : `Ask ${formatPeople(readPendingCount)}`}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <AlertDialog open={readDialog === 'off'} onOpenChange={(open) => { if (!open) setReadDialog(null) }}>
                <AlertDialogContent className="delete-dialog">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Stop asking people to read this?</AlertDialogTitle>
                    <AlertDialogDescription>Their answers are kept.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="primary-action"
                      onClick={() => {
                        setReadDialog(null)
                        onSetReadConfirmation(false)
                      }}
                    >
                      Stop asking
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
          <div role="group" aria-label="Severity">
            <div className="policy-facts-k">Severity</div>
            <div className="policy-facts-v"><SeverityWord severity={policySeverity(policy)} /></div>
          </div>
          <div>
            <div className="policy-facts-k">
              When it applies <AppliesHelp />
            </div>
            <div className="policy-facts-v">{formatAppliesWhen(policy)}</div>
          </div>
          <div>
            <div className="policy-facts-k">Labels</div>
            {policy.labels.length === 0 ? (
              <p className="muted-copy">
                No labels
                {canEdit && !offline && (
                  <>
                    {' '}
                    <Button type="button" variant="ghost" size="sm" onClick={onEdit}>Add labels</Button>
                  </>
                )}
              </p>
            ) : (
              <div className="policy-facts-lbls">
                {shownLabels.map((label) => (
                  <PolicyLabelBadge label={label} key={label} />
                ))}
                {policy.labels.length > MAX_SHOWN_LABELS && !labelsExpanded && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setLabelsExpanded(true)}>
                    Show {policy.labels.length - MAX_SHOWN_LABELS} more
                  </Button>
                )}
              </div>
            )}
          </div>
          <div>
            <div className="policy-facts-k">Policy ID</div>
            <div className="policy-facts-id">
              <code ref={policyIdTarget} title={policy.id} className="select-text [overflow-wrap:anywhere]">{policy.id}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={selectPolicyId ? 'Select text' : 'Copy policy ID'}
                title={selectPolicyId ? 'Select text' : undefined}
                onClick={onCopyId}
              >
                {selectPolicyId ? <TextSelect aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </Button>
            </div>
            <CopySelectionHint label="policy ID" selected={policyIdSelected} />
          </div>
        </div>
      )}
    </div>
  )
}

function SpineNote({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const isLong = text.length > NOTE_FOLD_CHARS
  const shown = isLong && !expanded ? `${text.slice(0, NOTE_FOLD_CHARS).trimEnd()}…` : text
  return (
    <div className="policy-spine-note">
      <q>{shown}</q>
      {isLong && (
        <button
          type="button"
          className="policy-spine-note-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? (
            <>Show less <ChevronUp aria-hidden="true" /></>
          ) : (
            <>Read note <ChevronDown aria-hidden="true" /></>
          )}
        </button>
      )}
    </div>
  )
}

function AppliesHelp() {
  return (
    <Popover>
      <PopoverTrigger openOnHover delay={150} className="policy-help" aria-label="What does When it applies mean?">
        <CircleHelp aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent className="policy-help-content" side="top" align="start">
        Choose whether this policy applies from the moment it’s published, or only between two dates. Before its start date it shows as Scheduled; after its end date it shows as Inactive.
      </PopoverContent>
    </Popover>
  )
}

function findLastIndex<T>(items: T[], predicate: (item: T, index: number) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i], i)) return i
  }
  return -1
}
