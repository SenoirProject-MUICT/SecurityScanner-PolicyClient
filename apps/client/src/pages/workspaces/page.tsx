import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowLeft, ArrowRight, Building2, ChevronDown, KeyRound, LogOut, Mail, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import { ThemeToggle } from '@/components/theme-toggle'
import { BrandLogo } from '@/components/brand-logo'
import { WorkspaceInviteList } from '@/components/workspace-invite-list'
import { useWorkspaceInvites } from '@/libs/workspaces/hooks'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { WorkspaceNameCounter } from '@/components/workspace-name-counter'
import { BRAND } from '@/constants/brand'
import { JOIN_CODE_HINT, JOIN_CODE_PLACEHOLDER, WORKSPACE_NAME_HINT, WORKSPACE_NAME_PLACEHOLDER } from '@/constants/workspace-form'
import { getInitials } from '@/libs/utils'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { WorkspaceList } from './workspace-list'

type WorkspaceDialogMode = 'join' | null

type Props = {
  workspaces: WorkspaceOption[]
  accessNotice?: string | null
  enterWorkspace: (workspaceId: string) => void
  createWorkspace: (name: string) => Promise<unknown>
  joinWorkspace: (code: string) => Promise<unknown>
  leaveWorkspace: (workspaceId: string) => Promise<unknown>
  /** Shows skeleton rows while the list is still arriving. */
  isLoading?: boolean
  isMutating: boolean
}

export function WorkspacesPage({ workspaces, accessNotice, enterWorkspace, createWorkspace, joinWorkspace, leaveWorkspace, isLoading = false, isMutating }: Props) {
  const navigate = useNavigate()
  const isPhone = useIsMobile()
  const { invites } = useWorkspaceInvites()
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const reduceMotion = useReducedMotion()
  const profileMenuRef = useRef<HTMLDetailsElement>(null)
  const { user } = useAuth()
  const { signOut, isPending: isSigningOut } = useAuthMutations()
  const [dialogMode, setDialogMode] = useState<WorkspaceDialogMode>(null)
  const [formValue, setFormValue] = useState('')
  const [formError, setFormError] = useState('')
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false)
  const [workspaceName, setWorkspaceName] = useState('')
  const [createError, setCreateError] = useState('')
  const [cameBack, setCameBack] = useState(false)
  // React state updates on the next render; Enter plus a click, or a double-click, would slip past `disabled`.
  const createSubmitRef = useRef(false)
  const joinSubmitRef = useRef(false)

  useEffect(() => {
    // "/" and Cmd/Ctrl+K jump to the search, unless the person is already typing somewhere.
    function focusSearch(event: globalThis.KeyboardEvent) {
      const target = event.target as HTMLElement | null
      const shortcut = event.key === '/' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')
      if (!shortcut || !searchRef.current || (event.key === '/' && target?.closest('input, textarea, select, [contenteditable="true"]'))) return
      event.preventDefault()
      searchRef.current.focus()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [])

  useEffect(() => {
    function closeMenu(event: PointerEvent) { if (!profileMenuRef.current?.contains(event.target as Node)) profileMenuRef.current?.removeAttribute('open') }
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      const menu = profileMenuRef.current
      if (event.key !== 'Escape' || !menu?.open) return
      if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus()
      menu.removeAttribute('open')
    }
    document.addEventListener('pointerdown', closeMenu)
    document.addEventListener('keydown', closeOnEscape)
    return () => { document.removeEventListener('pointerdown', closeMenu); document.removeEventListener('keydown', closeOnEscape) }
  }, [])

  async function submitWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (joinSubmitRef.current) return
    joinSubmitRef.current = true
    setFormError('')
    try {
      await joinWorkspace(formValue.trim())
      setDialogMode(null)
      setFormValue('')
      toast.success('Workspace joined')
    } catch (cause) { setFormError(message(cause)) }
    finally { joinSubmitRef.current = false }
  }

  async function submitCreateWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (createSubmitRef.current) return
    createSubmitRef.current = true
    setCreateError('')
    try {
      await createWorkspace(workspaceName.trim())
      toast.success('Workspace created')
    } catch (cause) { setCreateError(message(cause)) }
    finally { createSubmitRef.current = false }
  }

  async function handleSignOut() {
    profileMenuRef.current?.removeAttribute('open')
    try { await signOut() }
    catch (cause) { toast.error('Could not sign out', { description: message(cause) }) }
  }

  const profileMenu = <details ref={profileMenuRef} className="profile-menu workspace-profile-menu" onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.removeAttribute('open') }}>
        <summary className="profile-trigger" aria-label="Open profile menu"><span className="user-avatar">{getInitials(user?.name ?? 'User')}</span><span className="profile-trigger-copy"><strong>{user?.name ?? 'Account'}</strong><small>{user?.email ?? ''}</small></span><ChevronDown className="profile-chevron" /></summary>
        <div className="profile-popover"><div className="profile-menu-heading"><span className="user-avatar">{getInitials(user?.name ?? 'User')}</span><span><strong>{user?.name ?? 'Account'}</strong><small>{user?.email ?? ''}</small></span></div><div className="profile-menu-divider" /><ThemeToggle /><div className="profile-menu-divider" /><button type="button" className="profile-menu-item profile-signout" disabled={isSigningOut} onClick={() => void handleSignOut()}><LogOut />{isSigningOut ? 'Signing out…' : 'Sign out'}</button></div>
      </details>
  const search = <label className="wsl-search"><Search aria-hidden="true" /><span className="sr-only">Search workspaces</span><input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search workspaces" autoComplete="off" />{!isPhone && <kbd aria-hidden="true">/</kbd>}</label>

  return <main className={`workspace-manager-page${isCreatingWorkspace ? ' workspace-create-mode' : ' wsl-page'}`}>
    {!isCreatingWorkspace && !isPhone && <aside className="wsl-sidebar" aria-label="Workspace navigation">
      <a className="wordmark wsl-sidebar-brand" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
      <div className="wsl-sidebar-top">{profileMenu}</div>
      {search}
      <nav className="wsl-nav" aria-label="Sections">
        <a href="#wsl-workspaces" className="is-active" aria-current="page"><Building2 aria-hidden="true" />Workspaces<span>{workspaces.length}</span></a>
        {invites.length > 0 && <a href="#wsl-invitations"><Mail aria-hidden="true" />Invitations<span>{invites.length}</span></a>}
      </nav>
    </aside>}
    {!isCreatingWorkspace && isPhone && <header className="workspace-manager-topbar">
      <a className="wordmark" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
      <div className="workspace-manager-account">{profileMenu}</div>
    </header>}

    <AnimatePresence mode="wait" initial={false}>
    {isCreatingWorkspace ? <motion.section key="create-workspace" className="workspace-create-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-6px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}>
      <button className="workspace-create-back" type="button" onClick={() => { setIsCreatingWorkspace(false); setCreateError(''); setCameBack(true) }}><ArrowLeft aria-hidden="true" /> Back to workspaces</button>
      <h1>Create your workspace</h1>
      <p className="workspace-create-lede">Give your team a shared home for policies, labels, and the work that keeps everything secure.</p>
      <form className="workspace-create-form" onSubmit={(event) => void submitCreateWorkspace(event)}>
        <label htmlFor="workspace-create-name">Workspace name</label>
        <Input id="workspace-create-name" autoFocus required maxLength={100} value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} placeholder={WORKSPACE_NAME_PLACEHOLDER} aria-describedby="workspace-create-hint" />
        <p id="workspace-create-hint" className="workspace-field-hint">{WORKSPACE_NAME_HINT}<WorkspaceNameCounter length={workspaceName.length} /></p>
        {createError && <Alert variant="destructive"><AlertDescription>{createError}</AlertDescription></Alert>}
        <Button className="primary-action" type="submit" disabled={isMutating || !workspaceName.trim()}>{isMutating ? 'Creating workspace…' : 'Create workspace'}<ArrowRight data-icon="inline-end" /></Button>
      </form>
      <p className="workspace-create-account">Signed in as {user?.email}</p>
    </motion.section> : <motion.section key="workspace-picker" className="workspace-manager-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-6px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}>
      <div className="workspace-manager-heading">
        <div id="wsl-workspaces"><h1>Workspaces</h1><p>{isLoading ? 'Loading your workspaces…' : `You’re in ${workspaces.length} ${workspaces.length === 1 ? 'workspace' : 'workspaces'}.`}</p></div>
        <div className="workspace-manager-heading-actions wsl-header-actions">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" className="primary-action wsl-add" autoFocus={cameBack} />}><Plus data-icon="inline-start" />Add workspace<ChevronDown className="wsl-add-caret" data-icon="inline-end" aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="wsl-add-menu">
              <DropdownMenuItem className="wsl-add-item" onClick={() => { setWorkspaceName(''); setCreateError(''); setIsCreatingWorkspace(true) }}><Plus aria-hidden="true" /><span><strong>Create workspace</strong><small>Start a new shared space for your team.</small></span></DropdownMenuItem>
              <DropdownMenuItem className="wsl-add-item" onClick={() => { setFormValue(''); setFormError(''); setDialogMode('join') }}><KeyRound aria-hidden="true" /><span><strong>Join with code</strong><small>Use a code from a workspace owner.</small></span></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {accessNotice && <Alert variant="destructive"><AlertDescription>{accessNotice}</AlertDescription></Alert>}

      {isPhone && search}
      <div id="wsl-invitations"><WorkspaceInviteList className="workspace-manager-invites" /></div>

      <WorkspaceList workspaces={workspaces} query={query} onClearQuery={() => setQuery('')} isLoading={isLoading} onOpen={enterWorkspace} leaveWorkspace={leaveWorkspace} onOpenSettings={(workspaceId, section) => { enterWorkspace(workspaceId); navigate(withWorkspaceId(`/workspace-management?section=${section}`, workspaceId)) }} />
    </motion.section>}
    </AnimatePresence>

    <Dialog open={dialogMode !== null} onOpenChange={(open) => { if (!isMutating && !open) { setDialogMode(null); setFormError('') } }}>
      <DialogContent className="workspace-manager-dialog"><DialogHeader><DialogTitle>Join a workspace</DialogTitle><DialogDescription>Enter a time-limited code shared by a workspace admin.</DialogDescription></DialogHeader>
        <form onSubmit={(event) => void submitWorkspace(event)}><FieldGroup>
          <Field><FieldLabel htmlFor="workspace-join-code">Join code</FieldLabel><Input id="workspace-join-code" required maxLength={40} autoCapitalize="characters" autoComplete="off" value={formValue} onChange={(event) => setFormValue(event.target.value.toUpperCase())} placeholder={JOIN_CODE_PLACEHOLDER} aria-describedby="workspace-join-hint" /><FieldDescription id="workspace-join-hint">{JOIN_CODE_HINT}</FieldDescription></Field>
        </FieldGroup>{formError && <Alert variant="destructive"><AlertDescription>{formError}</AlertDescription></Alert>}<DialogFooter><Button type="button" variant="outline" disabled={isMutating} onClick={() => setDialogMode(null)}>Cancel</Button><Button type="submit" className="primary-action" disabled={isMutating || !formValue.trim()}>{isMutating ? 'Joining…' : 'Join workspace'}</Button></DialogFooter></form>
      </DialogContent>
    </Dialog>

  </main>
}

function message(error: unknown) { return error instanceof Error ? error.message : 'Something went wrong. Try again.' }
