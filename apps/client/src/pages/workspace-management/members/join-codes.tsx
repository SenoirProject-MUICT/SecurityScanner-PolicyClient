import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, ChevronDown, ChevronRight, Eye, EyeOff, KeyRound, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyButton } from '@/components/ui/copy-button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { compareText, formatMonthDayAutoYear, formatMonthDayAutoYearTime } from '@/libs/format'
import { useWorkspaceJoinCodes } from '@/libs/workspaces/hooks'
import type { WorkspaceJoinCode } from '@/libs/workspaces'


/** The toolbar button opens a desktop dialog or a bottom sheet on a phone. */
export function JoinCodes() {
  const { t } = useTranslation('settings')
  const expiryNames: Record<string, string> = { '1': t('workspace.joinCodes.expiry1'), '7': t('workspace.joinCodes.expiry7'), '30': t('workspace.joinCodes.expiry30') }
  const query = useWorkspaceJoinCodes()
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [expiresIn, setExpiresIn] = useState('7')
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [createdId, setCreatedId] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [actionError, setActionError] = useState('')
  const [revokeTarget, setRevokeTarget] = useState<WorkspaceJoinCode | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const createRef = useRef<HTMLButtonElement>(null)
  const revokeFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const codes = [...query.codes].sort((a, b) => compareText(b.createdAt, a.createdAt))
  const isActive = (code: WorkspaceJoinCode) => !code.revokedAt && Date.parse(code.expiresAt) > now
  const active = codes.filter(isActive)
  const inactive = codes.filter((code) => !isActive(code))
  const countLabel = query.isLoading ? '…' : query.error ? '' : active.length ? t('workspace.joinCodes.activeCount', { count: active.length }) : t('workspace.joinCodes.noneActive')

  const fail = (cause: unknown) => cause instanceof Error ? cause.message : t('workspace.joinCodes.pleaseTryAgain')

  function changeOpen(next: boolean) {
    // The revoke confirmation sits on top; the codes stay open until it is answered.
    if (!next && revokeTarget) return
    setOpen(next)
    setNow(Date.now())
    if (!next) { setCreatedId(''); setActionError(''); setShowInactive(false) }
  }

  async function create() {
    setCreating(true); setActionError('')
    try {
      const created = await query.create(Number(expiresIn))
      setNow(Date.now())
      setRevealed((current) => ({ ...current, [created.id]: created.code }))
      setCreatedId(created.id)
      listRef.current?.scrollTo({ top: 0 })
    } catch (cause) { setActionError(fail(cause)) }
    finally { setCreating(false) }
  }

  async function toggleReveal(code: WorkspaceJoinCode) {
    if (revealed[code.id]) {
      setRevealed((current) => { const next = { ...current }; delete next[code.id]; return next })
      return
    }
    setActionError('')
    try {
      const value = await query.reveal(code.id)
      setRevealed((current) => ({ ...current, [code.id]: value }))
    } catch (cause) { const detail = fail(cause); setActionError(detail); toast.error(t('workspace.joinCodes.revealFailed'), { description: detail }) }
  }

  async function revoke() {
    if (!revokeTarget) return
    setRevoking(true); setActionError('')
    try {
      await query.revoke(revokeTarget.id)
      setNow(Date.now())
      // The revoked row leaves the list, so focus moves to a control that is still there.
      revokeFocusRef.current = createRef.current
      toast.success(t('workspace.joinCodes.revoked'))
    } catch (cause) { setActionError(fail(cause)) }
    finally { setRevoking(false); setRevokeTarget(null) }
  }

  function row(code: WorkspaceJoinCode) {
    const value = revealed[code.id]
    const current = isActive(code)
    const isNew = code.id === createdId
    const isRevealing = query.isRevealing && query.revealingCodeId === code.id
    return <JoinCodeRow key={code.id} code={code} value={value} current={current} isNew={isNew} isRevealing={isRevealing}
      revoking={revoking} onToggleReveal={() => void toggleReveal(code)} onRevoke={(trigger) => {
        revokeFocusRef.current = trigger
        setRevokeTarget(code)
      }} />
  }

  const trigger = <Button variant="outline" className="team-codes-button"><KeyRound data-icon="inline-start" /> {t('workspace.joinCodes.title')} <span className="team-codes-count">{countLabel}</span>{isMobile && <ChevronDown data-icon="inline-end" />}</Button>
  const error = actionError || query.error

  const body = <>
    <div className="team-codes-list" ref={listRef}>
      {query.isLoading
        ? <p className="team-codes-empty" role="status">{t('workspace.joinCodes.loading')}</p>
        : <>
          {active.length > 0 ? <ul aria-label={t('workspace.joinCodes.activeList')}>{active.map(row)}</ul>
            : !query.error && <p className="team-codes-empty">{codes.length ? 'No active join codes.' : 'No join codes yet. Create one to let teammates join without an email invite.'}</p>}
          {inactive.length > 0 && <Collapsible open={showInactive} onOpenChange={setShowInactive}>
            <CollapsibleTrigger className="team-codes-toggle">{showInactive ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}{t(showInactive ? 'workspace.joinCodes.hideExpired' : 'workspace.joinCodes.showExpired', { count: inactive.length })}</CollapsibleTrigger>
            <CollapsibleContent><ul aria-label={t('workspace.joinCodes.expiredList')}>{inactive.map(row)}</ul></CollapsibleContent>
          </Collapsible>}
        </>}
    </div>
    {error && <Alert variant="destructive" className="team-codes-error"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    <div className="team-codes-create">
      <span aria-hidden="true">{isMobile ? t('workspace.joinCodes.expiresAfterMobile') : t('workspace.joinCodes.expiresAfter')}</span>
      <Select items={expiryNames} value={expiresIn} onValueChange={(value) => { if (value) setExpiresIn(value as string) }}>
        <SelectTrigger aria-label={t('workspace.joinCodes.expiresAria')} className="team-expiry"><SelectValue /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false} side="top">{Object.entries(expiryNames).map(([value, name]) => <SelectItem key={value} value={value}>{name}</SelectItem>)}</SelectContent>
      </Select>
      <Button size="page" ref={createRef} className="primary-action" focusableWhenDisabled disabled={creating} onClick={() => void create()}>{creating ? t('workspace.joinCodes.creating') : <><Plus data-icon="inline-start" /> {t('workspace.joinCodes.create')}</>}</Button>
    </div>
    {/* Keep the confirmation inside the dialog or sheet so Base UI can manage the modal stack. */}
    <AlertDialog open={Boolean(revokeTarget)} onOpenChange={(next) => { if (!next && !revoking) setRevokeTarget(null) }}>
      <AlertDialogContent finalFocus={() => revokeFocusRef.current ?? true}>
        <AlertDialogHeader><AlertDialogTitle>{t('workspace.joinCodes.revokeTitle')}</AlertDialogTitle><AlertDialogDescription>{t('workspace.joinCodes.revokeDescription')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={revoking}>{t('workspace.joinCodes.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={revoking} onClick={(event) => { event.preventDefault(); void revoke() }}>{revoking ? t('workspace.joinCodes.revoking') : t('workspace.joinCodes.revokeCode')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>

  if (isMobile) return <Sheet open={open} onOpenChange={changeOpen}>
    <SheetTrigger render={trigger} />
    <SheetContent side="bottom" className="team-codes-sheet">
      <div className="team-codes-head"><SheetTitle>{t('workspace.joinCodes.title')}</SheetTitle><SheetDescription>{t('workspace.joinCodes.summary')}</SheetDescription></div>
      {body}
    </SheetContent>
  </Sheet>

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger render={trigger} />
    <DialogContent className="team-codes-dialog" initialFocus={titleRef}>
      <div className="team-codes-head"><DialogTitle ref={titleRef} tabIndex={-1}>{t('workspace.joinCodes.title')}</DialogTitle><DialogDescription>{t('workspace.joinCodes.summary')}</DialogDescription></div>
      {body}
    </DialogContent>
  </Dialog>
}

function dateTime(value: string, withTime = true) {
  return withTime ? formatMonthDayAutoYearTime(value) : formatMonthDayAutoYear(value)
}

function JoinCodeRow({ code, value, current, isNew, isRevealing, revoking, onToggleReveal, onRevoke }: {
  code: WorkspaceJoinCode
  value?: string
  current: boolean
  isNew: boolean
  isRevealing: boolean
  revoking: boolean
  onToggleReveal: () => void
  onRevoke: (trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation('settings')
  const codeText = useRef<HTMLElement>(null)
  return <li className={`team-code${isNew ? ' is-new' : ''}`}>
    <div className="team-code-line">
      {value ? <code ref={codeText} className="select-text">{value}</code> : code.codeAvailable ? <code className="is-hidden">•••• •••• ••••</code> : <span className="team-code-note">{t('workspace.joinCodes.cantShow')}</span>}
      {isNew && <Badge variant="outline" className="team-status is-new">{t('workspace.joinCodes.new')}</Badge>}
      {!current && <Badge variant="outline" className="team-status is-disabled">{code.revokedAt ? t('workspace.joinCodes.revokedBadge') : t('workspace.joinCodes.expiredBadge')}</Badge>}
    </div>
    <div className="team-code-actions flex-wrap">
      <span className="team-code-note">{code.revokedAt ? t('workspace.joinCodes.revokedAt', { date: dateTime(code.revokedAt, false) }) : t(current ? 'workspace.joinCodes.expiresAt' : 'workspace.joinCodes.expiredAt', { date: dateTime(code.expiresAt) })}</span>
      <Button size="icon-sm" variant="ghost" aria-label={value ? t('workspace.joinCodes.hideAria') : t('workspace.joinCodes.revealAria')} title={code.codeAvailable ? (value ? t('workspace.joinCodes.hideTip') : t('workspace.joinCodes.revealTip')) : t('workspace.joinCodes.cannotRecover')} focusableWhenDisabled disabled={!code.codeAvailable || isRevealing} onClick={onToggleReveal}>{value ? <EyeOff /> : <Eye />}</Button>
      {value && <CopyButton
        key={isNew ? 'new' : 'copy'}
        autoFocus={isNew}
        size={isNew ? 'sm' : 'icon-sm'}
        variant={isNew ? 'default' : 'ghost'}
        className={isNew ? 'primary-action' : undefined}
        content={value}
        aria-label={isNew ? undefined : t('workspace.joinCodes.copyAria')}
        title={t('workspace.joinCodes.copyTitle')}
        onCopyChange={(copied) => { if (copied) toast.success(t('workspace.joinCodes.copied')) }}
        selectTarget={codeText}
        selectionLabel={t('workspace.joinCodes.selectionLabel')}
        hintClassName="basis-full text-xs text-muted-foreground"
      >{isNew ? t('workspace.joinCodes.copyCode') : undefined}</CopyButton>}
      {current && <Button size="sm" variant="outline" className="workspace-danger-button" disabled={revoking} onClick={(event) => onRevoke(event.currentTarget)}>{t('workspace.joinCodes.revoke')}</Button>}
    </div>
  </li>
}
