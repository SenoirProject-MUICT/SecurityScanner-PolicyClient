import { isUnencryptedPage } from '@/libs/platform/connection'
import { Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useBlocker, useMatches, useNavigate } from 'react-router'
import { Dialog } from '@base-ui/react/dialog'
import { Tabs } from '@base-ui/react/tabs'
import { ArrowLeft, LockOpen, X } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Avatar } from '@/components/ui/avatar'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { hasGithubProblem, useOwnershipOffer, usePlatformEmail, usePlatformGithub, usePlatformMaintenance, usePlatformOwner, usePlatformRole, usePlatformUpdate } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { canViewWorkspaceSettings } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useSettingsOverlayStore } from '@/stores/settings-overlay-store'
import { SettingsDirtyContext } from './settings-context'
import { DEFAULT_SECTION, getVisibleGroups, getVisibleSections, groupLabel, isAdminSection, sectionById, sectionLabel, type SectionDef, type SectionGroup, type SectionId } from './sections'
import { SearchBox } from './search-box'
import { useSettingsSearch } from './use-settings-search'
import type { SearchResult } from './settings-search'
import { revealRow } from './reveal-row'
import { useSettingsParam } from './use-settings-param'
import { UnreadLabel } from './unread-label'
import { AdminLostAccess } from './sections/admin/admin-lost-access'
import './settings-overlay.css'

type NavTrailer = { text: string; tone: 'news' | 'danger' | 'warn' }
type NavTrailers = Partial<Record<SectionId, NavTrailer>>

function useAdminNavTrailers(enabled: boolean, t: TFunction<'settings'>): NavTrailers {
  const update = usePlatformUpdate(enabled)
  const github = usePlatformGithub(enabled)
  const email = usePlatformEmail(enabled)
  const maintenance = usePlatformMaintenance(enabled)
  const owner = usePlatformOwner(enabled)
  const trailers: NavTrailers = {}
  if (update.data?.updateAvailable && update.data.latest) {
    trailers['admin-update'] = { text: `v${update.data.latest.version}`, tone: 'news' }
  }
  if (hasGithubProblem(github.data)) {
    trailers['admin-github'] = { text: t('overlay.trailer.problem'), tone: 'danger' }
  }
  if (email.data?.failing) {
    trailers['admin-email'] = { text: t('overlay.trailer.cantSend'), tone: 'danger' }
  } else if (email.data && !email.data.activeServiceId && email.data.services.length > 0 && email.data.emailLinkState === 'off') {
    trailers['admin-email'] = { text: t('overlay.trailer.off'), tone: 'warn' }
  }
  if (maintenance.data?.enabled) {
    trailers['admin-maintenance'] = { text: t('overlay.trailer.on'), tone: 'warn' }
  }
  if (owner.data?.pendingTransfer) {
    trailers['admin-owner'] = { text: t('overlay.trailer.pending'), tone: 'warn' }
  }
  return trailers
}

/** Settings, over whatever page is open. Mounted once; renders nothing unless ?settings is present. */
export function SettingsOverlay() {
  const { t } = useTranslation('settings')
  const isMobile = useIsMobile()
  const param = useSettingsParam()
  const { open, raw, section } = param
  const { normalize, openSettings, closeSettings, showSection } = param
  const setLastSection = useSettingsOverlayStore((state) => state.setLastSection)
  const platformRole = usePlatformRole()
  const navigate = useNavigate()
  const routeWorkspaceId = useMatches().map((match) => match.params.workspaceId).find(Boolean) ?? ''
  const { workspaces, isLoading: isWorkspacesLoading } = useWorkspaces()
  const routeWorkspaceRole = routeWorkspaceId
    ? workspaces.find((workspace) => workspace.id === routeWorkspaceId)?.role
    : undefined
  const offerQuery = useOwnershipOffer()
  const isPlatformOwner = platformRole.isPlatformOwner
  const hasOwnershipOffer = Boolean(offerQuery.data) && !isPlatformOwner
  const trailers = useAdminNavTrailers(open && isPlatformOwner, t)

  const [dirty, setDirtyState] = useState(false)
  const dirtyRef = useRef(false)
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value
    setDirtyState(value)
  }, [])
  const [pending, setPending] = useState<(() => void) | null>(null)
  const guard = useCallback((action: () => void) => { if (dirty) setPending(() => action); else action() }, [dirty])

  // Retain the section if the user was viewing it as an owner and lost access mid-session so AdminLostAccess stays visible.
  const [retainedAdminSection, setRetainedAdminSection] = useState<SectionId | null>(null)
  const [retainedOffer, setRetainedOffer] = useState(false)

  const sectionIsAdmin = isAdminSection(section)
  const sectionIsOffer = section === 'ownership-offer'
  const checkingAdmin = sectionIsAdmin && !platformRole.isFetched
  const checkingOffer = sectionIsOffer && !offerQuery.isFetched
  const waitingForAccess = checkingAdmin || checkingOffer

  const canStayOnAdmin = isPlatformOwner || retainedAdminSection === section
  const canStayOnOffer = hasOwnershipOffer || retainedOffer
  const unauthorizedSection = (sectionIsAdmin && !canStayOnAdmin) || (sectionIsOffer && !canStayOnOffer)

  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRetainedAdminSection(null)
      setRetainedOffer(false)
      return
    }
    if (sectionIsAdmin && isPlatformOwner && retainedAdminSection !== section) {
      setRetainedAdminSection(section)
    } else if (!sectionIsAdmin && retainedAdminSection !== null) {
      setRetainedAdminSection(null)
    }
    if (sectionIsOffer && hasOwnershipOffer && !retainedOffer) {
      setRetainedOffer(true)
    } else if (!sectionIsOffer && retainedOffer) {
      setRetainedOffer(false)
    }
  }, [open, section, sectionIsAdmin, sectionIsOffer, isPlatformOwner, hasOwnershipOffer, retainedAdminSection, retainedOffer])

  // Unknown or unauthorized values settle on Account; an empty value stays the phone list and becomes Account on desktop.
  useEffect(() => {
    if (!open || waitingForAccess) return
    // An old workspace-scoped GitHub link still reaches the workspace owner's Integrations page when they are not the platform owner.
    if (section === 'admin-github' && !canStayOnAdmin && routeWorkspaceId) {
      if (isWorkspacesLoading) return
      if (canViewWorkspaceSettings(routeWorkspaceRole)) {
        const params = new URLSearchParams(window.location.search)
        params.delete('settings')
        params.set('section', 'integrations')
        navigate(`${withWorkspaceId('/workspace-management', routeWorkspaceId)}?${params}`, { replace: true })
        return
      }
    }
    if (sectionIsAdmin && !canStayOnAdmin) { normalize(DEFAULT_SECTION); return }
    if (sectionIsOffer && !canStayOnOffer) { normalize(DEFAULT_SECTION); return }
    if (isMobile) { if (raw && !section) normalize(DEFAULT_SECTION) }
    else if (!section) normalize(DEFAULT_SECTION)
  }, [open, waitingForAccess, sectionIsAdmin, canStayOnAdmin, sectionIsOffer, canStayOnOffer, isMobile, raw, section, normalize, routeWorkspaceId, isWorkspacesLoading, routeWorkspaceRole, navigate])

  useEffect(() => {
    if (section && !sectionIsOffer && (!sectionIsAdmin || isPlatformOwner)) setLastSection(section)
  }, [section, sectionIsAdmin, sectionIsOffer, isPlatformOwner, setLastSection])

  // ⌘/Ctrl + , opens Settings at the last section from anywhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ',' && !event.altKey) {
        event.preventDefault()
        if (!open) openSettings(undefined, document.activeElement instanceof HTMLElement ? document.activeElement : null)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, openSettings])

  if (!open) return null

  const visibleSections = getVisibleSections({ isPlatformOwner, hasOwnershipOffer })
  const visibleGroups = getVisibleGroups(visibleSections)
  const lostOwnerMidSession = sectionIsAdmin && !isPlatformOwner && retainedAdminSection === section
  const choose = (target: SectionId) => guard(() => {
    const nextAdmin = isAdminSection(target) && isPlatformOwner ? target : null
    if (nextAdmin !== retainedAdminSection) setRetainedAdminSection(nextAdmin)
    const nextOffer = target === 'ownership-offer' && hasOwnershipOffer
    if (nextOffer !== retainedOffer) setRetainedOffer(nextOffer)
    if (target !== 'ownership-offer' && (!isAdminSection(target) || isPlatformOwner)) {
      setLastSection(target)
    }
    showSection(target, { push: isMobile })
  })

  return <SettingsDirtyContext.Provider value={setDirty}>
    {isMobile
      ? <PhoneSettings
        param={param}
        guard={guard}
        choose={choose}
        visibleSections={visibleSections}
        visibleGroups={visibleGroups}
        trailers={trailers}
        waitingForAccess={waitingForAccess || unauthorizedSection}
        lostOwnerMidSession={lostOwnerMidSession}
        ignoreOutsideClose={pending !== null}
      />
      : <DesktopSettings
        section={section ?? DEFAULT_SECTION}
        guard={guard}
        choose={choose}
        close={() => { if (pending === null) guard(closeSettings) }}
        visibleSections={visibleSections}
        visibleGroups={visibleGroups}
        trailers={trailers}
        waitingForAccess={waitingForAccess || unauthorizedSection}
        lostOwnerMidSession={lostOwnerMidSession}
      />}
    {dirty && <DiscardSettingsDialog
      pending={pending}
      isDirty={() => dirtyRef.current}
      onDismiss={() => setPending(null)}
      onDiscard={() => { setPending(null); setDirty(false) }}
    />}
  </SettingsDirtyContext.Provider>
}

function DiscardSettingsDialog({ pending, isDirty, onDismiss, onDiscard }: {
  pending: (() => void) | null
  isDirty: () => boolean
  onDismiss: () => void
  onDiscard: () => void
}) {
  const { t } = useTranslation('settings')
  const discardedRef = useRef(false)
  // Register only while dirty so Settings doesn't take over other forms' navigation blockers.
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) =>
    historyAction === 'POP' && isDirty()
    && (currentLocation.pathname !== nextLocation.pathname
      || new URLSearchParams(currentLocation.search).get('settings') !== new URLSearchParams(nextLocation.search).get('settings')))
  const blocked = blocker.state === 'blocked' ? blocker : null

  return <AlertDialog open={pending !== null || blocked !== null} onOpenChange={(next) => {
    if (next) {
      discardedRef.current = false
    } else {
      blocked?.reset()
      onDismiss()
    }
  }}>
    <AlertDialogContent finalFocus={() => {
      if (discardedRef.current) return document.querySelector<HTMLElement>('.so-panel') ?? true
      return document.querySelector<HTMLElement>('.so-nav [role="tab"][aria-selected="true"]') ?? true
    }}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('overlay.discardTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{t('overlay.discardBody')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('overlay.keepEditing')}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={() => {
          discardedRef.current = true
          const next = blocked?.proceed ?? pending
          onDiscard()
          next?.()
        }}>{t('overlay.discardChanges')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

type Guard = (action: () => void) => void

function useReturnFocus() {
  const opener = useSettingsOverlayStore((state) => state.opener)
  // The menu item that opened Settings has unmounted, so give focus back to the gear or profile button, else the page.
  return useCallback(() => (opener?.isConnected ? opener : document.querySelector<HTMLElement>('main')), [opener])
}

function NavTrailerBadge({ id, trailers }: { id: SectionId; trailers: NavTrailers }) {
  const { t } = useTranslation('settings')
  if (id === 'whats-new') return <UnreadLabel />
  if (id === 'admin-server' && isUnencryptedPage()) {
    return <span aria-hidden="true" title={t('overlay.notEncrypted')} className="ml-auto text-[var(--warning-text)]"><LockOpen className="size-4" /></span>
  }
  const trailer = trailers[id]
  if (!trailer) return null
  return <span className={`so-nav-end is-${trailer.tone}`}>{trailer.text}</span>
}

function SectionBody({
  section,
  waitingForAccess,
  lostOwnerMidSession,
}: {
  section: SectionId
  waitingForAccess: boolean
  lostOwnerMidSession: boolean
}) {
  const { t } = useTranslation('settings')
  if (waitingForAccess) {
    return <div className="so-skeleton" aria-busy="true"><span className="sr-only">{t('overlay.loading')}</span><i /><i /><i /></div>
  }
  if (lostOwnerMidSession) {
    return <AdminLostAccess />
  }
  const Component = sectionById(section).Component
  return (
    <Suspense fallback={<div className="so-skeleton" aria-busy="true"><span className="sr-only">{t('overlay.loading')}</span><i /><i /><i /></div>}>
      <Component />
    </Suspense>
  )
}

function DesktopSettings({
  section,
  choose,
  close,
  visibleSections,
  visibleGroups,
  trailers,
  waitingForAccess,
  lostOwnerMidSession,
}: {
  section: SectionId
  guard: Guard
  choose: (id: SectionId) => void
  close: () => void
  visibleSections: SectionDef[]
  visibleGroups: SectionGroup[]
  trailers: NavTrailers
  waitingForAccess: boolean
  lostOwnerMidSession: boolean
}) {
  const { t } = useTranslation('settings')
  const searchInput = useRef<HTMLInputElement>(null)
  const finalFocus = useReturnFocus()
  const search = useSettingsSearch(visibleSections)
  const popup = useRef<HTMLDivElement>(null)

  const openResult = (result: SearchResult) => {
    search.setQuery('')
    choose(result.sectionId)
    if (result.rowId) revealRow(result.rowId)
  }

  // "/" jumps to the search box unless a field already has the keys.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (event.key !== '/' || event.metaKey || event.ctrlKey || target.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      searchInput.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || !popup.current) return
    const matches = [...popup.current.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )].filter((el) => el.offsetParent !== null && !el.closest('[inert], [aria-hidden="true"]'))
    // A radio group is one Tab stop: its checked radio, or its first when none is checked.
    const radios = new Map<string, HTMLInputElement[]>()
    for (const el of matches) {
      if (!(el instanceof HTMLInputElement) || el.type !== 'radio') continue
      const group = radios.get(el.name) ?? []
      group.push(el)
      radios.set(el.name, group)
    }
    const focusables = matches.filter((el) => {
      if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true
      const group = radios.get(el.name) ?? [el]
      return group.some((radio) => radio.checked) ? el.checked : el === group[0]
    })
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    }
  }

  const { user } = useAuth()
  return <Dialog.Root open onOpenChange={(next) => { if (!next) close() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="so-scrim" />
      <Dialog.Popup ref={popup} className="so-panel" onKeyDown={handleDialogKeyDown} finalFocus={finalFocus} initialFocus={() => document.querySelector<HTMLElement>('.so-nav [role="tab"][aria-selected="true"]') ?? true}>
        <Dialog.Title className="sr-only">{t('title')}</Dialog.Title>
        <Tabs.Root className="so-layout" orientation="vertical" value={section} onValueChange={(value) => choose(value as SectionId)}>
          <div className="so-nav">
            <div className="so-nav-head">
              <button type="button" className="so-profile" onClick={() => choose('account')}>
                <Avatar name={user?.name ?? t('overlay.you')} src={user?.avatarUrl} size={32} />
                <span><strong>{user?.name ?? t('overlay.yourAccount')}</strong><span>{user?.email ?? ''}</span></span>
              </button>
              <SearchBox inputRef={searchInput} query={search.query} setQuery={search.setQuery} results={search.results} onOpen={openResult} />
            </div>
            <ScrollArea className="so-nav-scroll" viewportClassName="so-nav-viewport">
              {!search.query.trim() && <Tabs.List className="so-tabs" aria-label={t('overlay.sectionsNav')} activateOnFocus>
                {visibleGroups.map((group) => <div key={group} className="so-group" role="presentation">
                  <span className="so-group-label" role="presentation">
                    <span>{groupLabel(group, t)}</span>
                    {group === 'Administration' && <span className="so-group-tag">{t('overlay.ownerTag')}</span>}
                  </span>
                  {visibleSections.filter((item) => item.group === group).map((item) => <Tabs.Tab key={item.id} value={item.id} className="so-tab">
                    <item.Icon aria-hidden="true" strokeWidth={1.75} />{sectionLabel(item, t)}
                    <NavTrailerBadge id={item.id} trailers={trailers} />
                  </Tabs.Tab>)}
                </div>)}
              </Tabs.List>}
            </ScrollArea>
          </div>
          <div className="so-content">
            <Dialog.Close className="so-close" aria-label={t('overlay.close')}><X aria-hidden="true" strokeWidth={1.75} /></Dialog.Close>
            <span className="so-esc" aria-hidden="true">esc</span>
            <Tabs.Panel value={section} className="so-panel-body" aria-labelledby={`so-heading-${section}`}>
              <ScrollArea className="so-content-scroll" viewportClassName="so-content-viewport">
                <div className="so-content-inner" key={section}>
                  <SectionBody section={section} waitingForAccess={waitingForAccess} lostOwnerMidSession={lostOwnerMidSession} />
                </div>
              </ScrollArea>
            </Tabs.Panel>
          </div>
        </Tabs.Root>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

function PhoneSettings({
  param,
  guard,
  choose,
  visibleSections,
  visibleGroups,
  trailers,
  waitingForAccess,
  lostOwnerMidSession,
  ignoreOutsideClose,
}: {
  param: ReturnType<typeof useSettingsParam>
  guard: Guard
  choose: (id: SectionId) => void
  visibleSections: SectionDef[]
  visibleGroups: SectionGroup[]
  trailers: NavTrailers
  waitingForAccess: boolean
  lostOwnerMidSession: boolean
  ignoreOutsideClose: boolean
}) {
  const { t } = useTranslation('settings')
  const { section, closeSettings, backToList } = param
  const search = useSettingsSearch(visibleSections)
  const finalFocus = useReturnFocus()
  const { user } = useAuth()
  const listHeading = useRef<HTMLHeadingElement>(null)
  const openResult = (result: SearchResult) => { search.setQuery(''); choose(result.sectionId); if (result.rowId) revealRow(result.rowId) }

  return <Dialog.Root open onOpenChange={(next) => { if (!next && !ignoreOutsideClose) guard(closeSettings) }}>
    <Dialog.Portal>
      <Dialog.Popup className="so-phone" finalFocus={finalFocus} initialFocus={() => (section ? document.getElementById(`so-heading-${section}`) : listHeading.current) ?? true}>
        <Dialog.Title className="sr-only">{t('title')}</Dialog.Title>
        {section
          ? <>
            <div className="so-phone-bar">
              <button type="button" className="so-back" aria-label={t('overlay.back')} onClick={() => guard(backToList)}><ArrowLeft aria-hidden="true" strokeWidth={1.75} /></button>
            </div>
            <ScrollArea className="so-phone-scroll" viewportClassName="so-phone-viewport">
              <div className="so-content-inner" role="region" aria-labelledby={`so-heading-${section}`}>
                <SectionBody section={section} waitingForAccess={waitingForAccess} lostOwnerMidSession={lostOwnerMidSession} />
              </div>
            </ScrollArea>
          </>
          : <>
            <div className="so-phone-bar">
              <h2 ref={listHeading} tabIndex={-1} className="so-phone-title">{t('title')}</h2>
              <Dialog.Close className="so-close so-close-phone" aria-label={t('overlay.close')}><X aria-hidden="true" strokeWidth={1.75} /></Dialog.Close>
            </div>
            <ScrollArea className="so-phone-scroll" viewportClassName="so-phone-viewport">
              <button type="button" className="so-phone-row so-phone-profile" onClick={() => choose('account')}>
                <Avatar name={user?.name ?? t('overlay.you')} src={user?.avatarUrl} size={40} />
                <span><strong>{user?.name ?? t('overlay.yourAccount')}</strong><span>{user?.email ?? ''}</span></span>
              </button>
              <div className="so-phone-search"><SearchBox inputRef={null} query={search.query} setQuery={search.setQuery} results={search.results} onOpen={openResult} /></div>
              {!search.query.trim() && visibleGroups.map((group) => <div key={group} role="group" aria-label={groupLabel(group, t)}>
                <p className="so-group-label">
                  <span>{groupLabel(group, t)}</span>
                  {group === 'Administration' && <span className="so-group-tag">{t('overlay.ownerTag')}</span>}
                </p>
                {visibleSections.filter((item) => item.group === group).map((item) => <button key={item.id} type="button" className="so-phone-row" onClick={() => choose(item.id)}>
                  <item.Icon aria-hidden="true" strokeWidth={1.75} />{sectionLabel(item, t)}
                  <NavTrailerBadge id={item.id} trailers={trailers} />
                </button>)}
              </div>)}
            </ScrollArea>
          </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
