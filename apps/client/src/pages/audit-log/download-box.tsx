import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ApiError } from '@/libs/api/client'
import { saveBlob } from '@/libs/api/download'
import { activeFilters, apiQuery, type AuditFilters } from '@/libs/audit-log/filters'
import { auditKey, useAuditCount } from '@/libs/audit-log/hooks'
import { auditRepository } from '@/libs/audit-log/index'
import { formatCount } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import './audit-log.css'

type Props = {
  workspaceId: string
  userId: string
  filters: AuditFilters
  personName: string
  disabled: boolean
  onChangeFilters: () => void
}

export function DownloadBox({ disabled, onChangeFilters, ...props }: Props) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  const isPhone = useIsMobile()
  const trigger = <Button className="audit-action" disabled={disabled} />
  const label = <><Download aria-hidden="true" />{t('auditLog.download.button')}</>
  const change = () => { setOpen(false); onChangeFilters() }
  const content = (title: (text: string) => ReactNode) => <DownloadContent {...props} title={title} onDone={() => setOpen(false)} onChangeFilters={change} />

  if (isPhone) {
    return <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={trigger}>{label}</SheetTrigger>
      <SheetContent side="bottom" className="audit-sheet audit-download">
        {content((text) => <SheetTitle className="audit-download-title">{text}</SheetTitle>)}
      </SheetContent>
    </Sheet>
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={trigger}>{label}</PopoverTrigger>
    <PopoverContent align="end" sideOffset={6} className="audit-download">
      {content((text) => <PopoverTitle className="audit-download-title">{text}</PopoverTitle>)}
    </PopoverContent>
  </Popover>
}

function save(blob: Blob, name: string) {
  saveBlob(blob, name)
}

const failure = (error: Error, t: TFunction<'settings'>) => {
  if (error instanceof ApiError && error.status === 429) {
    const minutes = Math.max(1, Math.ceil((error.retryAfterSeconds ?? 60) / 60))
    return t(minutes === 1 ? 'auditLog.download.rateMinute' : 'auditLog.download.rateMinutes', { count: minutes })
  }
  if (error instanceof ApiError && error.status === 409) return t('auditLog.download.cutShort')
  return t('auditLog.download.prepareFailed')
}

/** Says what the file will hold before it is made. Mounted while the box is open, so it counts afresh each time. */
function DownloadContent({ workspaceId, userId, filters, personName, title, onDone, onChangeFilters }: Omit<Props, 'disabled'> & { title: (text: string) => ReactNode; onDone: () => void }) {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const count = useAuditCount({ workspaceId, userId, enabled: true }, filters)
  const download = useMutation({ mutationFn: () => auditRepository.download(workspaceId, apiQuery(filters, new Date())) })
  const tooMany = count.data?.over_limit || (download.error instanceof ApiError && download.error.status === 413)

  if (tooMany) {
    return <>
      {title(t('auditLog.download.tooManyTitle'))}
      <p>{t('auditLog.download.tooManyBodyOne')}</p>
      <p>{t('auditLog.download.tooManyBodyTwo')}</p>
      <Button type="button" className="audit-action audit-wide" onClick={onChangeFilters}>{t('auditLog.download.changeFilters')}</Button>
    </>
  }

  const search = filters.q.trim()
  const chosen = [...activeFilters(filters, personName, new Date()).map((item) => item.label), ...(search.length >= 2 ? [t('auditLog.download.searchSuffix', { search })] : [])]
  const counting = count.isPending
  const found = count.data?.count

  function start() {
    download.mutate(undefined, {
      onSuccess: (blob) => {
        const name = `zentra-audit-log-${new Date().toISOString().slice(0, 10)}.csv`
        save(blob, name)
        toast.success(t('auditLog.download.downloaded'), { description: name })
        onDone()
        // The download wrote an entry of its own.
        void queryClient.invalidateQueries({ queryKey: auditKey(workspaceId, userId) })
      },
    })
  }

  return <>
    {title(found === undefined ? t('auditLog.download.titleChoose') : t(found === 1 ? 'auditLog.download.titleOne' : 'auditLog.download.titleMany', { count: formatCount(found) }))}
    {counting && <p role="status">{t('auditLog.download.counting')}</p>}
    {count.isError && <p role="status">{t('auditLog.download.countError')}</p>}
    <p>{chosen.length
      ? t('auditLog.download.summaryFiltered', { filters: chosen.join(', ') })
      : t('auditLog.download.summaryAll')}</p>
    <p>{t('auditLog.download.recorded')}</p>
    {download.error && <p role="alert" className="audit-download-error">{failure(download.error, t)}</p>}
    <Button type="button" className="audit-action audit-wide" disabled={counting || download.isPending} focusableWhenDisabled={download.isPending} onClick={start}>
      {download.isPending ? t('auditLog.download.preparing') : download.error ? t('auditLog.download.tryAgain') : t('auditLog.download.downloadCsv')}
    </Button>
  </>
}
