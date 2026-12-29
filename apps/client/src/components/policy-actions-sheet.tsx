import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { CopyPlus, Eye, Pencil, Power, PowerOff, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PolicyStatusWord } from '@/components/policy-switch'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import type { Policy, PolicyToggleStatus } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { canTogglePolicyOnList } from '@/libs/policies/library'

const CLOSE_AFTER = 80

/**
 * The phone's card menu: a bottom sheet with the policy's name and status, then its actions.
 * Drag the grab handle down to dismiss; Escape and Cancel work as everywhere else.
 */
export function PolicyActionsSheet({
  policy,
  canEdit,
  canDelete,
  canToggle = false,
  offline = false,
  pendingStatus,
  now,
  onOpenChange,
  onPreview,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleStatus,
}: {
  policy: Policy | null
  canEdit: boolean
  canDelete: boolean
  canToggle?: boolean
  offline?: boolean
  pendingStatus?: PolicyToggleStatus
  now: Date
  onOpenChange: (open: boolean) => void
  onPreview?: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  onDuplicate?: (policy: Policy) => void
  onDelete: (policy: Policy) => void
  onToggleStatus?: (policy: Policy, next: PolicyToggleStatus) => void
}) {
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const drag = useRef<{ surface: HTMLElement; startY: number; distance: number; controller: AbortController } | null>(null)
  const switchingToPreviewRef = useRef(false)
  useEffect(() => () => drag.current?.controller.abort(), [])
  useEffect(() => {
    if (policy) switchingToPreviewRef.current = false
  }, [policy])

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const surface = event.currentTarget.closest<HTMLElement>('[data-slot="sheet-content"]')
    if (!surface) return
    event.preventDefault()
    drag.current?.controller.abort()
    const controller = new AbortController()
    const state = { surface, startY: event.clientY, distance: 0, controller }
    drag.current = state
    surface.style.transition = 'none'
    document.addEventListener('pointermove', (move) => {
      state.distance = Math.max(0, move.clientY - state.startY)
      surface.style.transform = `translateY(${state.distance}px)`
    }, { signal: controller.signal })
    document.addEventListener('pointerup', endDrag, { signal: controller.signal })
    document.addEventListener('pointercancel', endDrag, { signal: controller.signal })
  }

  function endDrag() {
    const state = drag.current
    if (!state) return
    drag.current = null
    state.controller.abort()
    state.surface.style.transition = ''
    state.surface.style.transform = ''
    if (state.distance >= CLOSE_AFTER) onOpenChange(false)
  }

  return <Sheet open={Boolean(policy)} onOpenChange={onOpenChange}>
    <SheetContent
      side="bottom"
      showCloseButton={false}
      aria-describedby={undefined}
      className="policy-actions-sheet"
      finalFocus={() => (switchingToPreviewRef.current ? false : true)}
    >
      <div className="policy-actions-handle" data-slot="policy-sheet-handle" aria-hidden="true" onPointerDown={startDrag} />
      {policy && <>
        <SheetHeader className="policy-actions-head">
          <SheetTitle className="policy-actions-title">{formatPolicyDisplayName(policy.name)}</SheetTitle>
          <div className="policy-actions-meta">
            <PolicyStatusWord policy={policy} now={now} pendingStatus={pendingStatus} />
            {policy.labels.map((label) => <PolicyLabelDot label={label} key={label} />)}
          </div>
        </SheetHeader>
        <div className="policy-actions-rows">
          {onPreview && (
            <button
              type="button"
              className="policy-sheet-row"
              onClick={() => {
                switchingToPreviewRef.current = true
                onOpenChange(false)
                onPreview(policy)
              }}
            >
              <Eye aria-hidden="true" />
              <span>{t('policyComponents.actions.preview')}</span>
            </button>
          )}
          {canToggle && canTogglePolicyOnList(policy, now) && (
            <button
              type="button"
              className="policy-sheet-row"
              disabled={offline || Boolean(pendingStatus)}
              onClick={() => {
                const next: PolicyToggleStatus = policy.status === 'active' ? 'inactive' : 'active'
                onOpenChange(false)
                onToggleStatus?.(policy, next)
              }}
            >
              {policy.status === 'active' ? <PowerOff aria-hidden="true" /> : <Power aria-hidden="true" />}
              <span>{policy.status === 'active' ? t('policyComponents.actions.turnOff') : t('policyComponents.actions.turnOn')}</span>
              {offline && <span className="policy-sheet-row-hint">{t('policyComponents.offline')}</span>}
            </button>
          )}
          {canEdit && <button type="button" className="policy-sheet-row" onClick={() => { onOpenChange(false); onEdit(policy) }}><Pencil aria-hidden="true" />{t('policyComponents.actions.editPolicy')}</button>}
          {onDuplicate && <button type="button" className="policy-sheet-row" onClick={() => { onOpenChange(false); onDuplicate(policy) }}><CopyPlus aria-hidden="true" />{t('policyDetail.common.duplicateAsDraft')}</button>}
          {canDelete && <button type="button" className="policy-sheet-row is-danger" onClick={() => { onOpenChange(false); onDelete(policy) }}><Trash2 aria-hidden="true" />{t('policyComponents.actions.deletePolicy')}</button>}
        </div>
        <SheetFooter className="policy-actions-footer">
          <Button variant="outline" onClick={() => onOpenChange(false)}>{tCommon('actions.cancel')}</Button>
        </SheetFooter>
      </>}
    </SheetContent>
  </Sheet>
}
