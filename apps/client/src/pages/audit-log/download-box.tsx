import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ApiError } from '@/libs/api/client'
import { activeFilters, apiQuery, type AuditFilters } from '@/libs/audit-log/filters'
import { auditKey, useAuditCount } from '@/libs/audit-log/hooks'
import { auditRepository } from '@/libs/audit-log/index'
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
  const [open, setOpen] = useState(false)
  const isPhone = useIsMobile()
  const trigger = <Button className="audit-action" disabled={disabled} />
  const label = <><Download aria-hidden="true" />Download</>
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
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const failure = (error: Error) => {
  if (error instanceof ApiError && error.status === 429) {
    const minutes = Math.max(1, Math.ceil((error.retryAfterSeconds ?? 60) / 60))
    return `You can download again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
  }
  if (error instanceof ApiError && error.status === 409) return 'The audit log download was cut short. Try again.'
  return 'The file couldn’t be prepared. Nothing was downloaded.'
}

/** Says what the file will hold before it is made. Mounted while the box is open, so it counts afresh each time. */
function DownloadContent({ workspaceId, userId, filters, personName, title, onDone, onChangeFilters }: Omit<Props, 'disabled'> & { title: (text: string) => ReactNode; onDone: () => void }) {
  const queryClient = useQueryClient()
  const count = useAuditCount({ workspaceId, userId, enabled: true }, filters)
  const download = useMutation({ mutationFn: () => auditRepository.download(workspaceId, apiQuery(filters, new Date())) })
  const tooMany = count.data?.over_limit || (download.error instanceof ApiError && download.error.status === 413)

  if (tooMany) {
    return <>
      {title('Too many entries for one file')}
      <p>More than 50,000 entries match. One file holds up to 50,000.</p>
      <p>Choose a shorter time range or add a filter.</p>
      <Button type="button" className="audit-action audit-wide" onClick={onChangeFilters}>Change filters</Button>
    </>
  }

  const search = filters.q.trim()
  const chosen = [...activeFilters(filters, personName, new Date()).map((item) => item.label), ...(search.length >= 2 ? [`name contains “${search}”`] : [])]
  const counting = count.isPending
  const found = count.data?.count

  function start() {
    download.mutate(undefined, {
      onSuccess: (blob) => {
        const name = `zentra-audit-log-${new Date().toISOString().slice(0, 10)}.csv`
        save(blob, name)
        toast.success('Audit log downloaded', { description: name })
        onDone()
        // The download wrote an entry of its own.
        void queryClient.invalidateQueries({ queryKey: auditKey(workspaceId, userId) })
      },
    })
  }

  return <>
    {title(found === undefined ? 'Download these entries' : `Download ${found.toLocaleString('en-US')} ${found === 1 ? 'entry' : 'entries'}`)}
    {counting && <p role="status">Counting entries…</p>}
    {count.isError && <p role="status">Couldn’t count the entries</p>}
    <p>{chosen.length
      ? `A CSV file of every entry that matches: ${chosen.join(', ')}. Older entries that are not on screen are included.`
      : 'A CSV file of every entry in this log. Older entries that are not on screen are included.'}</p>
    <p>Downloads made in Zentra are recorded.</p>
    {download.error && <p role="alert" className="audit-download-error">{failure(download.error)}</p>}
    <Button type="button" className="audit-action audit-wide" disabled={counting || download.isPending} focusableWhenDisabled={download.isPending} onClick={start}>
      {download.isPending ? 'Preparing…' : download.error ? 'Try again' : 'Download CSV'}
    </Button>
  </>
}
