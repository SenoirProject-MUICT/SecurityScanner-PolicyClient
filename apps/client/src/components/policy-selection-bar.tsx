import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Download, Power, PowerOff, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PolicyExportContent } from '@/components/policy-export'
import {
  bulkBusyLabel,
  POLICY_BULK_MAX,
  type PolicyBulkAction,
} from '@/libs/policies/bulk'

export type PolicySelectionBarProps = {
  workspaceId: string
  isMobile: boolean
  totalCount: number
  selectedIds: string[]
  allSelected: boolean
  canToggle: boolean
  canExport: boolean
  canDelete: boolean
  offline: boolean
  busyAction: PolicyBulkAction | null
  onToggleSelectAll: () => void
  onCancel: () => void
  onRequestAction: (action: PolicyBulkAction) => void
  /** Called right after Export finishes downloading a file for the picked policies. */
  onExportDone?: () => void
}

/**
 * Selection controls for bulk policy actions.
 * - Desktop: toolbar replacing search/filters above the list.
 * - Phone: fixed bottom dock with an Actions bottom sheet.
 * Export reuses `PolicyExportContent` from #334 directly with the picked `policyIds`.
 */
export function PolicySelectionBar({
  workspaceId,
  isMobile,
  totalCount,
  selectedIds,
  allSelected,
  canToggle,
  canExport,
  canDelete,
  offline,
  busyAction,
  onToggleSelectAll,
  onCancel,
  onRequestAction,
  onExportDone,
}: PolicySelectionBarProps) {
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const [actionsSheetOpen, setActionsSheetOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportCycle, setExportCycle] = useState(0)
  const actionsButtonRef = useRef<HTMLButtonElement>(null)
  const switchingToExportRef = useRef(false)

  const count = selectedIds.length
  const busy = busyAction !== null
  const overBulkLimit = count > POLICY_BULK_MAX
  const mutateDisabled = count === 0 || busy || offline || overBulkLimit
  const exportDisabled = count === 0 || busy || !workspaceId
  const countLabel = busyAction ? bulkBusyLabel(busyAction, count) : t('selection.count', { n: count })
  const selectAllLabel = allSelected
    ? t('selection.clear')
    : isMobile
      ? t('selection.selectAll')
      : t('selection.selectAllCount', { n: totalCount })

  function openExport() {
    if (exportDisabled) return
    setExportCycle((cycle) => cycle + 1)
    setExportOpen(true)
  }

  function handleExportDone() {
    switchingToExportRef.current = false
    setExportOpen(false)
    onExportDone?.()
  }

  const exportContent = (title: (text: string) => React.ReactNode) => (
    <PolicyExportContent
      key={exportCycle}
      workspaceId={workspaceId}
      count={count}
      policyIds={selectedIds}
      title={title}
      onDone={handleExportDone}
    />
  )

  if (isMobile) {
    const dock = (
      <section className="sel-dock" aria-label={t('selection.aria')}>
        <span className="sel-count">
          <ButtonSpinner active={busy} className="sel-spin" />
          {countLabel}
        </span>
        {!busy && (
          <button type="button" className="sel-link" onClick={onToggleSelectAll}>
            {selectAllLabel}
          </button>
        )}
        <Button
          ref={actionsButtonRef}
          type="button"
          className="primary-action"
          disabled={count === 0 || busy}
          onClick={() => setActionsSheetOpen(true)}
        >
          {t('selection.actions')}
        </Button>
      </section>
    )
    return (
      <>
        {typeof document !== 'undefined' ? createPortal(dock, document.body) : dock}

        <Sheet open={actionsSheetOpen} onOpenChange={setActionsSheetOpen}>
          <SheetContent
            side="bottom"
            showCloseButton={false}
            aria-describedby={undefined}
            className="policy-actions-sheet"
            finalFocus={() => (switchingToExportRef.current ? false : actionsButtonRef.current)}
          >
            <div className="policy-actions-handle" aria-hidden="true" data-sheet-grab="" />
            <SheetHeader className="policy-actions-head">
              <SheetTitle className="policy-actions-title">
                {t(count === 1 ? 'selection.selectedOne' : 'selection.selectedMany', { n: count })}
              </SheetTitle>
              {overBulkLimit && (
                <p className="sel-limit-note" role="status">{t('bulk.validation.limit')}</p>
              )}
            </SheetHeader>
            <div className="policy-actions-rows">
              {canToggle && (
                <>
                  <button
                    type="button"
                    className="policy-sheet-row"
                    disabled={mutateDisabled}
                    onClick={() => {
                      setActionsSheetOpen(false)
                      onRequestAction('activate')
                    }}
                  >
                    <Power aria-hidden="true" />
                    <span>{t('policyComponents.actions.turnOn')}</span>
                    {offline && <span className="policy-sheet-row-hint">{t('policyComponents.offline')}</span>}
                  </button>
                  <button
                    type="button"
                    className="policy-sheet-row"
                    disabled={mutateDisabled}
                    onClick={() => {
                      setActionsSheetOpen(false)
                      onRequestAction('deactivate')
                    }}
                  >
                    <PowerOff aria-hidden="true" />
                    <span>{t('policyComponents.actions.turnOff')}</span>
                    {offline && <span className="policy-sheet-row-hint">{t('policyComponents.offline')}</span>}
                  </button>
                </>
              )}
              {canExport && (
                <button
                  type="button"
                  className="policy-sheet-row"
                  disabled={exportDisabled}
                  onClick={() => {
                    switchingToExportRef.current = true
                    setActionsSheetOpen(false)
                    openExport()
                  }}
                >
                  <Download aria-hidden="true" />
                  <span>{t('selection.export')}</span>
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  className="policy-sheet-row is-danger"
                  disabled={mutateDisabled}
                  onClick={() => {
                    setActionsSheetOpen(false)
                    onRequestAction('delete')
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  <span>{t('selection.delete')}</span>
                  {offline && <span className="policy-sheet-row-hint">{t('policyComponents.offline')}</span>}
                </button>
              )}
            </div>
            <SheetFooter className="policy-actions-footer">
              <Button variant="outline" onClick={() => setActionsSheetOpen(false)}>
                {tCommon('actions.cancel')}
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>

        <Sheet
          open={exportOpen}
          onOpenChange={(next) => {
            if (!next) switchingToExportRef.current = false
            setExportOpen(next)
          }}
        >
          <SheetContent
            side="bottom"
            className="policy-export-box policy-export-sheet"
            finalFocus={() => actionsButtonRef.current}
          >
            <div className="policy-export-grab" aria-hidden="true" data-sheet-grab="" />
            {exportContent((text) => <SheetTitle className="policy-export-title">{text}</SheetTitle>)}
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <div className="sel-bar-wrap">
      <div className="sel-bar" role="toolbar" aria-label={t('selection.aria')}>
        <span className="sel-count">
          <ButtonSpinner active={busy} className="sel-spin" />
          {countLabel}
        </span>
        {!busy && (
          <button type="button" className="sel-link sel-all" onClick={onToggleSelectAll}>
            {selectAllLabel}
          </button>
        )}
        {canToggle && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mutateDisabled}
              onClick={() => onRequestAction('activate')}
            >
              <Power aria-hidden="true" />
              {t('policyComponents.actions.turnOn')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mutateDisabled}
              onClick={() => onRequestAction('deactivate')}
            >
              <PowerOff aria-hidden="true" />
              {t('policyComponents.actions.turnOff')}
            </Button>
          </>
        )}
        {canExport && (
          <Popover
            open={exportOpen}
            onOpenChange={(next) => {
              if (next) setExportCycle((cycle) => cycle + 1)
              setExportOpen(next)
            }}
          >
            <PopoverTrigger
              render={
                <Button type="button" variant="outline" size="sm" disabled={exportDisabled} />
              }
            >
              <Download aria-hidden="true" />
              {t('selection.export')}
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={6} className="policy-export-box">
              {exportContent((text) => <PopoverTitle className="policy-export-title">{text}</PopoverTitle>)}
            </PopoverContent>
          </Popover>
        )}
        {canDelete && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="sel-delete"
            disabled={mutateDisabled}
            onClick={() => onRequestAction('delete')}
          >
            <Trash2 aria-hidden="true" />
            {t('selection.delete')}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          {tCommon('actions.cancel')}
        </Button>
      </div>
      {overBulkLimit && !busy && (
        <p className="sel-limit-note" role="status">{t('bulk.validation.limit')}</p>
      )}
    </div>
  )
}
