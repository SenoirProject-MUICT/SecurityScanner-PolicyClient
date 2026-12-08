import { useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { AlertCircle, ArrowLeft, ArrowRight, Building2, KeyRound, LogOut, ShieldAlert } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/stores/auth-store'
import type { useWorkspaces } from '@/libs/workspaces/hooks'
import { useAuthMutations } from '@/libs/auth/hooks'
import { BrandLogo } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { JOIN_CODE_HINT, JOIN_CODE_PLACEHOLDER, WORKSPACE_NAME_HINT, WORKSPACE_NAME_PLACEHOLDER } from '@/constants/workspace-form'

type SetupMode = 'create' | 'join'

type WorkspaceSetupProps = Pick<ReturnType<typeof useWorkspaces>, 'createWorkspace' | 'joinWorkspace' | 'isMutating'> & {
  loadError?: string
  onRetry: ReturnType<typeof useWorkspaces>['refetch']
}

export function WorkspaceSetupPage({ loadError = '', createWorkspace, joinWorkspace, onRetry, isMutating }: WorkspaceSetupProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { signOut, isPending: isSigningOut } = useAuthMutations()
  const inputRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<SetupMode | null>(null)
  const [previousMode, setPreviousMode] = useState<SetupMode | null>(null)
  const [workspaceName, setWorkspaceName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [submitError, setSubmitError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitError('')
    try {
      if (mode === 'create') { await createWorkspace(workspaceName.trim()); toast.success('Workspace created') }
      else if (mode === 'join') { await joinWorkspace(joinCode.trim()); toast.success('Workspace joined') }
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : 'Could not update workspace access. Try again.')
      // The disabled submit button drops focus; put it back where the fix happens.
      inputRef.current?.focus()
    }
  }

  async function handleSignOut() {
    try { await signOut(); navigate('/login', { replace: true }) }
    catch (cause) { toast.error('Could not sign out', { description: cause instanceof Error ? cause.message : 'Try again.' }) }
  }

  return <main className="workspace-setup-page">
    <a className="wordmark" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
    <section className="workspace-setup-content">
      <span className="workspace-setup-mark"><Building2 aria-hidden="true" /></span>
      <p className="section-eyebrow">{loadError || !user?.name ? 'YOUR TEAM SPACE' : `WELCOME, ${user.name.trim().split(/\s+/)[0].toUpperCase()}`}</p>
      <h1>{loadError ? 'We couldn’t load your workspaces' : 'Set up your workspace'}</h1>
      <p className="workspace-setup-lede">{loadError ? 'Your account is fine. Try again in a moment.' : 'A workspace is where your team keeps its policies. Start one, or join your team’s with a code.'}</p>

      {loadError ? <Card className="workspace-setup-error"><CardContent><Alert variant="destructive"><AlertDescription>{loadError}</AlertDescription></Alert><Button variant="outline" disabled={isMutating} onClick={() => void onRetry()}>Try again</Button></CardContent></Card> : mode ? <Card className="workspace-setup-form-card"><CardContent>
        <button className="workspace-setup-back" type="button" onClick={() => { setPreviousMode(mode); setMode(null); setSubmitError('') }}><ArrowLeft aria-hidden="true" /> Back to options</button>
        <h2>{mode === 'create' ? 'Create a workspace' : 'Join a workspace'}</h2>
        <p>{mode === 'create' ? 'You’ll be its admin and can invite your team.' : 'Enter the time-limited code a workspace admin shared with you.'}</p>
        {submitError && <Alert variant="destructive" className="workspace-setup-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{submitError}</AlertDescription></Alert>}
        <form onSubmit={(event) => void submit(event)}>
          <div className="workspace-setup-field">
          <label htmlFor="workspace-setup-input">{mode === 'create' ? 'Workspace name' : 'Join code'}</label>
          {mode === 'create'
            ? <Input key="name" ref={inputRef} id="workspace-setup-input" autoFocus required maxLength={100} value={workspaceName} onChange={(event) => { setWorkspaceName(event.target.value); setSubmitError('') }} placeholder={WORKSPACE_NAME_PLACEHOLDER} aria-describedby="workspace-setup-hint" />
            : <Input key="code" ref={inputRef} id="workspace-setup-input" autoFocus required maxLength={40} autoCapitalize="characters" autoComplete="off" spellCheck={false} value={joinCode} onChange={(event) => { setJoinCode(event.target.value.toUpperCase()); setSubmitError('') }} placeholder={JOIN_CODE_PLACEHOLDER} aria-invalid={Boolean(submitError)} aria-describedby="workspace-setup-hint" />}
          <p id="workspace-setup-hint" className="workspace-field-hint">{mode === 'create' ? WORKSPACE_NAME_HINT : JOIN_CODE_HINT}</p>
          </div>
          <Button className="primary-action workspace-setup-submit" type="submit" disabled={isMutating || (mode === 'create' ? !workspaceName.trim() : !joinCode.trim())}>{isMutating ? (mode === 'create' ? 'Creating workspace…' : 'Joining…') : mode === 'create' ? 'Create workspace' : 'Join workspace'}<ArrowRight aria-hidden="true" /></Button>
        </form>
      </CardContent></Card> : <div className="workspace-setup-options">
        <button type="button" className="workspace-setup-option" autoFocus={previousMode === 'create'} onClick={() => setMode('create')}><span className="workspace-setup-option-icon"><Building2 aria-hidden="true" /></span><span><strong>Create a workspace</strong><small>Start a new shared space and become its admin.</small></span><ArrowRight className="workspace-setup-option-arrow" aria-hidden="true" /></button>
        <button type="button" className="workspace-setup-option" autoFocus={previousMode === 'join'} onClick={() => setMode('join')}><span className="workspace-setup-option-icon"><KeyRound aria-hidden="true" /></span><span><strong>Join with a code</strong><small>Use a code shared by an existing workspace admin.</small></span><ArrowRight className="workspace-setup-option-arrow" aria-hidden="true" /></button>
      </div>}
      <p className="workspace-setup-account">Signed in as {user?.email} · <button type="button" className="workspace-setup-signout" disabled={isSigningOut} onClick={() => void handleSignOut()}>{isSigningOut ? 'Signing out…' : 'Sign out'}</button></p>
    </section>
  </main>
}

export function WorkspaceAccessDeniedPage({ onRetry }: { onRetry: WorkspaceSetupProps['onRetry'] }) {
  const navigate = useNavigate()
  const { signOut, isPending } = useAuthMutations()
  const [retrying, setRetrying] = useState(false)
  const [signOutError, setSignOutError] = useState('')

  async function retryAccess() {
    setRetrying(true)
    try { await onRetry() } finally { setRetrying(false) }
  }

  async function handleSignOut() {
    setSignOutError('')
    try { await signOut(); navigate('/login', { replace: true }) }
    catch (cause) { setSignOutError(cause instanceof Error ? cause.message : 'Could not sign out. Try again.') }
  }

  return <main className="workspace-setup-page">
    <a className="wordmark" href="/" aria-label={`${BRAND.name} home`}><BrandLogo /></a>
    <section className="workspace-setup-content workspace-access-denied">
      <span className="workspace-setup-mark"><ShieldAlert aria-hidden="true" /></span>
      <p className="section-eyebrow">WORKSPACE ACCESS</p>
      <h1>Access is disabled</h1>
      <p className="workspace-setup-lede">A workspace admin needs to reactivate your membership. Once they do, check your access again.</p>
      {signOutError && <Alert variant="destructive" className="workspace-setup-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{signOutError}</AlertDescription></Alert>}
      <div className="workspace-access-actions">
        <Button className="workspace-check-access" variant="outline" focusableWhenDisabled disabled={retrying} onClick={() => void retryAccess()}>{retrying ? 'Checking access…' : 'Check access'}</Button>
        <Button className="primary-action" disabled={isPending} onClick={() => void handleSignOut()}><LogOut data-icon="inline-start" />{isPending ? 'Signing out…' : 'Sign out'}</Button>
      </div>
    </section>
  </main>
}
