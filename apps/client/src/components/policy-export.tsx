import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, Ellipsis } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { saveBlob } from '@/libs/api/download'
import { formatCount } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { exportPolicies, toDateKey } from '@/libs/policies'
import {
  classifyExportError,
  exportDoneMessage,
  POLICY_EXPORT_MAX_POLICIES,
  type ExportFailure,
} from '@/libs/policies/export'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'

export type PolicyExportProps = {
  workspaceId: string
  /** Number of policies that would be exported right now. */
  count: number
  /** Omit to export every policy in the workspace; pass IDs when filtered or selected. */
  policyIds?: string[]
  /** Human-readable descriptions of active filters (e.g. `['On', 'Operations']`). Empty when exporting all. */
  filterLabels?: string[]
  /** Opens the filter sheet when the user chooses "Change filters". */
  onChangeFilters?: () => void
  /** Custom button label/variant override for Select mode reuse. */
  label?: string
  /** Disables the button when no policies match the current filters/tab. */
  disabled?: boolean
  /** Tooltip/hint shown when `disabled` is true. */
  disabledTooltip?: string
  /** Extra menu entries shown inside the phone "More policy actions" menu (e.g. Select mode). */
  extraMenuItems?: ReactNode
}

/**
 * Header Export button + desktop popover, or phone "More policy actions" (`···`) menu + bottom sheet.
 * Designed so Select mode can add its item via `extraMenuItems` and reuse `PolicyExportContent` with picked `policyIds`.
 */
export function PolicyExport({
  workspaceId,
  count,
  policyIds,
  filterLabels = [],
  onChangeFilters,
  label,
  disabled = false,
  disabledTooltip,
  extraMenuItems,
}: PolicyExportProps) {
  const { t } = useTranslation('policies')
  const shownLabel = label ?? t('policyExport.button')
  const shownTooltip = disabledTooltip ?? t('policyExport.noPolicies')
  const [open, setOpen] = useState(false)
  const [openCycle, setOpenCycle] = useState(0)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const isPhone = useIsMobile()

  function handleOpenChange(next: boolean) {
    if (next) setOpenCycle((cycle) => cycle + 1)
    setOpen(next)
  }

  const handleChangeFilters = onChangeFilters
    ? () => {
        setOpen(false)
        onChangeFilters()
      }
    : undefined

  const renderContent = (title: (text: string) => ReactNode) => (
    <PolicyExportContent
      key={openCycle}
      workspaceId={workspaceId}
      count={count}
      policyIds={policyIds}
      filterLabels={filterLabels}
      title={title}
      onDone={() => setOpen(false)}
      onChangeFilters={handleChangeFilters}
    />
  )

  if (isPhone) {
    return (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                ref={moreButtonRef}
                type="button"
                variant="ghost"
                size="icon"
                className="library-more-actions"
                aria-label={t('policyExport.moreActions')}
                title={t('policyExport.moreActions')}
              />
            }
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="policy-more-menu">
            {extraMenuItems}
            <DropdownMenuItem
              disabled={disabled}
              className={disabled ? 'policy-more-item-disabled' : undefined}
              onClick={() => {
                if (!disabled) handleOpenChange(true)
              }}
            >
              <Download aria-hidden="true" />
              <span className="policy-more-item-text">
                <span>{shownLabel}</span>
                {disabled && <span className="policy-more-item-hint">{shownTooltip}</span>}
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Sheet open={open} onOpenChange={handleOpenChange}>
          <SheetContent
            side="bottom"
            className="policy-export-box policy-export-sheet"
            finalFocus={() => moreButtonRef.current}
          >
            <div className="policy-export-grab" aria-hidden="true" data-sheet-grab="" />
            {renderContent((text) => <SheetTitle className="policy-export-title">{text}</SheetTitle>)}
          </SheetContent>
        </Sheet>
      </>
    )
  }

  const buttonContent = (
    <>
      <Download aria-hidden="true" />
      {shownLabel}
    </>
  )

  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className="policy-export-disabled-wrap"
              tabIndex={0}
              aria-label={t('policyExport.cantExportAria', { reason: shownTooltip })}
            />
          }
        >
          <Button
            type="button"
            variant="outline"
            size="page"
            className="library-export"
            aria-label={shownLabel}
            disabled
          >
            {buttonContent}
          </Button>
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="bottom" align="end">{shownTooltip}</TooltipContent>
      </Tooltip>
    )
  }

  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="page"
      className="library-export"
      aria-label={shownLabel}
    />
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger render={trigger}>{buttonContent}</PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="policy-export-box">
        {renderContent((text) => <PopoverTitle className="policy-export-title">{text}</PopoverTitle>)}
      </PopoverContent>
    </Popover>
  )
}

export type PolicyExportContentProps = {
  workspaceId: string
  count: number
  policyIds?: string[]
  filterLabels?: string[]
  title: (text: string) => ReactNode
  onDone: () => void
  onChangeFilters?: () => void
}

/** Mounted only while the popover/sheet is open, so each opening starts with a clean state. */
export function PolicyExportContent({
  workspaceId,
  count,
  policyIds,
  filterLabels = [],
  title,
  onDone,
  onChangeFilters,
}: PolicyExportContentProps) {
  const { t } = useTranslation('policies')
  const queryClient = useQueryClient()
  const abortRef = useRef<AbortController | null>(null)
  const [failure, setFailure] = useState<ExportFailure | null>(null)

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const exportMutation = useMutation({
    mutationFn: async () => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      return exportPolicies(
        workspaceId,
        {
          ...(policyIds !== undefined ? { policyIds } : {}),
          localDate: toDateKey(new Date()),
        },
        controller.signal,
      )
    },
    onSuccess: (file) => {
      saveBlob(file.blob, file.filename)
      toast.success(exportDoneMessage(file.count, file.missing), { description: file.filename })
      void queryClient.invalidateQueries({ queryKey: ['audit-log'] })
      onDone()
    },
    onError: (error) => {
      if (abortRef.current?.signal.aborted) return
      const classified = classifyExportError(error)
      setFailure(classified)
      if (classified.kind === 'forbidden') {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all() })
      }
    },
  })

  // Client-side pre-check avoids an unnecessary request when more than 500 policies match.
  const limitFailure: ExportFailure | null =
    failure?.kind === 'too_many_policies' || failure?.kind === 'too_many_history'
      ? failure
      : count > POLICY_EXPORT_MAX_POLICIES
        ? {
            kind: 'too_many_policies',
            title: t('export.err.tooManyTitle'),
            detail: t('export.err.tooManyDetailMatch', { n: formatCount(count), max: POLICY_EXPORT_MAX_POLICIES }),
            hint: t('export.err.tooManyHint'),
          }
        : null

  if (limitFailure && (limitFailure.kind === 'too_many_policies' || limitFailure.kind === 'too_many_history')) {
    return (
      <>
        {title(limitFailure.title)}
        <p>{limitFailure.detail}</p>
        <p>{limitFailure.hint}</p>
        {onChangeFilters && (
          <Button type="button" className="primary-action policy-export-wide" onClick={onChangeFilters}>
            {t('policyExport.changeFilters')}
          </Button>
        )}
      </>
    )
  }

  const inlineFailure =
    failure && failure.kind !== 'too_many_policies' && failure.kind !== 'too_many_history'
      ? failure
      : null
  const busy = exportMutation.isPending
  const blocked = inlineFailure?.kind === 'rate_limited' || inlineFailure?.kind === 'forbidden'
  const heading = count === 1 ? t('policyExport.headingOne') : t('policyExport.headingMany', { n: formatCount(count) })
  const scopeText =
    filterLabels.length > 0
      ? t('policyExport.scopeFiltered', { filters: filterLabels.join(', ') })
      : t('policyExport.scopeAll')
  const actionLabel = busy
    ? t('policyExport.preparing')
    : inlineFailure && !blocked
      ? t('policyExport.tryAgain')
      : t('policyExport.submit')

  function start() {
    if (busy || blocked) return
    setFailure(null)
    exportMutation.mutate()
  }

  return (
    <>
      {title(heading)}
      <p>{scopeText}</p>
      <p>{t('policyExport.privacyNote')}</p>
      {inlineFailure && (
        <p role="alert" className="policy-export-error">
          {inlineFailure.message}
        </p>
      )}
      <Button
        type="button"
        className="primary-action policy-export-wide"
        disabled={busy || blocked}
        focusableWhenDisabled={busy}
        onClick={start}
      >
        {actionLabel}
      </Button>
    </>
  )
}
