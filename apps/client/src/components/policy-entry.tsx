import type { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Check, CopyPlus, Ellipsis, Eye, Pencil, Trash2 } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import { PolicyStatusWord, PolicySwitch } from '@/components/policy-switch'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { getPolicyLifecycle, policySeverity, type Policy, type PolicyToggleStatus } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import {
  formatEditedDate,
  getAuthorDisplayName,
  getAuthorRoleLabel,
  getPolicyExcerpt,
  getYourTurnReasons,
} from '@/libs/policies/library'

export function PolicyEntry({
  policy,
  reviewEnabled,
  showYourTurn,
  canReview = true,
  canEdit,
  canDelete,
  canToggle = false,
  offline = false,
  pendingStatus,
  isMobile,
  onOpen,
  onPreview,
  onEdit,
  onDuplicate,
  onDelete,
  onMore,
  onToggleStatus,
  selecting = false,
  selected = false,
  selectionDisabled = false,
  bulkError,
  onToggleSelect,
  now,
}: {
  policy: Policy
  reviewEnabled: boolean
  showYourTurn: boolean
  canReview?: boolean
  canEdit: boolean
  canDelete: boolean
  canToggle?: boolean
  offline?: boolean
  pendingStatus?: PolicyToggleStatus
  isMobile: boolean
  onOpen: (policy: Policy) => void
  onPreview?: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  /** Missing for people who can't create policies. */
  onDuplicate?: (policy: Policy) => void
  onDelete: (policy: Policy) => void
  onMore: (policy: Policy) => void
  onToggleStatus?: (policy: Policy, next: PolicyToggleStatus) => void
  selecting?: boolean
  selected?: boolean
  selectionDisabled?: boolean
  bulkError?: string
  onToggleSelect?: (policy: Policy) => void
  now: Date
}) {
  const { t, i18n } = useTranslation('policies')
  const displayName = formatPolicyDisplayName(policy.name)
  const lifecycle = getPolicyLifecycle(policy, now)
  const excerpt = getPolicyExcerpt(policy.description)
  const turnReasons = showYourTurn ? getYourTurnReasons(policy, { reviewEnabled, canReview, now }, i18n.language) : []
  const yourTurn = turnReasons.length > 0
  const authorName = getAuthorDisplayName(policy, i18n.language)
  const authorRole = getAuthorRoleLabel(policy, i18n.language)
  const isFormer = policy.createdByRole === null
  const canManage = canEdit || canDelete || canToggle
  const isPendingTurn = Boolean(yourTurn && canReview && policy.status === 'pending' && reviewEnabled)
  const visibleLabels = policy.labels.slice(0, isMobile ? 1 : 2)
  const hiddenLabels = policy.labels.slice(visibleLabels.length)
  const edited = formatEditedDate(policy.updatedAt, now, i18n.language)

  const severityEl = <SeverityWord severity={policySeverity(policy)} suffix={` ${t('policyComponents.severity')}`} />

  function open() {
    onOpen(policy)
  }

  function preview() {
    onPreview?.(policy)
  }

  function handleToggle(targetPolicy: Policy, next: PolicyToggleStatus) {
    onToggleStatus?.(targetPolicy, next)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter') {
      event.preventDefault()
      open()
    } else if (event.key === ' ') {
      event.preventDefault()
      preview()
    }
    if (canManage) openMenuFromKeyboard(event)
  }

  const labelsEl = visibleLabels.length > 0 && (
    <span className="policy-entry-labels">
      {visibleLabels.map((label) => (
        <PolicyLabelDot label={label} key={label} />
      ))}
      {hiddenLabels.length > 0 && (
        <span className="library-more" title={hiddenLabels.join(', ')}>
          +{hiddenLabels.length}
          <span className="sr-only">{t('labels.detail.moreLabels', { labels: hiddenLabels.join(', ') })}</span>
        </span>
      )}
    </span>
  )

  const authorEl = (
    <span className="policy-entry-person">
      <span className={isFormer ? 'policy-avatar-former' : undefined}>
        <Avatar name={authorName} src={policy.createdByAvatarUrl} size={24} />
      </span>
      <span className="policy-entry-author-name" title={authorName}>{authorName}</span>
      {authorRole && <span className="policy-entry-author-role">{authorRole}</span>}
    </span>
  )

  function handleSelectKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      if (!selectionDisabled) onToggleSelect?.(policy)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const container = event.currentTarget.closest('.policy-feed')
      if (!container) return
      const rows = [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      const index = rows.indexOf(event.currentTarget)
      const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) {
        event.preventDefault()
        next.focus()
      }
    }
  }

  const bulkReasonId = bulkError ? `bulk-err-${policy.id}` : undefined
  // Keep "read and confirm" out of Select mode so bulk selection stays focused.
  const selectTurnReasons = turnReasons.filter((reason) => reason.kind !== 'read')

  if (selecting) {
    return (
      <div
        className={`policy-entry is-selecting${selected ? ' is-picked' : ''}${lifecycle === 'draft' ? ' is-draft' : ''}${selectTurnReasons.length > 0 ? ' is-turn' : ''}${isMobile ? ' is-mobile' : ''}`}
        data-policy-id={policy.id}
        role="checkbox"
        aria-checked={selected}
        aria-disabled={selectionDisabled || undefined}
        aria-label={displayName}
        aria-describedby={bulkReasonId}
        tabIndex={0}
        onClick={() => { if (!selectionDisabled) onToggleSelect?.(policy) }}
        onKeyDown={handleSelectKeyDown}
      >
        <span className={`sel-box${selected ? ' on' : ''}`} aria-hidden="true">
          {selected && <Check />}
        </span>
        <div className="policy-entry-main">
          <span className="policy-entry-title" title={displayName}>{displayName}</span>
          {!isMobile && (
            <p className={`policy-entry-excerpt${excerpt ? '' : ' is-empty'}`}>
              {excerpt || t('policyDetail.document.noText')}
            </p>
          )}
          {isMobile ? (
            <>
              {bulkError && <span id={bulkReasonId} className="blk-fail">{bulkError}</span>}
              {!bulkError && selectTurnReasons.length > 0 && (
                <div className="policy-entry-turns">
                  {selectTurnReasons.map((reason) => (
                    <span key={reason.kind} className={`policy-entry-turn is-${reason.kind}`}>{reason.label}</span>
                  ))}
                </div>
              )}
              <div className="policy-entry-meta policy-entry-meta--mobile">
                <span className="policy-entry-state">
                  <PolicyStatusWord policy={policy} now={now} pendingStatus={pendingStatus} />
                </span>
                {severityEl}
                {labelsEl}
              </div>
              <div className="policy-entry-meta policy-entry-meta--mobile">
                {authorEl}
                <span className="policy-entry-sep" aria-hidden="true" />
                <span className="policy-entry-date">{edited}</span>
              </div>
            </>
          ) : (
            <div className="policy-entry-meta">
              {bulkError ? (
                <>
                  <span id={bulkReasonId} className="blk-fail">{bulkError}</span>
                  <span className="policy-entry-sep" aria-hidden="true" />
                </>
              ) : selectTurnReasons.map((reason) => (
                <span key={reason.kind} className="policy-entry-turn-wrap">
                  <span className={`policy-entry-turn is-${reason.kind}`}>{reason.label}</span>
                  <span className="policy-entry-sep" aria-hidden="true" />
                </span>
              ))}
              {severityEl}
              {labelsEl && (
                <>
                  <span className="policy-entry-sep" aria-hidden="true" />
                  {labelsEl}
                </>
              )}
              <span className="policy-entry-sep" aria-hidden="true" />
              {authorEl}
              <span className="policy-entry-sep" aria-hidden="true" />
              <span className="policy-entry-date">{edited}</span>
            </div>
          )}
        </div>
        {!isMobile && (
          <div className="policy-entry-status">
            <PolicyStatusWord policy={policy} now={now} pendingStatus={pendingStatus} />
          </div>
        )}
      </div>
    )
  }

  const body = (
    <article
      className={`policy-entry${lifecycle === 'draft' ? ' is-draft' : ''}${yourTurn ? ' is-turn' : ''}${isMobile ? ' is-mobile' : ''}`}
      data-policy-id={policy.id}
      role="link"
      tabIndex={0}
      aria-label={displayName}
      onClick={open}
      onKeyDown={handleKeyDown}
    >
      <div className="policy-entry-main">
        <span className="policy-entry-title" title={displayName}>{displayName}</span>
        {!isMobile && (
          <p className={`policy-entry-excerpt${excerpt ? '' : ' is-empty'}`}>
            {excerpt || t('policyDetail.document.noText')}
          </p>
        )}
        {isMobile ? (
          <>
            {yourTurn && (
              <div className="policy-entry-turns">
                {turnReasons.map((reason) => (
                  <span key={reason.kind} className={`policy-entry-turn is-${reason.kind}`}>{reason.label}</span>
                ))}
              </div>
            )}
            <div className="policy-entry-meta policy-entry-meta--mobile">
              <span className="policy-entry-state">
                <PolicyStatusWord policy={policy} now={now} pendingStatus={pendingStatus} />
              </span>
              {severityEl}
              {labelsEl}
            </div>
            <div className="policy-entry-meta policy-entry-meta--mobile">
              {authorEl}
              <span className="policy-entry-sep" aria-hidden="true" />
              <span className="policy-entry-date">{edited}</span>
            </div>
          </>
        ) : (
          <div className="policy-entry-meta">
            {turnReasons.map((reason) => (
              <span key={reason.kind} className="policy-entry-turn-wrap">
                <span className={`policy-entry-turn is-${reason.kind}`}>{reason.label}</span>
                <span className="policy-entry-sep" aria-hidden="true" />
              </span>
            ))}
            {severityEl}
            {labelsEl && (
              <>
                <span className="policy-entry-sep" aria-hidden="true" />
                {labelsEl}
              </>
            )}
            <span className="policy-entry-sep" aria-hidden="true" />
            {authorEl}
            <span className="policy-entry-sep" aria-hidden="true" />
            <span className="policy-entry-date">{edited}</span>
          </div>
        )}
      </div>
      <div
        className="policy-entry-actions"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {isMobile ? (
          (canManage || Boolean(onPreview)) && (
            <button
              type="button"
              className="policy-entry-more"
              aria-label={t('labels.detail.moreActions', { name: displayName })}
              aria-haspopup="dialog"
              onClick={() => onMore(policy)}
            >
              <Ellipsis aria-hidden="true" />
            </button>
          )
        ) : (
          <>
            {onPreview && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('policyEntry.previewAria', { name: displayName })}
                title={t('policyComponents.actions.preview')}
                onClick={preview}
              >
                <Eye aria-hidden="true" />
              </Button>
            )}
            {!isPendingTurn && canEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('policyEntry.editAria', { name: displayName })}
                title={t('policyDetail.common.edit')}
                onClick={() => onEdit(policy)}
              >
                <Pencil aria-hidden="true" />
              </Button>
            )}
            {canManage && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('labels.detail.moreActions', { name: displayName })}
                      title={t('policyDetail.common.moreActions')}
                    />
                  }
                >
                  <Ellipsis aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={open}>
                    <ArrowUpRight aria-hidden="true" />
                    {t('policyEntry.open')}
                  </DropdownMenuItem>
                  {canEdit && (
                    <DropdownMenuItem onClick={() => onEdit(policy)}>
                      <Pencil aria-hidden="true" />
                      {t('policyDetail.common.edit')}
                    </DropdownMenuItem>
                  )}
                  {onDuplicate && (
                    <DropdownMenuItem onClick={() => onDuplicate(policy)}>
                      <CopyPlus aria-hidden="true" />
                      {t('policyDetail.common.duplicateAsDraft')}
                    </DropdownMenuItem>
                  )}
                  {canDelete && <DropdownMenuSeparator />}
                  {canDelete && (
                    <DropdownMenuItem className="context-menu-danger" onClick={() => onDelete(policy)}>
                      <Trash2 aria-hidden="true" />
                      {t('policyEntry.delete')}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      </div>
      {!isMobile && (
        <PolicySwitch
          policy={policy}
          now={now}
          canToggle={canToggle}
          pendingStatus={pendingStatus}
          offline={offline}
          isPendingTurn={isPendingTurn}
          onOpen={open}
          onToggle={handleToggle}
        />
      )}
    </article>
  )

  if (isMobile || !canManage) return body
  return (
    <ContextMenu>
      <ContextMenuTrigger render={body} />
      <ContextMenuContent
        onKeyDown={(event) => {
          if (canEdit && (event.key === 'e' || event.key === 'E')) {
            event.preventDefault()
            onEdit(policy)
          }
          if (canDelete && event.key === 'Backspace') {
            event.preventDefault()
            onDelete(policy)
          }
        }}
      >
        <ContextMenuItem onClick={open}>
          <ArrowUpRight aria-hidden="true" />
          {t('policyEntry.open')}
        </ContextMenuItem>
        {canEdit && (
          <ContextMenuItem onClick={() => onEdit(policy)}>
            <Pencil aria-hidden="true" />
            {t('policyDetail.common.edit')}
            <ContextMenuShortcut>E</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        {onDuplicate && (
          <ContextMenuItem onClick={() => onDuplicate(policy)}>
            <CopyPlus aria-hidden="true" />
            {t('policyDetail.common.duplicateAsDraft')}
          </ContextMenuItem>
        )}
        {canDelete && <ContextMenuSeparator />}
        {canDelete && (
          <ContextMenuItem className="context-menu-danger" onClick={() => onDelete(policy)}>
            <Trash2 aria-hidden="true" />
            {t('policyEntry.delete')}
            <ContextMenuShortcut>⌫</ContextMenuShortcut>
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function openMenuFromKeyboard<T extends HTMLElement>(event: KeyboardEvent<T>) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  const rect = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 24,
      clientY: rect.top + 24,
    }),
  )
}
