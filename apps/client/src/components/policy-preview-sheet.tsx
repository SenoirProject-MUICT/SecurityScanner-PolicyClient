import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { ChevronDown, ChevronUp, Info, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import { PolicyPlainText } from '@/components/policy-document'
import { PolicyStatusWord } from '@/components/policy-switch'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { StateView } from '@/components/state-view/state-view'
import { formatDayMonthYear, toDate } from '@/libs/format'
import { getPolicyLifecycle, policySeverity, toDateKey, type Policy, type PolicyToggleStatus } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import {
  canTogglePolicyOnList,
  formatFullDateKey,
  getAuthorDisplayName,
  getAuthorRoleLabel,
  isPolicyEnded,
} from '@/libs/policies/library'

export type PolicyToggleResult =
  | { outcome: 'busy' }
  | { outcome: 'skipped' }
  | { outcome: 'deleted' }
  | { outcome: 'updated'; policy: Policy }
  | { outcome: 'error'; message: string }

type PreviewNoteKind = 'toggle' | 'toggle-error' | 'refresh' | 'refresh-error'

type PreviewNote = {
  policyId: string
  kind: PreviewNoteKind
  message: string
}

const REFRESH_DEBOUNCE_MS = 150

function formatPreviewDate(value: string): string {
  const date = toDate(value)
  return date ? formatDayMonthYear(date) : i18n.t('policies:policyPreview.recently')
}

function isSameLocalDay(value: string, now: Date): boolean {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  )
}

function hasPolicyChanged(prev: Policy, next: Policy): boolean {
  return (
    prev.version !== next.version ||
    prev.updatedAt !== next.updatedAt ||
    prev.name !== next.name ||
    prev.description !== next.description ||
    prev.status !== next.status ||
    prev.effectiveFrom !== next.effectiveFrom ||
    prev.effectiveUntil !== next.effectiveUntil ||
    prev.severity !== next.severity ||
    JSON.stringify(prev.labels) !== JSON.stringify(next.labels)
  )
}

function isInteractiveInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  )
}

export function PolicyPreviewSheet({
  policyId,
  anchorIndex,
  policies,
  displayed,
  isLoading,
  isMobile,
  canEdit,
  canToggle,
  offline,
  pendingStatusById,
  now,
  onSelectPolicy,
  onClose,
  onOpenPolicy,
  onEdit,
  onToggleStatus,
  onRefreshPolicies,
  getReturnFocusElement,
}: {
  policyId: string | null
  anchorIndex: number
  policies: Policy[]
  displayed: Policy[]
  isLoading: boolean
  isMobile: boolean
  canEdit: boolean
  canToggle: boolean
  offline: boolean
  pendingStatusById?: Readonly<Record<string, PolicyToggleStatus>>
  now: Date
  onSelectPolicy: (policyId: string, nextAnchorIndex: number) => void
  onClose: () => void
  onOpenPolicy: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  onToggleStatus?: (policy: Policy, next: PolicyToggleStatus) => Promise<PolicyToggleResult | void> | void
  onRefreshPolicies?: () => Promise<Policy[] | undefined>
  getReturnFocusElement?: () => HTMLElement | null
}) {
  const { t, i18n } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const open = Boolean(policyId)
  const scrollRef = useRef<HTMLDivElement>(null)
  const closingForActionRef = useRef(false)
  const refreshSeqRef = useRef(0)
  const activePolicyIdRef = useRef<string | null>(policyId)
  const policiesRef = useRef(policies)
  const selfUpdatedAtRef = useRef<Map<string, string>>(new Map())
  const pendingStatusRef = useRef(pendingStatusById)
  const onRefreshPoliciesRef = useRef(onRefreshPolicies)
  const hasOpenedRef = useRef(false)
  const hasRefresh = Boolean(onRefreshPolicies)
  const [note, setNote] = useState<PreviewNote | null>(null)
  const [deletedId, setDeletedId] = useState<string | null>(null)

  useEffect(() => {
    activePolicyIdRef.current = policyId
    policiesRef.current = policies
    pendingStatusRef.current = pendingStatusById
    onRefreshPoliciesRef.current = onRefreshPolicies
  })

  const listIndex = useMemo(
    () => (policyId ? displayed.findIndex((item) => item.id === policyId) : -1),
    [displayed, policyId],
  )
  const activePolicy = useMemo(
    () => (policyId ? policies.find((item) => item.id === policyId) ?? null : null),
    [policies, policyId],
  )
  const isDeleted = Boolean(policyId && !isLoading && (deletedId === policyId || !activePolicy))
  const isOutsideList = Boolean(policyId && activePolicy && !isDeleted && listIndex === -1)

  // Close automatically when the last remaining policy is deleted or filtered away.
  useEffect(() => {
    if (!open || isLoading) return
    if (displayed.length === 0 && (isDeleted || isOutsideList)) {
      onClose()
    }
  }, [displayed.length, isDeleted, isLoading, isOutsideList, onClose, open])

  // Clear action-closing flag whenever the sheet opens.
  useEffect(() => {
    if (open) closingForActionRef.current = false
  }, [open])

  // Always reset scroll to top when switching policies (including fast arrow presses).
  useLayoutEffect(() => {
    if (!policyId) return
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [policyId])

  const resetTransientState = useCallback(() => {
    refreshSeqRef.current += 1
    hasOpenedRef.current = false
    setNote(null)
    setDeletedId(null)
  }, [])

  const handleClose = useCallback(() => {
    resetTransientState()
    onClose()
  }, [onClose, resetTransientState])

  const runRefreshCheck = useCallback(async (requestedId: string) => {
    const refresh = onRefreshPoliciesRef.current
    if (!refresh) return
    const seq = ++refreshSeqRef.current
    const baseline = policiesRef.current.find((item) => item.id === requestedId)
    try {
      const freshList = await refresh()
      // Ignore late responses after closing or stepping to another policy.
      if (refreshSeqRef.current !== seq || activePolicyIdRef.current !== requestedId) return
      if (!freshList) return
      const fresh = freshList.find((item) => item.id === requestedId)
      if (!fresh) {
        setDeletedId(requestedId)
        setNote(null)
        return
      }
      setDeletedId((prev) => (prev === requestedId ? null : prev))
      // This check worked, so an earlier "couldn't check" note no longer holds, whatever we return below.
      setNote((current) =>
        current?.policyId === requestedId && current.kind === 'refresh-error'
          ? null
          : current,
      )
      // Do not overwrite the sheet's own toggle note with "Updated just now".
      if (pendingStatusRef.current?.[requestedId]) return
      const ownUpdatedAt = selfUpdatedAtRef.current.get(requestedId)
      if (ownUpdatedAt && ownUpdatedAt === fresh.updatedAt) {
        return
      }
      if (baseline && hasPolicyChanged(baseline, fresh)) {
        setNote((current) =>
          current?.policyId === requestedId && (current.kind === 'toggle' || current.kind === 'toggle-error')
            ? current
            : { policyId: requestedId, kind: 'refresh', message: t('policyPreview.updatedJustNow') },
        )
      }
    } catch {
      if (refreshSeqRef.current !== seq || activePolicyIdRef.current !== requestedId) return
      setNote((current) =>
        current?.policyId === requestedId && (current.kind === 'toggle' || current.kind === 'toggle-error')
          ? current
          : { policyId: requestedId, kind: 'refresh-error', message: t('policyPreview.couldntCheck') },
      )
    }
  }, [t])

  // Check for server changes when opening or stepping (debounced so rapid arrows don't spam).
  useEffect(() => {
    if (!policyId) {
      refreshSeqRef.current += 1
      hasOpenedRef.current = false
      return
    }
    if (!hasRefresh) return
    const delay = hasOpenedRef.current ? REFRESH_DEBOUNCE_MS : 0
    hasOpenedRef.current = true
    const timer = window.setTimeout(() => {
      void runRefreshCheck(policyId)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [policyId, hasRefresh, runRefreshCheck])

  // Re-check when returning to the browser tab while preview is open.
  useEffect(() => {
    if (!policyId || !hasRefresh) return
    function handleFocus() {
      if (activePolicyIdRef.current) void runRefreshCheck(activePolicyIdRef.current)
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [policyId, hasRefresh, runRefreshCheck])

  const prevTarget = useMemo(() => {
    if (displayed.length === 0) return null
    if (listIndex >= 0) {
      return listIndex > 0 ? { policy: displayed[listIndex - 1], index: listIndex - 1 } : null
    }
    const idx = Math.min(Math.max(anchorIndex - 1, 0), displayed.length - 1)
    return anchorIndex > 0 ? { policy: displayed[idx], index: idx } : null
  }, [anchorIndex, displayed, listIndex])

  const nextTarget = useMemo(() => {
    if (displayed.length === 0) return null
    if (listIndex >= 0) {
      return listIndex < displayed.length - 1
        ? { policy: displayed[listIndex + 1], index: listIndex + 1 }
        : null
    }
    const idx = Math.min(Math.max(anchorIndex, 0), displayed.length - 1)
    return { policy: displayed[idx], index: idx }
  }, [anchorIndex, displayed, listIndex])

  const stepPrev = useCallback(() => {
    if (!prevTarget) return
    setNote(null)
    onSelectPolicy(prevTarget.policy.id, prevTarget.index)
  }, [onSelectPolicy, prevTarget])

  const stepNext = useCallback(() => {
    if (!nextTarget) return
    setNote(null)
    onSelectPolicy(nextTarget.policy.id, nextTarget.index)
  }, [nextTarget, onSelectPolicy])

  const handlePopupKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (isInteractiveInput(event.target)) return

    if (event.key === 'ArrowUp') {
      event.preventDefault()
      stepPrev()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      stepNext()
      return
    }

    const scroller = scrollRef.current
    if (!scroller) return
    const pageStep = Math.max(120, Math.round(scroller.clientHeight * 0.85))
    if (event.key === 'PageDown') {
      event.preventDefault()
      scroller.scrollTop += pageStep
    } else if (event.key === 'PageUp') {
      event.preventDefault()
      scroller.scrollTop -= pageStep
    } else if (event.key === 'Home') {
      event.preventDefault()
      scroller.scrollTop = 0
    } else if (event.key === 'End') {
      event.preventDefault()
      scroller.scrollTop = scroller.scrollHeight
    }
  }

  async function handleToggle(targetPolicy: Policy, next: PolicyToggleStatus) {
    if (!onToggleStatus) return
    const requestedId = targetPolicy.id
    const result = await onToggleStatus(targetPolicy, next)
    if (!result || activePolicyIdRef.current !== requestedId) return
    if (result.outcome === 'busy') return
    if (result.outcome === 'deleted') {
      setDeletedId(requestedId)
      setNote(null)
      return
    }
    if (result.outcome === 'skipped') {
      setNote({ policyId: requestedId, kind: 'refresh', message: t('policyPreview.updatedJustNow') })
      return
    }
    if (result.outcome === 'error') {
      setNote({ policyId: requestedId, kind: 'toggle-error', message: result.message })
      return
    }
    const updated = result.policy
    selfUpdatedAtRef.current.set(requestedId, updated.updatedAt)
    const startsLater = next === 'active' && updated.effectiveFrom && updated.effectiveFrom > toDateKey(new Date())
    const message = startsLater
      ? t('policyPreview.turnedOnStarts', { date: formatFullDateKey(updated.effectiveFrom!) })
      : next === 'active'
        ? t('policyPreview.turnedOn')
        : t('policyPreview.turnedOff')
    setNote({ policyId: requestedId, kind: 'toggle', message })
  }

  function handleOpenFullPage() {
    if (!activePolicy) return
    closingForActionRef.current = true
    handleClose()
    onOpenPolicy(activePolicy)
  }

  function handleEdit() {
    if (!activePolicy) return
    closingForActionRef.current = true
    handleClose()
    onEdit(activePolicy)
  }

  const displayName = activePolicy ? formatPolicyDisplayName(activePolicy.name) : ''
  const positionText =
    isLoading && !activePolicy
      ? ''
      : isDeleted
        ? ''
        : isOutsideList
          ? t('policyPreview.notInList')
          : listIndex >= 0
            ? t('policyPreview.position', { index: listIndex + 1, total: displayed.length })
            : ''

  const announcement =
    activePolicy && !isDeleted && listIndex >= 0
      ? t('policyPreview.announce', { name: displayName, index: listIndex + 1, total: displayed.length })
      : isDeleted
        ? t('policyPreview.deleted')
        : ''

  const currentNote =
    !policyId || isDeleted
      ? null
      : note?.policyId === policyId && (note.kind === 'toggle' || note.kind === 'toggle-error')
        ? note.message
        : isOutsideList
          ? t('policyPreview.filteredOut')
          : note?.policyId === policyId
            ? note.message
            : null

  const pendingStatus = activePolicy ? pendingStatusById?.[activePolicy.id] : undefined
  const lifecycle = activePolicy ? getPolicyLifecycle(activePolicy, now) : null
  const ended = activePolicy ? isPolicyEnded(activePolicy, now) : false
  const showSwitch = Boolean(activePolicy && canToggle && canTogglePolicyOnList(activePolicy, now))
  const checked = activePolicy
    ? pendingStatus
      ? pendingStatus === 'active'
      : activePolicy.status === 'active'
    : false
  const whenHint =
    activePolicy && lifecycle === 'active' && activePolicy.effectiveUntil
      ? t('policyPreview.untilDate', { date: formatFullDateKey(activePolicy.effectiveUntil) })
      : activePolicy && ended && activePolicy.effectiveUntil
        ? t('policyPreview.onDate', { date: formatFullDateKey(activePolicy.effectiveUntil) })
        : null

  const authorName = activePolicy ? getAuthorDisplayName(activePolicy, i18n.language) : ''
  const authorRole = activePolicy ? getAuthorRoleLabel(activePolicy, i18n.language) : null
  const switchEl = activePolicy ? (
    <Switch
      checked={checked}
      disabled={offline || Boolean(pendingStatus)}
      aria-label={t('policyComponents.switch.onOffAria', { name: displayName })}
      onCheckedChange={(nextChecked) => void handleToggle(activePolicy, nextChecked ? 'active' : 'inactive')}
    />
  ) : null

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose()
      }}
    >
      <SheetContent
        side={isMobile ? 'bottom' : 'right'}
        showCloseButton={false}
        aria-label={t('policyComponents.actions.preview')}
        aria-describedby={undefined}
        className={`pv-sheet${isMobile ? ' is-phone' : ''}`}
        onKeyDown={handlePopupKeyDown}
        finalFocus={() => {
          if (closingForActionRef.current) return false
          return getReturnFocusElement?.() ?? false
        }}
      >
        <div className={`pv${isMobile ? ' is-phone' : ''}`}>
          {isMobile && <SheetGrab onDismiss={handleClose} />}

          <div className="pv-bar">
            <button
              type="button"
              className="pv-ib"
              aria-label={t('policyPreview.prev')}
              title={t('policyPreview.prev')}
              disabled={!prevTarget}
              onClick={stepPrev}
            >
              <ChevronUp aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pv-ib"
              aria-label={t('policyPreview.next')}
              title={t('policyPreview.next')}
              disabled={!nextTarget}
              onClick={stepNext}
            >
              <ChevronDown aria-hidden="true" />
            </button>
            <span className="pv-pos">{positionText}</span>
            <button
              type="button"
              className="pv-ib"
              aria-label={t('policyPreview.close')}
              title={tCommon('actions.close')}
              onClick={handleClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          <span className="sr-only" role="status" aria-live="polite">
            {announcement}
          </span>

          {currentNote && (
            <p className="pv-note" role="status">
              <Info aria-hidden="true" />
              <span>{currentNote}</span>
            </p>
          )}

          {isLoading && !activePolicy ? (
            <div className="pv-skel" aria-label={t('policyPreview.loading')}>
              <i style={{ width: '78%', height: 20 }} />
              <i style={{ width: '46%' }} />
              <i style={{ width: '60%', height: 22, marginTop: 6 }} />
              <i style={{ width: '70%' }} />
              <i style={{ width: '64%' }} />
              <i style={{ width: '52%' }} />
              <i style={{ marginTop: 28 }} />
              <i />
              <i style={{ width: '92%' }} />
              <i style={{ width: '97%' }} />
              <i style={{ width: '58%' }} />
            </div>
          ) : isDeleted ? (
            <div className="pv-center">
              <StateView
                kind="not-found"
                size="section"
                title={t('policyPreview.deleted')}
                description={t('policyPreview.deletedBody')}
                action={
                  nextTarget || prevTarget
                    ? {
                        label: nextTarget ? t('policyPreview.next') : t('policyPreview.prev'),
                        onClick: nextTarget ? stepNext : stepPrev,
                      }
                    : undefined
                }
              />
            </div>
          ) : activePolicy ? (
            <>
              <div ref={scrollRef} className="pv-scroll" tabIndex={0}>
                <h2 tabIndex={-1}>{displayName}</h2>

                <div className="pv-state">
                  <PolicyStatusWord
                    policy={activePolicy}
                    now={now}
                    pendingStatus={pendingStatus}
                    showEndedHint={canToggle && ended}
                  />
                  {whenHint && <span className="pv-when">{whenHint}</span>}
                  {showSwitch && (
                    <span className="pv-sw">
                      {offline ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span
                                className="st-ctrl-wrap"
                                tabIndex={0}
                                aria-label={t('policyComponents.switch.offlineAria', { name: displayName })}
                              />
                            }
                          >
                            {switchEl}
                          </TooltipTrigger>
                          <TooltipContent role="tooltip">{t('policyComponents.offline')}</TooltipContent>
                        </Tooltip>
                      ) : (
                        switchEl
                      )}
                    </span>
                  )}
                </div>

                <div className="pv-labels">
                  <SeverityWord severity={policySeverity(activePolicy)} suffix={` ${t('policyComponents.severity')}`} />
                  {activePolicy.labels.map((label) => (
                    <PolicyLabelDot label={label} key={label} />
                  ))}
                </div>

                <dl className="pv-facts">
                  <dt>{t('policyPreview.created')}</dt>
                  <dd>
                    {formatPreviewDate(activePolicy.createdAt)} <span>{t('policyPreview.by')}</span> {authorName}{' '}
                    {authorRole && <span>{authorRole}</span>}
                  </dd>
                  <dt>{t('policyPreview.changed')}</dt>
                  <dd>
                    {isSameLocalDay(activePolicy.updatedAt, now)
                      ? t('overview.page.today')
                      : formatPreviewDate(activePolicy.updatedAt)}
                  </dd>
                </dl>

                {activePolicy.description.trim() ? (
                  <PolicyPlainText text={activePolicy.description} className="pv-text" />
                ) : (
                  <div className="pv-text is-empty">{t('policyDetail.document.noText')}</div>
                )}
              </div>

              <div className="pv-foot">
                <Button type="button" className="primary-action" size="sm" onClick={handleOpenFullPage}>
                  {t('policyDetail.page.openPolicy')}
                </Button>
                {canEdit && (
                  <Button type="button" variant="outline" size="sm" onClick={handleEdit}>
                    {t('policyDetail.common.edit')}
                  </Button>
                )}
              </div>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}
