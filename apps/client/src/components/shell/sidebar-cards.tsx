import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { ArrowUpCircle, TriangleAlert, LoaderCircle, LockOpen } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { isUnencryptedPage } from '@/libs/platform/connection'
import { usePlatformRole } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Charter } from '@/components/shell/charter'
import { focusProfile, setupRailLabel, updateRowLabel } from '@/components/shell/card-labels'
import { SetupCard, SetupRow, type SetupCardModel } from '@/components/shell/setup-card'
import { UpdateCard, UpdateRow } from '@/components/shell/update-card'
import type { FooterLayout } from '@/components/shell/shell-footer'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { displayWorkspaceName } from '@/libs/workspaces'
import { untilLabel } from '@/libs/shell-cards/snooze'
import { countFinishedSession, dismissFinished, useFinishedGuide, useSetupGuideRecord, useSetupProgress, type SetupStage } from '@/libs/shell-cards/use-setup-guide'
import { useUpdateCard, type UpdateCardKind } from '@/libs/shell-cards/use-update-card'
import { useOpenSettings } from '@/components/shell/open-settings'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

type Which = 'update' | 'setup'
type Note = { text: string; undo: () => void }
type UpdateModel = ReturnType<typeof useUpdateCard> & { kind: UpdateCardKind }

const SHORT_WINDOW = '(max-height: 719px)'

function useShortWindow() {
  const [short, setShort] = useState(() => window.matchMedia(SHORT_WINDOW).matches)
  useEffect(() => {
    const query = window.matchMedia(SHORT_WINDOW)
    const update = () => setShort(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return short
}

/**
 * The new-version card and the setup guide, above the profile. New version on top, setup nearest
 * the profile. One is open at a time; the other folds to a row. In the collapsed rail each is a
 * marker that opens its card beside it.
 */
export function SidebarCards({ layout, onCloseDrawer }: { layout: FooterLayout; onCloseDrawer?: () => void }) {
  const setup = useSetupGuideRecord()
  const update = useUpdateCard()
  const [note, setNote] = useState<Note | null>(null)
  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [note])

  const common = { layout, onCloseDrawer, note, setNote, update: update.kind ? update as UpdateModel : null }
  const body = setup.visible ? <WithSetup {...common} /> : <Cards {...common} setup={null} setupActions={null} />
  return <>
    {body}
    {isUnencryptedPage() && <OwnerConnectionCard layout={layout} onCloseDrawer={onCloseDrawer} />}
    <div className="sr-only" role="status">{note?.text}</div>
  </>
}

type SetupActions = { hide: (days: 2 | 7 | 0) => void; done: () => void }
type CardsProps = {
  layout: FooterLayout
  onCloseDrawer?: () => void
  note: Note | null
  setNote: (note: Note | null) => void
  update: UpdateModel | null
  setup: SetupCardModel | null
  setupActions: SetupActions | null
}

/** Reads where setup stands, which asks the server. Only mounted while the guide is switched on. */
function WithSetup(props: Omit<CardsProps, 'setup' | 'setupActions'>) {
  const { t } = useTranslation()
  const guide = useSetupGuideRecord()
  const progress = useSetupProgress()
  const { userId, workspaceId, stage, loading, failed, wasShown, remember } = progress
  const finished = useFinishedGuide(userId, workspaceId)

  useEffect(() => {
    if (loading || failed || !userId) return
    if (stage !== 'done') { remember(true); return }
    // Only a guide that was showing on the last visit gets its send-off.
    if (wasShown || finished) { countFinishedSession(userId, workspaceId); remember(false) }
  }, [loading, failed, stage, wasShown, finished, userId, workspaceId, remember])

  const model: SetupCardModel | null = failed ? null
    : loading ? (wasShown ? { kind: 'loading' } : null)
    : stage === 'done' ? (finished && !finished.gone ? { kind: 'done', play: finished.count <= 1 } : null)
    : { kind: 'step', stage, detail: progress.team.detail, done: stage === 'team' ? 2 : progress.team.done ? 2 : 1 }

  const actions: SetupActions = {
    hide: (days) => {
      if (days === 0) { guide.turnOff(); props.setNote({ text: t('shellCards.setup.hiddenNote'), undo: guide.turnOn }) }
      else {
        const next = guide.snooze(days)
        props.setNote({ text: t('shellCards.setup.hiddenUntil', { date: untilLabel(next.state === 'snoozed' ? next.until : Date.now(), Date.now()) }), undo: guide.turnOn })
      }
      focusProfile()
    },
    done: () => { if (userId) dismissFinished(userId, workspaceId); focusProfile() },
  }
  return <Cards {...props} setup={model} setupActions={actions} />
}

function Cards({ layout, onCloseDrawer, note, setNote, update, setup, setupActions }: CardsProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { workspaces } = useWorkspaces()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const showDialog = useUpdateUiStore((state) => state.show)
  const openSettings = useOpenSettings()
  const short = useShortWindow()
  const [picked, setPicked] = useState<Which | null>(null)
  const workspace = workspaces.find((item) => item.id === workspaceId)
  const name = workspace ? displayWorkspaceName(workspace.name) : t('shell.yourWorkspaceLower')

  const hasUpdate = Boolean(update)
  const hasSetup = Boolean(setup)
  // The full setup page is already on screen in an empty workspace's Overview, so the card steps aside.
  const onSetupPage = setup?.kind === 'step' && setup.stage === 'policy' && pathname.replace(/\/$/, '') === `/${workspaceId}`
  // An update that is running or has failed has to be seen, so it takes the room.
  const urgent = update?.kind === 'running' || update?.kind === 'failed' || update?.kind === 'rollback'
  const preferred: Which | null = urgent ? 'update'
    : hasSetup && !onSetupPage ? 'setup'
    : hasUpdate ? 'update'
    : null
  const both = hasUpdate && hasSetup
  const pickedStillThere = picked === 'update' ? hasUpdate : picked === 'setup' ? hasSetup : false
  const open: Which | null = urgent ? 'update'
    : both ? (pickedStillThere ? picked : short ? null : preferred)
    : hasSetup ? (picked === 'setup' || !onSetupPage ? 'setup' : null)
    : hasUpdate ? 'update'
    : null

  function go(path: string) {
    onCloseDrawer?.()
    navigate(withWorkspaceId(path, workspaceId))
  }
  function setupAction(action: SetupStage | 'example' | 'github') {
    if (action === 'policy') go('/policies?new=1')
    else if (action === 'team') go('/workspace-management?section=members')
    // The starter choices are on the Overview's setup page; ask it to open them.
    else if (action === 'example') go('/?examples=1')
    else if (action === 'github') go('/repositories')
  }
  const openDialog = () => { onCloseDrawer?.(); showDialog('update') }
  // A failed update's message and log live in Administration > App update, not in the install dialog.
  const openDetails = () => { onCloseDrawer?.(); openSettings('admin-update', document.querySelector<HTMLElement>('.shell-profile-trigger')) }
  const hideUpdate = (hide: () => void, text: string) => { hide(); setNote({ text, undo: () => update?.undo() }); focusProfile() }

  if (!hasUpdate && !hasSetup && !note) return null

  const setupCard = (bare = false) => setup && setupActions && <SetupCard model={setup} workspaceName={name} bare={bare} onAction={setupAction} onHide={setupActions.hide} onDone={setupActions.done} />
  const updateCard = (bare = false) => update && <UpdateCard model={update} bare={bare} onOpenDialog={update.kind === 'failed' || update.kind === 'rollback' ? openDetails : openDialog}
    onRemind={() => hideUpdate(update.remindTomorrow, t('shellCards.update.hiddenUntilTomorrow'))}
    onSkip={() => hideUpdate(update.skip, t('shellCards.update.skipped', { version: update.version }))} />

  if (layout === 'rail') return <div className="shell-cards is-rail">
    {update && <RailMarker label={updateRowLabel(update)} alert={update.kind === 'failed' || update.kind === 'rollback'} card={updateCard(true)}>
      {update.kind === 'running' ? <LoaderCircle className="is-spinning" aria-hidden="true" strokeWidth={1.75} /> : update.kind === 'failed' || update.kind === 'rollback' ? <TriangleAlert aria-hidden="true" strokeWidth={1.75} /> : <ArrowUpCircle aria-hidden="true" strokeWidth={1.75} />}
    </RailMarker>}
    {setup && <RailMarker label={setupRailLabel(setup)} card={setupCard(true)}><Charter stage={setup.kind === 'done' ? 'done' : setup.kind === 'step' ? setup.stage : 'policy'} width={18} /></RailMarker>}
  </div>

  return <div className="shell-cards" data-layout={layout}>
    {update && (open === 'update' ? updateCard() : <UpdateRow model={update} onOpen={() => setPicked('update')} />)}
    {setup && (open === 'setup' ? setupCard() : <SetupRow model={setup} onOpen={() => setPicked('setup')} />)}
    {note && <div className="shell-card-row is-note">
      <span>{note.text}</span>
      <button type="button" className="shell-card-link" onClick={() => { note.undo(); setNote(null) }}>{t('shellCards.setup.undo')}</button>
    </div>}
  </div>
}

function RailMarker({ label, alert = false, card, children }: { label: string; alert?: boolean; card: React.ReactNode; children: React.ReactNode }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return <Popover open={open} onOpenChange={setOpen}>
    <Tooltip disabled={open}>
      <TooltipTrigger render={<PopoverTrigger className={`shell-card-marker${alert ? ' is-alert' : ''}`} aria-label={t('shellCards.open', { label })} />}>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
    <PopoverContent side="right" align="end" sideOffset={10} className="shell-card-popover">{card}</PopoverContent>
  </Popover>
}

function OwnerConnectionCard({ layout, onCloseDrawer }: { layout: FooterLayout; onCloseDrawer?: () => void }) {
  const { user } = useAuth()
  const { isPlatformOwner } = usePlatformRole()
  if (!isPlatformOwner || !user) return null
  const storageKey = `zentra.not-encrypted.${JSON.stringify([user.id, window.location.origin])}`
  return <UnencryptedCard key={storageKey} storageKey={storageKey} layout={layout} onCloseDrawer={onCloseDrawer} />
}

function UnencryptedCard({ storageKey, layout, onCloseDrawer }: { storageKey: string; layout: FooterLayout; onCloseDrawer?: () => void }) {
  const { t } = useTranslation()
  const openSettings = useOpenSettings()
  const [state, setState] = useState<'card' | 'note' | 'hidden'>(() => {
    try { return localStorage.getItem(storageKey) === '1' ? 'hidden' : 'card' }
    catch { return 'card' }
  })
  if (state === 'hidden') return null

  function showSettings() {
    onCloseDrawer?.()
    openSettings('admin-server')
  }

  function dismiss() {
    try { localStorage.setItem(storageKey, '1') } catch { /* The card can still close for this visit. */ }
    setState('note')
  }

  if (state === 'note') return <div className="shell-cards group-data-[collapsible=icon]:hidden">
    <div className="shell-card-row is-note">
      <span role="status">{t('shell.encryption.kept')}</span>
      <button type="button" className="shell-card-link" onClick={showSettings}>{t('shell.encryption.open')}</button>
    </div>
  </div>

  const card = <aside className="shell-card" aria-label={t('shell.encryption.notEncrypted')}>
    <h4 className="flex items-center gap-1.5 text-[var(--warning-text)]"><LockOpen aria-hidden="true" className="size-4 shrink-0" />{t('shell.encryption.notEncrypted')}</h4>
    <p>{t('shell.encryption.ownerText')}</p>
    <div className="shell-card-actions is-split">
      <Button type="button" variant="outline" size="sm" onClick={showSettings}>{t('shell.encryption.showHow')}</Button>
      <button type="button" className="shell-card-link" onClick={dismiss}>{t('shell.encryption.gotIt')}</button>
    </div>
  </aside>
  return layout === 'rail'
    ? <div className="shell-cards is-rail"><RailMarker label={t('shell.encryption.notEncrypted')} alert card={card}><LockOpen aria-hidden="true" /></RailMarker></div>
    : <div className="shell-cards" data-layout={layout}>{card}</div>
}
