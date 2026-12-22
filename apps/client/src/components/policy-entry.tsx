import type { KeyboardEvent } from 'react'
import { ArrowUpRight, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { getPolicyLifecycle, policySeverity, type Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import {
  formatEditedDate,
  formatLifecycleDetail,
  getAuthorDisplayName,
  getAuthorRoleLabel,
  getLifecycleEntryLabel,
  getPolicyExcerpt,
  getYourTurnReason,
} from '@/libs/policies/library'

const NO_TEXT = 'No policy text yet.'

export function PolicyEntry({
  policy,
  reviewEnabled,
  showYourTurn,
  canEdit,
  canDelete,
  isMobile,
  onOpen,
  onEdit,
  onDelete,
  onMore,
  now,
}: {
  policy: Policy
  reviewEnabled: boolean
  showYourTurn: boolean
  canEdit: boolean
  canDelete: boolean
  isMobile: boolean
  onOpen: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
  onMore: (policy: Policy) => void
  now: Date
}) {
  const displayName = formatPolicyDisplayName(policy.name)
  const lifecycle = getPolicyLifecycle(policy, now)
  const lifecycleLabel = getLifecycleEntryLabel(policy, lifecycle)
  const lifecycleDetail = formatLifecycleDetail(policy, lifecycle, now)
  const excerpt = getPolicyExcerpt(policy.description)
  const yourTurn = showYourTurn ? getYourTurnReason(policy, { reviewEnabled, now }) : null
  const authorName = getAuthorDisplayName(policy)
  const authorRole = getAuthorRoleLabel(policy)
  const isFormer = policy.createdByRole === null
  const canManage = canEdit || canDelete
  const isPendingTurn = Boolean(yourTurn && policy.status === 'pending' && reviewEnabled)
  const visibleLabels = policy.labels.slice(0, isMobile ? 1 : 2)
  const hiddenLabels = policy.labels.slice(visibleLabels.length)
  const edited = formatEditedDate(policy.updatedAt, now)

  const severityEl = <SeverityWord severity={policySeverity(policy)} suffix=" severity" />

  function open() {
    onOpen(policy)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      open()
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
          <span className="sr-only"> more labels: {hiddenLabels.join(', ')}</span>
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

  const body = (
    <article
      className={`policy-entry${lifecycle === 'draft' ? ' is-draft' : ''}${yourTurn ? ' is-turn' : ''}${isMobile ? ' is-mobile' : ''}`}
      role="link"
      tabIndex={0}
      aria-label={displayName}
      onClick={open}
      onKeyDown={handleKeyDown}
    >
      {!isMobile && (
        <span className="policy-entry-mark">
          <PolicyStatusMark status={lifecycle} />
        </span>
      )}
      <div className="policy-entry-main">
        <span className="policy-entry-title" title={displayName}>{displayName}</span>
        {!isMobile && (
          <p className={`policy-entry-excerpt${excerpt ? '' : ' is-empty'}`}>
            {excerpt || NO_TEXT}
          </p>
        )}
        {isMobile ? (
          <>
            {yourTurn && <span className="policy-entry-turn">{yourTurn}</span>}
            <div className="policy-entry-meta policy-entry-meta--mobile">
              <span className="policy-entry-state">
                <PolicyStatusMark status={lifecycle} />
                <span>{lifecycleDetail ? `${lifecycleLabel} · ${lifecycleDetail}` : lifecycleLabel}</span>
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
            {yourTurn && (
              <>
                <span className="policy-entry-turn">{yourTurn}</span>
                <span className="policy-entry-sep" aria-hidden="true" />
              </>
            )}
            <span className="policy-entry-state">
              <strong>{lifecycleLabel}</strong>
              {lifecycleDetail && <span> {lifecycleDetail}</span>}
            </span>
            <span className="policy-entry-sep" aria-hidden="true" />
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
          canManage && (
            <button
              type="button"
              className="policy-entry-more"
              aria-label={`More actions for ${displayName}`}
              aria-haspopup="dialog"
              onClick={() => onMore(policy)}
            >
              <Ellipsis aria-hidden="true" />
            </button>
          )
        ) : (
          <>
            {isPendingTurn ? (
              <Button type="button" variant="outline" size="sm" onClick={open}>
                Review
              </Button>
            ) : (
              canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Edit ${displayName}`}
                  title="Edit"
                  onClick={() => onEdit(policy)}
                >
                  <Pencil aria-hidden="true" />
                </Button>
              )
            )}
            {canManage && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`More actions for ${displayName}`}
                      title="More actions"
                    />
                  }
                >
                  <Ellipsis aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={open}>
                    <ArrowUpRight aria-hidden="true" />
                    Open
                  </DropdownMenuItem>
                  {canEdit && (
                    <DropdownMenuItem onClick={() => onEdit(policy)}>
                      <Pencil aria-hidden="true" />
                      Edit
                    </DropdownMenuItem>
                  )}
                  {canDelete && <DropdownMenuSeparator />}
                  {canDelete && (
                    <DropdownMenuItem className="context-menu-danger" onClick={() => onDelete(policy)}>
                      <Trash2 aria-hidden="true" />
                      Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      </div>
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
          Open
        </ContextMenuItem>
        {canEdit && (
          <ContextMenuItem onClick={() => onEdit(policy)}>
            <Pencil aria-hidden="true" />
            Edit
            <ContextMenuShortcut>E</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        {canDelete && <ContextMenuSeparator />}
        {canDelete && (
          <ContextMenuItem className="context-menu-danger" onClick={() => onDelete(policy)}>
            <Trash2 aria-hidden="true" />
            Delete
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
