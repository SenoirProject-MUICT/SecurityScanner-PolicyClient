import { useEffect, useRef } from 'react'
import { Pencil, Power, PowerOff, Trash2 } from 'lucide-react'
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
  onEdit,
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
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
  onToggleStatus?: (policy: Policy, next: PolicyToggleStatus) => void
}) {
  const drag = useRef<{ surface: HTMLElement; startY: number; distance: number; controller: AbortController } | null>(null)
  useEffect(() => () => drag.current?.controller.abort(), [])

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
    <SheetContent side="bottom" showCloseButton={false} aria-describedby={undefined} className="policy-actions-sheet">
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
              <span>{policy.status === 'active' ? 'Turn off' : 'Turn on'}</span>
              {offline && <span className="policy-sheet-row-hint">You’re offline</span>}
            </button>
          )}
          {canEdit && <button type="button" className="policy-sheet-row" onClick={() => { onOpenChange(false); onEdit(policy) }}><Pencil aria-hidden="true" />Edit policy</button>}
          {canDelete && <button type="button" className="policy-sheet-row is-danger" onClick={() => { onOpenChange(false); onDelete(policy) }}><Trash2 aria-hidden="true" />Delete policy</button>}
        </div>
        <SheetFooter className="policy-actions-footer">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
        </SheetFooter>
      </>}
    </SheetContent>
  </Sheet>
}
