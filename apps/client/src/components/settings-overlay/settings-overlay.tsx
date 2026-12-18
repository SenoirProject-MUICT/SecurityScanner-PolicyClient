import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker } from 'react-router'
import { Dialog } from '@base-ui/react/dialog'
import { Tabs } from '@base-ui/react/tabs'
import { ArrowLeft, X } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Avatar } from '@/components/ui/avatar'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useAuth } from '@/stores/auth-store'
import { useSettingsOverlayStore } from '@/stores/settings-overlay-store'
import { SettingsDirtyContext } from './settings-context'
import { SECTIONS, GROUPS, DEFAULT_SECTION, sectionById, type SectionId } from './sections'
import { SearchBox } from './search-box'
import { useSettingsSearch } from './use-settings-search'
import type { SearchResult } from './settings-search'
import { revealRow } from './reveal-row'
import { useSettingsParam } from './use-settings-param'
import { UnreadLabel } from './unread-label'
import './settings-overlay.css'

/** Settings, over whatever page is open. Mounted once; renders nothing unless ?settings is present. */
export function SettingsOverlay() {
  const isMobile = useIsMobile()
  const param = useSettingsParam()
  const { open, raw, section } = param
  const { normalize, openSettings, closeSettings, showSection } = param
  const setLastSection = useSettingsOverlayStore((state) => state.setLastSection)
  const [dirty, setDirtyState] = useState(false)
  const dirtyRef = useRef(false)
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value
    setDirtyState(value)
  }, [])
  const [pending, setPending] = useState<(() => void) | null>(null)
  const guard = useCallback((action: () => void) => { if (dirty) setPending(() => action); else action() }, [dirty])

  // Unknown values settle on Account; an empty value stays the phone list and becomes Account on desktop.
  useEffect(() => {
    if (!open) return
    if (isMobile) { if (raw && !section) normalize(DEFAULT_SECTION) }
    else if (!section) normalize(DEFAULT_SECTION)
  }, [open, isMobile, raw, section, normalize])
  useEffect(() => { if (section) setLastSection(section) }, [section, setLastSection])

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
  const choose = (target: SectionId) => guard(() => showSection(target, { push: isMobile }))
  return <SettingsDirtyContext.Provider value={setDirty}>
    {isMobile
      ? <PhoneSettings param={param} guard={guard} choose={choose} />
      : <DesktopSettings section={section ?? DEFAULT_SECTION} guard={guard} choose={choose} close={() => guard(closeSettings)} />}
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
  // Register only while dirty so Settings doesn't take over other forms' navigation blockers.
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) =>
    historyAction === 'POP' && isDirty()
    && (currentLocation.pathname !== nextLocation.pathname
      || new URLSearchParams(currentLocation.search).get('settings') !== new URLSearchParams(nextLocation.search).get('settings')))
  const blocked = blocker.state === 'blocked' ? blocker : null

  return <AlertDialog open={pending !== null || blocked !== null} onOpenChange={(next) => {
    if (!next) {
      blocked?.reset()
      onDismiss()
    }
  }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
        <AlertDialogDescription>Your changes haven’t been saved yet and will be lost if you leave.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep editing</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={() => { onDiscard(); (blocked?.proceed ?? pending)?.() }}>Discard changes</AlertDialogAction>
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

function DesktopSettings({ section, choose, close }: { section: SectionId; guard: Guard; choose: (id: SectionId) => void; close: () => void }) {
  const searchInput = useRef<HTMLInputElement>(null)
  const finalFocus = useReturnFocus()
  const search = useSettingsSearch()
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

  const Component = sectionById(section).Component
  const { user } = useAuth()
  return <Dialog.Root open onOpenChange={(next) => { if (!next) close() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="so-scrim" />
      <Dialog.Popup ref={popup} className="so-panel" finalFocus={finalFocus} initialFocus={() => document.querySelector<HTMLElement>('.so-nav [role="tab"][aria-selected="true"]') ?? true}>
        <Dialog.Title className="sr-only">Settings</Dialog.Title>
        <Tabs.Root className="so-layout" orientation="vertical" value={section} onValueChange={(value) => choose(value as SectionId)}>
          <div className="so-nav">
            <div className="so-nav-head">
              <button type="button" className="so-profile" onClick={() => choose('account')}>
                <Avatar name={user?.name ?? 'You'} src={user?.avatarUrl} size={32} />
                <span><strong>{user?.name ?? 'Your account'}</strong><span>{user?.email ?? ''}</span></span>
              </button>
              <SearchBox inputRef={searchInput} query={search.query} setQuery={search.setQuery} results={search.results} onOpen={openResult} />
            </div>
            <ScrollArea className="so-nav-scroll" viewportClassName="so-nav-viewport">
              {!search.query.trim() && <Tabs.List className="so-tabs" aria-label="Settings sections" activateOnFocus>
                {GROUPS.map((group) => <div key={group} className="so-group" role="presentation">
                  <span className="so-group-label" role="presentation">{group}</span>
                  {SECTIONS.filter((item) => item.group === group).map(({ id, label, Icon }) => <Tabs.Tab key={id} value={id} className="so-tab">
                    <Icon aria-hidden="true" strokeWidth={1.75} />{label}
                    {id === 'whats-new' && <UnreadLabel />}
                  </Tabs.Tab>)}
                </div>)}
              </Tabs.List>}
            </ScrollArea>
          </div>
          <div className="so-content">
            <Dialog.Close className="so-close" aria-label="Close settings"><X aria-hidden="true" strokeWidth={1.75} /></Dialog.Close>
            <span className="so-esc" aria-hidden="true">esc</span>
            <Tabs.Panel value={section} className="so-panel-body" aria-labelledby={`so-heading-${section}`}>
              <ScrollArea className="so-content-scroll" viewportClassName="so-content-viewport">
                <div className="so-content-inner" key={section}>
                  <Suspense fallback={<div className="so-skeleton" aria-busy="true"><span className="sr-only">Loading</span><i /><i /><i /></div>}><Component /></Suspense>
                </div>
              </ScrollArea>
            </Tabs.Panel>
          </div>
        </Tabs.Root>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

function PhoneSettings({ param, guard, choose }: { param: ReturnType<typeof useSettingsParam>; guard: Guard; choose: (id: SectionId) => void }) {
  const { section, closeSettings, backToList } = param
  const search = useSettingsSearch()
  const finalFocus = useReturnFocus()
  const { user } = useAuth()
  const listHeading = useRef<HTMLHeadingElement>(null)
  const openResult = (result: SearchResult) => { search.setQuery(''); choose(result.sectionId); if (result.rowId) revealRow(result.rowId) }
  const Component = section ? sectionById(section).Component : null

  return <Dialog.Root open onOpenChange={(next) => { if (!next) guard(closeSettings) }}>
    <Dialog.Portal>
      <Dialog.Popup className="so-phone" finalFocus={finalFocus} initialFocus={() => (section ? document.getElementById(`so-heading-${section}`) : listHeading.current) ?? true}>
        <Dialog.Title className="sr-only">Settings</Dialog.Title>
        {section && Component
          ? <>
            <div className="so-phone-bar">
              <button type="button" className="so-back" aria-label="Back to settings" onClick={() => guard(backToList)}><ArrowLeft aria-hidden="true" strokeWidth={1.75} /></button>
            </div>
            <ScrollArea className="so-phone-scroll" viewportClassName="so-phone-viewport">
              <div className="so-content-inner" role="region" aria-labelledby={`so-heading-${section}`}>
                <Suspense fallback={<div className="so-skeleton" aria-busy="true"><span className="sr-only">Loading</span><i /><i /><i /></div>}><Component /></Suspense>
              </div>
            </ScrollArea>
          </>
          : <>
            <div className="so-phone-bar">
              <h2 ref={listHeading} tabIndex={-1} className="so-phone-title">Settings</h2>
              <Dialog.Close className="so-close so-close-phone" aria-label="Close settings"><X aria-hidden="true" strokeWidth={1.75} /></Dialog.Close>
            </div>
            <ScrollArea className="so-phone-scroll" viewportClassName="so-phone-viewport">
              <button type="button" className="so-phone-row so-phone-profile" onClick={() => choose('account')}>
                <Avatar name={user?.name ?? 'You'} src={user?.avatarUrl} size={40} />
                <span><strong>{user?.name ?? 'Your account'}</strong><span>{user?.email ?? ''}</span></span>
              </button>
              <div className="so-phone-search"><SearchBox inputRef={null} query={search.query} setQuery={search.setQuery} results={search.results} onOpen={openResult} /></div>
              {!search.query.trim() && GROUPS.map((group) => <div key={group} role="group" aria-label={group}>
                <p className="so-group-label">{group}</p>
                {SECTIONS.filter((item) => item.group === group).map(({ id, label, Icon }) => <button key={id} type="button" className="so-phone-row" onClick={() => choose(id)}>
                  <Icon aria-hidden="true" strokeWidth={1.75} />{label}{id === 'whats-new' && <UnreadLabel />}
                </button>)}
              </div>)}
            </ScrollArea>
          </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
