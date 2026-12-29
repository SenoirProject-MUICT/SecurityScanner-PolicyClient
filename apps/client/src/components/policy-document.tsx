import { CopyButton } from '@/components/ui/copy-button'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ChevronDown, ChevronUp, CircleCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { PolicyVersionCompareTrigger, VersionCompare } from '@/components/policy-version-compare'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { getPolicyLifecycle, type Policy, type PolicyReadConfirmResult } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getAuthorDisplayName, getAuthorRoleLabel } from '@/libs/policies/library'
import {
  formatReadDate,
  getReadConfirmationState,
  needsPolicyReadConfirmation,
  readConfirmationCopy,
  readConfirmationVersion,
  type ReadConfirmationConflict,
} from '@/libs/policies/read-confirmation'
import { formatDay, type PolicyStatusView } from '@/libs/policies/status-view'
import { formatCount } from '@/libs/format'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import type { WorkspaceMember } from '@/libs/workspaces/types'
import { useWorkspaceStore } from '@/stores/workspace-store'

const FOLD_CHAR_THRESHOLD = 600
const FOLD_LINE_THRESHOLD = 10

export type PolicyDocumentProps = {
  policy: Policy
  policies: Policy[]
  members: WorkspaceMember[]
  view: PolicyStatusView
  canEdit: boolean
  offline: boolean
  initialExpanded?: boolean
  onEdit: () => void
  onConfirmRead?: (policyId: string, expectedVersion: number) => Promise<PolicyReadConfirmResult>
  onRefreshPolicies?: () => Promise<Policy[] | undefined>
  /** Rendered below the document text on phone screens so document stays first. */
  mobileTimeline?: ReactNode
}

function shouldFoldText(text: string): boolean {
  if (text.length > FOLD_CHAR_THRESHOLD) return true
  const lineCount = text.split('\n').length
  return lineCount > FOLD_LINE_THRESHOLD
}

function estimateReadingMinutes(chars: number): number {
  return Math.max(1, Math.round(chars / 1000))
}

export function PolicyDocument({
  policy,
  policies,
  members,
  view,
  canEdit,
  offline,
  initialExpanded = false,
  onEdit,
  onConfirmRead,
  onRefreshPolicies,
  mobileTimeline,
}: PolicyDocumentProps) {
  const { t } = useTranslation('policies')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const lifecycle = getPolicyLifecycle(policy)
  const shared = (candidate: Policy) =>
    candidate.labels.filter((label) =>
      policy.labels.some((tag) => tag.toLocaleLowerCase() === label.toLocaleLowerCase()),
    )
  const related = policies.filter((candidate) => candidate.id !== policy.id && shared(candidate).length > 0)
  const firstShared = shared(related[0] ?? policy)[0] ?? policy.labels[0]

  return (
    <article className="policy-docu">
      <h1>{formatPolicyDisplayName(policy.name)}</h1>

      <AuthorByline policy={policy} policies={policies} members={members} workspaceId={workspaceId} />

      <div className="policy-phone-now" aria-label={t('policyDetail.document.currentStatus')}>
        <PolicyStatusMark status={lifecycle} />
        <div className="policy-phone-now-copy">
          <b>{view.title}</b>
          {policy.effectiveUntil && lifecycle === 'active' && (
            <small>{t('policyDetail.document.appliesUntil', { date: formatDay(policy.effectiveUntil) })}</small>
          )}
          {policy.effectiveFrom && lifecycle === 'scheduled' && (
            <small>{t('status.word.startsOn', { date: formatDay(policy.effectiveFrom) })}</small>
          )}
        </div>
        <a href="#policy-timeline" className="policy-phone-now-link">{t('policyDetail.document.timeline')}</a>
      </div>

      <section className="policy-text" aria-label={t('policyDetail.document.policyText')}>
        {policy.description ? (
          <ExpandableText text={policy.description} initialExpanded={initialExpanded} />
        ) : (
          <p className="policy-text-empty">
            {t('policyDetail.document.noText')}
            {canEdit && (
              <>
                {' '}
                <Button type="button" variant="ghost" size="sm" disabled={offline} onClick={onEdit}>
                  {t('policyDetail.document.addSummary')}
                </Button>
              </>
            )}
          </p>
        )}
      </section>

      {onConfirmRead && (
        <PolicyReadConfirmation
          key={policy.id}
          policy={policy}
          offline={offline}
          onConfirmRead={onConfirmRead}
          onRefreshPolicies={onRefreshPolicies}
        />
      )}

      {mobileTimeline && <div className="policy-phone-timeline">{mobileTimeline}</div>}

      {related.length > 0 && (
        <section className="policy-related" aria-labelledby="policy-related-title">
          <h2 id="policy-related-title">{t('policyDetail.document.sharesLabel')}</h2>
          <ul>
            {related.slice(0, 4).map((item) => {
              const itemLifecycle = getPolicyLifecycle(item)
              const matchedLabel = shared(item)[0]
              const displayName = formatPolicyDisplayName(item.name)
              return (
                <li key={item.id}>
                  <PolicyStatusMark status={itemLifecycle} />
                  <Link to={withWorkspaceId(`/policies/${item.id}`, workspaceId)} title={displayName}>
                    {displayName}
                  </Link>
                  {matchedLabel && <span>{matchedLabel}</span>}
                </li>
              )
            })}
          </ul>
          {related.length > 4 && (
            <Link
              className="policy-related-all"
              to={withWorkspaceId(`/policies?label=${encodeURIComponent(firstShared)}`, workspaceId)}
            >
              {t('policyDetail.document.seeAllLabelled', { label: firstShared })}
            </Link>
          )}
        </section>
      )}
    </article>
  )
}

function AuthorByline({
  policy,
  policies,
  members,
  workspaceId,
}: {
  policy: Policy
  policies: Policy[]
  members: WorkspaceMember[]
  workspaceId: string
}) {
  const { t, i18n } = useTranslation('policies')
  const authorName = getAuthorDisplayName(policy, i18n.language)
  const authorRole = getAuthorRoleLabel(policy, i18n.language)
  const isFormer = policy.createdByRole === null
  const member = members.find((m) => m.userId && m.userId === policy.ownerId)
  const writtenCount = policies.filter((p) => p.ownerId === policy.ownerId).length
  const lifecycle = getPolicyLifecycle(policy)

  return (
    <div className="policy-byline">
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={150}
          className="policy-byline-who"
          aria-label={t('policyDetail.document.about', { name: authorName })}
        >
          <span className={isFormer ? 'policy-avatar-former' : undefined}>
            <Avatar name={authorName} src={policy.createdByAvatarUrl} size={32} />
          </span>
          <span className="policy-byline-text">
            <span className="policy-byline-name">{authorName}</span>
            <span className="policy-byline-meta">
              {authorRole ? `${authorRole} · ` : ''}
              {t('policyDetail.document.wroteOn')}{' '}
              <time dateTime={policy.createdAt}>{formatDay(policy.createdAt)}</time>
            </span>
          </span>
        </PopoverTrigger>
        <PopoverContent className="policy-author-card" side="bottom" align="start">
          <div className="policy-author-card-head">
            <span className={isFormer ? 'policy-avatar-former' : undefined}>
              <Avatar name={authorName} src={policy.createdByAvatarUrl} size={40} />
            </span>
            <div className="min-w-0">
              <div className="policy-author-card-name">{authorName}</div>
              {authorRole && <div className="policy-author-card-role">{authorRole}</div>}
            </div>
          </div>
          <dl className="policy-author-card-facts">
            <div>
              <dt>{t('policyDetail.document.policiesWritten')}</dt>
              <dd>{writtenCount}</dd>
            </div>
            {member?.createdAt && (
              <div>
                <dt>{t('policyDetail.document.memberSince')}</dt>
                <dd>{formatDay(member.createdAt)}</dd>
              </div>
            )}
          </dl>
          <Link
            className="policy-author-card-link"
            to={withWorkspaceId(`/policies?author=${encodeURIComponent(policy.ownerId)}`, workspaceId)}
          >
            {t('policyDetail.document.showTheirPolicies')}
          </Link>
        </PopoverContent>
      </Popover>

      <div className="policy-byline-facts">
        {needsPolicyReadConfirmation(policy) && (
          <>
            <span className="policy-entry-turn">{t('library.yourTurn.readAndConfirm')}</span>
            <span className="policy-byline-sep" aria-hidden="true" />
          </>
        )}
        <span className="policy-byline-version">
          {lifecycle === 'active'
            ? t('policyDetail.document.showingVersion', { version: policy.version })
            : t('policyDetail.document.version', { version: policy.version })}
        </span>
        <span className="policy-byline-sep" aria-hidden="true" />
        <span className="policy-byline-updated">
          {t('policyDetail.document.updated')} <time dateTime={policy.updatedAt} title={formatDay(policy.updatedAt)}>{formatDay(policy.updatedAt)}</time>
        </span>
        <span className="policy-byline-sep" aria-hidden="true" />
        <PolicyVersionCompareTrigger policy={policy} className="policy-byline-compare" />
      </div>
    </div>
  )
}

/** Safe plain-text renderer shared by the policy page and the preview sheet. */
export function PolicyPlainText({
  text,
  className = 'policy-text-body',
  textRef,
}: {
  text: string
  className?: string
  textRef?: React.Ref<HTMLParagraphElement>
}) {
  return <p ref={textRef} className={className}>{text}</p>
}

function ExpandableText({ text, initialExpanded }: { text: string; initialExpanded: boolean }) {
  const { t } = useTranslation('policies')
  const canFold = shouldFoldText(text)
  const [expanded, setExpanded] = useState(initialExpanded)
  const folded = canFold && !expanded
  const remainingChars = Math.max(0, text.length - FOLD_CHAR_THRESHOLD)
  const remainingMinutes = estimateReadingMinutes(remainingChars)

  const textNode = useRef<HTMLParagraphElement>(null)

  return (
    <div className="policy-docu-text-wrap">
      <div className={folded ? 'policy-text-fold' : undefined}>
        <PolicyPlainText text={text} textRef={textNode} />
      </div>
      <div className="policy-fold-acts">
        {canFold && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? (
                <>
                  <ChevronUp data-icon="inline-start" aria-hidden="true" />
                  {t('policyDetail.common.showLess')}
                </>
              ) : (
                <>
                  <ChevronDown data-icon="inline-start" aria-hidden="true" />
                  {t('policyDetail.document.readTheRest')}
                </>
              )}
            </Button>
            {folded && (
              <span className="policy-fold-meta">
                {t('policyDetail.document.moreChars', { n: formatCount(remainingChars), minutes: remainingMinutes })}
              </span>
            )}
          </>
        )}
        <CopyButton variant="ghost" size="sm" className="policy-copy-text" content={text} selectTarget={textNode}
          selectionLabel={t('policyDetail.document.policyTextLower')} onSelect={() => setExpanded(true)} onCopyChange={(copied) => {
            if (copied) toast.success(t('policyDetail.document.policyTextCopied'))
          }}>{t('policyDetail.document.copyText')}</CopyButton>
      </div>
    </div>
  )
}

function PolicyReadConfirmation({
  policy,
  offline,
  onConfirmRead,
  onRefreshPolicies,
}: {
  policy: Policy
  offline: boolean
  onConfirmRead: (policyId: string, expectedVersion: number) => Promise<PolicyReadConfirmResult>
  onRefreshPolicies?: () => Promise<Policy[] | undefined>
}) {
  const { t, i18n } = useTranslation('policies')
  const readCopy = readConfirmationCopy(i18n.language)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [staleVersion, setStaleVersion] = useState<number | null>(null)
  const [staleReloadFailed, setStaleReloadFailed] = useState(false)
  const [conflictState, setConflictState] = useState<{
    kind: ReadConfirmationConflict
    status: Policy['status']
    required: boolean
  } | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)
  const focusDoneRef = useRef(false)
  const doneRef = useRef<HTMLParagraphElement>(null)
  const compareTriggerRef = useRef<HTMLButtonElement>(null)

  // Clear a remembered conflict once the policy's own fields move on (for example turned back on).
  const activeConflict =
    conflictState &&
    conflictState.status === policy.status &&
    conflictState.required === Boolean(policy.readConfirmationRequired)
      ? conflictState.kind
      : null

  const state = getReadConfirmationState(policy, { staleVersion, conflict: activeConflict })

  useEffect(() => {
    if (focusDoneRef.current && state.kind === 'confirmed') {
      doneRef.current?.focus()
      focusDoneRef.current = false
    }
  }, [state.kind])

  if (state.kind === 'hidden') return null

  if (state.kind === 'confirmed') {
    return (
      <p ref={doneRef} tabIndex={-1} className="rd-done">
        <CircleCheck aria-hidden="true" />
        <span>
          {t('policyDetail.document.readPrefix', { version: state.version })}{' '}
          <time dateTime={state.confirmedAt}>{formatReadDate(state.confirmedAt)}</time>
          {t('policyDetail.document.readSuffix')}
        </span>
      </p>
    )
  }

  if (state.kind === 'not_approved') {
    return (
      <section className="rd-ask" aria-label={t('policyDetail.common.readConfirmation')}>
        <p className="rd-note">{readCopy.notApproved}</p>
      </section>
    )
  }

  if (state.kind === 'turned_off') {
    return (
      <section className="rd-ask" aria-label={t('policyDetail.common.readConfirmation')}>
        <p className="rd-note">{readCopy.turnedOff}</p>
      </section>
    )
  }

  if (state.kind === 'not_required') {
    return (
      <section className="rd-ask" aria-label={t('policyDetail.common.readConfirmation')}>
        <p className="rd-note">{readCopy.notRequired}</p>
      </section>
    )
  }

  const version = state.version

  async function reloadAfterStale(fallbackVersion: number) {
    if (!onRefreshPolicies) {
      setStaleReloadFailed(true)
      setErrorMessage(readCopy.staleLoadError)
      return
    }
    try {
      const latest = await onRefreshPolicies()
      const fresh = latest?.find((item) => item.id === policy.id)
      if (!fresh) {
        setStaleReloadFailed(true)
        setErrorMessage(readCopy.staleLoadError)
        return
      }
      setStaleReloadFailed(false)
      setErrorMessage('')
      setConflictState(null)
      if (!fresh.readConfirmationRequired || fresh.status !== 'active') {
        setStaleVersion(null)
        return
      }
      setStaleVersion(readConfirmationVersion(fresh) || fallbackVersion)
    } catch {
      setStaleReloadFailed(true)
      setErrorMessage(readCopy.staleLoadError)
    }
  }

  async function handleConfirm() {
    if (saving || offline) return
    if (staleReloadFailed) {
      setSaving(true)
      try {
        await reloadAfterStale(staleVersion ?? version)
      } finally {
        setSaving(false)
      }
      return
    }
    setSaving(true)
    setErrorMessage('')
    try {
      const result = await onConfirmRead(policy.id, version)
      setStaleVersion(null)
      setStaleReloadFailed(false)
      setConflictState(null)
      focusDoneRef.current = true
      toast.success(readCopy.savedToast(result.policyVersion))
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === HttpStatus.Conflict) {
        if (cause.reason === 'not_active' || cause.reason === 'not_required') {
          const kind = cause.reason
          setStaleVersion(null)
          setStaleReloadFailed(false)
          setConflictState({
            kind,
            status: policy.status,
            required: Boolean(policy.readConfirmationRequired),
          })
          // Once the reload finishes, let the fresh policy fields drive the UI.
          void onRefreshPolicies?.()
            .then((latest) => {
              if (latest?.some((item) => item.id === policy.id)) {
                setConflictState(null)
              }
            })
            .catch(() => {
              // Keep the conflict notice until the policy can be reloaded.
            })
          return
        }
        if (cause.reason === 'version_changed') {
          const serverVersion = typeof cause.body?.currentVersion === 'number' ? cause.body.currentVersion : version
          await reloadAfterStale(serverVersion)
          return
        }
      }
      setErrorMessage(readCopy.saveError)
    } finally {
      setSaving(false)
    }
  }

  const heading =
    state.kind === 'new_version'
      ? readCopy.newVersionTitle
      : state.kind === 'stale_conflict'
        ? readCopy.staleTitle
        : readCopy.askTitle

  const body =
    state.kind === 'new_version'
      ? readCopy.newVersionBody(
          state.previousVersion,
          state.previousConfirmedAt ? formatReadDate(state.previousConfirmedAt) : null,
          state.version,
        )
      : state.kind === 'stale_conflict'
        ? readCopy.staleBody
        : readCopy.askBody(state.version)

  const buttonLabel = saving
    ? readCopy.saving
    : staleReloadFailed
      ? readCopy.reloadPolicy
      : errorMessage
        ? readCopy.tryAgain
        : state.kind === 'ask'
          ? readCopy.askButton
          : readCopy.confirmVersionButton(state.version)

  return (
    <section className="rd-ask" aria-labelledby="policy-read-heading">
      <h2 id="policy-read-heading">{heading}</h2>
      <p>{body}</p>
      {errorMessage && (
        <p className="rd-err" role="alert">
          {errorMessage}
        </p>
      )}
      <div className="rd-acts">
        <Button
          type="button"
          className="primary-action"
          disabled={saving || offline}
          onClick={() => void handleConfirm()}
        >
          {buttonLabel}
        </Button>
        {(state.kind === 'new_version' || (state.kind === 'stale_conflict' && state.previousVersion !== null)) && (
          <>
            <button
              ref={compareTriggerRef}
              type="button"
              className="rd-link"
              onClick={() => setCompareOpen(true)}
            >
              {readCopy.seeWhatChanged}
            </button>
            <VersionCompare
              key={`${state.previousVersion}:${state.version}`}
              policy={policy}
              open={compareOpen}
              onOpenChange={setCompareOpen}
              initialFromVersion={state.previousVersion ?? undefined}
              initialToVersion={state.version}
              returnFocus={() => compareTriggerRef.current}
            />
          </>
        )}
      </div>
    </section>
  )
}
