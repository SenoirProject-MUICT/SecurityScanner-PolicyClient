import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowLeft, ArrowRight, Building2, Mail, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StateNotice } from '@/components/state-view/state-view'
import { parseGithubCallback, withoutGithubCallback } from '@/libs/repositories/callback'
import { useAuth } from '@/stores/auth-store'
import { useQueryClient } from '@tanstack/react-query'
import { displayWorkspaceName, type WorkspaceOption } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { ShellFooter } from '@/components/shell/shell-footer'
import { BrandLogo } from '@/components/brand-logo'
import { WorkspaceInviteList } from '@/components/workspace-invite-list'
import { useWorkspaceInvites } from '@/libs/workspaces/hooks'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { WorkspaceNameCounter } from '@/components/workspace-name-counter'
import { BRAND } from '@/constants/brand'
import { WORKSPACE_NAME_HINT, WORKSPACE_NAME_PLACEHOLDER } from '@/constants/workspace-form'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { AddWorkspace } from './add-workspace'
import { WorkspaceList } from './workspace-list'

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
  // GitHub sends a return it cannot tie to a workspace here. One fixed sentence: nothing from the address is shown.
  const [params, setParams] = useSearchParams()
  const githubReturnFailed = parseGithubCallback(params)?.kind === 'error'
  const isPhone = useIsMobile()
  const { invites } = useWorkspaceInvites()
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const reduceMotion = useReducedMotion()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [joinOpen, setJoinOpen] = useState(false)
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false)
  const [workspaceName, setWorkspaceName] = useState('')
  const [createError, setCreateError] = useState('')
  const [cameBack, setCameBack] = useState(false)
  // React state updates on the next render; Enter plus a click, or a double-click, would slip past `disabled`.
  const createSubmitRef = useRef(false)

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

  async function join(code: string) {
    await joinWorkspace(code)
    // The route changes as soon as the join opens the workspace, so the toast does not wait on this page.
    const joined = queryClient.getQueryData<WorkspaceOption[]>(workspaceQueryKeys.list(user?.id ?? ''))?.find((workspace) => !workspaces.some((known) => known.id === workspace.id))
    toast.success(joined ? `You joined ${displayWorkspaceName(joined.name)} as a Reviewer` : 'You joined the workspace as a Reviewer')
  }

  function startCreate() { setWorkspaceName(''); setCreateError(''); setIsCreatingWorkspace(true) }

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

  const search = <label className="wsl-search"><Search aria-hidden="true" /><span className="sr-only">Search workspaces</span><input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search workspaces" autoComplete="off" />{!isPhone && <kbd aria-hidden="true">/</kbd>}</label>

  return <main className={`workspace-manager-page${isCreatingWorkspace ? ' workspace-create-mode' : ' wsl-page'}`}>
    {!isCreatingWorkspace && !isPhone && <aside className="wsl-sidebar" aria-label="Workspace navigation">
      <a className="wordmark wsl-sidebar-brand" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
      {search}
      <nav className="wsl-nav" aria-label="Sections">
        <a href="#wsl-workspaces" className="is-active" aria-current="page"><Building2 aria-hidden="true" />Workspaces<span>{workspaces.length}</span></a>
        {invites.length > 0 && <a href="#wsl-invitations"><Mail aria-hidden="true" />Invitations<span>{invites.length}</span></a>}
      </nav>
      <ShellFooter layout="expanded" />
    </aside>}
    {!isCreatingWorkspace && isPhone && <header className="workspace-manager-topbar">
      <a className="wordmark" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
      <div className="workspace-manager-account"><ShellFooter layout="bar" /></div>
    </header>}

    <div className={isCreatingWorkspace ? 'wsl-passthrough' : 'wsl-inset'}>
    <AnimatePresence mode="wait" initial={false}>
    {isCreatingWorkspace ? <motion.section key="create-workspace" className="workspace-create-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-6px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}>
      <button className="workspace-create-back" type="button" onClick={() => { setIsCreatingWorkspace(false); setCreateError(''); setCameBack(true) }}><ArrowLeft aria-hidden="true" /> Back to workspaces</button>
      <h1>Create your workspace</h1>
      <p className="workspace-create-lede">Give your team a shared home for policies, labels, and the work that keeps everything secure.</p>
      <form className="workspace-create-form" onSubmit={(event) => void submitCreateWorkspace(event)}>
        <label htmlFor="workspace-create-name">Workspace name</label>
        <Input id="workspace-create-name" autoFocus required maxLength={100} value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} placeholder={WORKSPACE_NAME_PLACEHOLDER} aria-describedby="workspace-create-hint" />
        <p id="workspace-create-hint" className="workspace-field-hint">{WORKSPACE_NAME_HINT}<WorkspaceNameCounter length={workspaceName.length} /></p>
        {createError && <p className="workspace-create-error" role="alert">{createError}</p>}
        <Button className="primary-action" type="submit" disabled={isMutating || !workspaceName.trim()}>{isMutating ? 'Creating workspace…' : 'Create workspace'}<ArrowRight data-icon="inline-end" /></Button>
      </form>
      <p className="workspace-create-account">Signed in as {user?.email}</p>
    </motion.section> : <motion.section key="workspace-picker" className="workspace-manager-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-6px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}>
      <div className="workspace-manager-heading">
        <div id="wsl-workspaces"><h1>Workspaces</h1><p>{isLoading ? 'Loading your workspaces…' : `You’re in ${workspaces.length} ${workspaces.length === 1 ? 'workspace' : 'workspaces'}.`}</p></div>
        <div className="workspace-manager-heading-actions wsl-header-actions">
          <AddWorkspace onCreate={startCreate} onJoin={join} onOpenWorkspace={enterWorkspace} isMutating={isMutating} autoFocus={cameBack} joinOpen={joinOpen} onJoinOpenChange={setJoinOpen} />
        </div>
      </div>

      {githubReturnFailed && <StateNotice kind="error" message="GitHub wasn’t connected. To try again, open your workspace and choose Connect GitHub on its Repositories page." action={{ label: 'Dismiss', onClick: () => setParams(withoutGithubCallback, { replace: true }) }} className="wsl-github-notice" />}
      {accessNotice && <Alert variant="destructive" className="wsl-access-notice"><AlertDescription>{accessNotice}</AlertDescription></Alert>}

      {isPhone && search}
      <div id="wsl-invitations"><WorkspaceInviteList className="workspace-manager-invites" /></div>

      <WorkspaceList workspaces={workspaces} query={query} onClearQuery={() => setQuery('')} isLoading={isLoading} onOpen={enterWorkspace} leaveWorkspace={leaveWorkspace} onCreate={startCreate} onJoin={() => setJoinOpen(true)} onOpenSettings={(workspaceId, section) => { enterWorkspace(workspaceId); navigate(withWorkspaceId(`/workspace-management?section=${section}`, workspaceId)) }} />
    </motion.section>}
    </AnimatePresence>
    </div>

  </main>
}

function message(error: unknown) { return error instanceof Error ? error.message : 'Something went wrong. Try again.' }
