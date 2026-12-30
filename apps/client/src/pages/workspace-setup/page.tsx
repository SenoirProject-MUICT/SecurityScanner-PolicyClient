import { useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { AlertCircle, ArrowLeft, ArrowRight, LogOut } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { StateNotice } from '@/components/state-view/state-view'
import { parseGithubCallback, withoutGithubCallback } from '@/libs/repositories/callback'
import { useAuth } from '@/stores/auth-store'
import type { useWorkspaces } from '@/libs/workspaces/hooks'
import { useAuthMutations } from '@/libs/auth/hooks'
import { BrandLogo } from '@/components/brand-logo'
import { WorkspaceNameCounter } from '@/components/workspace-name-counter'
import { BRAND } from '@/constants/brand'

type SetupMode = 'create' | 'join'

type WorkspaceSetupProps = Pick<ReturnType<typeof useWorkspaces>, 'createWorkspace' | 'joinWorkspace' | 'isMutating'> & {
  loadError?: string
  accessNotice?: string | null
  onRetry: ReturnType<typeof useWorkspaces>['refetch']
}

export function WorkspaceSetupPage({ loadError = '', accessNotice, createWorkspace, joinWorkspace, onRetry, isMutating }: WorkspaceSetupProps) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const navigate = useNavigate()
  // As on the Workspaces page: a GitHub return that names no workspace, with fixed words only.
  const [params, setParams] = useSearchParams()
  const githubReturnFailed = parseGithubCallback(params)?.kind === 'error'
  const { signOut, isPending: isSigningOut } = useAuthMutations()
  const inputRef = useRef<HTMLInputElement>(null)
  // React state updates on the next render; Enter plus a click, or a quick double-click, would slip past `disabled`.
  const submitLockRef = useRef(false)
  const [mode, setMode] = useState<SetupMode | null>(null)
  const [previousMode, setPreviousMode] = useState<SetupMode | null>(null)
  const [workspaceName, setWorkspaceName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [submitError, setSubmitError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLockRef.current) return
    submitLockRef.current = true
    setSubmitError('')
    try {
      if (mode === 'create') { await createWorkspace(workspaceName.trim()); toast.success(t('workspaces.setup.createdToast')) }
      else if (mode === 'join') { await joinWorkspace(joinCode.trim()); toast.success(t('workspaces.setup.joinedToast')) }
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : t('workspaces.setup.errorUpdateAccess'))
      // The disabled submit button drops focus; put it back where the fix happens.
      inputRef.current?.focus()
    } finally { submitLockRef.current = false }
  }

  async function handleSignOut() {
    try { await signOut(); navigate('/login', { replace: true }) }
    catch (cause) { toast.error(t('shell.signOutError'), { description: cause instanceof Error ? cause.message : t('workspaces.setup.signOutErrorGeneric') }) }
  }

  return <main className="workspace-setup-page">
    <a className="wordmark" href="/" aria-label={t('workspaces.homeAria', { name: BRAND.name })}><BrandLogo /></a>
    <section className="workspace-setup-content">
      <h1>{loadError ? t('workspaces.setup.loadErrorTitle') : t('workspaces.setup.title')}</h1>
      <p className="workspace-setup-lede">{loadError ? t('workspaces.setup.loadErrorLede') : t('workspaces.setup.lede')}</p>
      {!loadError && githubReturnFailed && <StateNotice kind="error" message={t('workspaces.setup.githubError')} action={{ label: t('workspaces.dismiss'), onClick: () => setParams(withoutGithubCallback, { replace: true }) }} className="workspace-setup-github-notice" />}
      {!loadError && accessNotice && <Alert variant="destructive" className="workspace-setup-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{accessNotice}</AlertDescription></Alert>}

      {loadError ? <Card className="workspace-setup-error"><CardContent><Alert variant="destructive"><AlertDescription>{loadError}</AlertDescription></Alert><Button variant="outline" disabled={isMutating} onClick={() => void onRetry()}>{t('workspaces.setup.tryAgain')}</Button></CardContent></Card> : mode ? <Card className="workspace-setup-form-card"><CardContent>
        <button className="workspace-setup-back" type="button" onClick={() => { setPreviousMode(mode); setMode(null); setSubmitError('') }}><ArrowLeft aria-hidden="true" /> {t('workspaces.setup.backToOptions')}</button>
        <h2>{mode === 'create' ? t('workspaces.setup.createTitle') : t('workspaces.setup.joinTitle')}</h2>
        <p>{mode === 'create' ? t('workspaces.setup.createBody') : t('workspaces.setup.joinBody')}</p>
        {submitError && <Alert variant="destructive" className="workspace-setup-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{submitError}</AlertDescription></Alert>}
        <form onSubmit={(event) => void submit(event)}>
          <div className="workspace-setup-field">
          <label htmlFor="workspace-setup-input">{mode === 'create' ? t('workspaces.setup.labelWorkspaceName') : t('workspaces.setup.labelJoinCode')}</label>
          {mode === 'create'
            ? <Input key="name" ref={inputRef} id="workspace-setup-input" autoFocus required maxLength={100} value={workspaceName} onChange={(event) => { setWorkspaceName(event.target.value); setSubmitError('') }} placeholder={t('workspaces.namePlaceholder')} aria-describedby="workspace-setup-hint" />
            : <Input key="code" ref={inputRef} id="workspace-setup-input" autoFocus required maxLength={40} autoCapitalize="characters" autoComplete="off" spellCheck={false} value={joinCode} onChange={(event) => { setJoinCode(event.target.value.toUpperCase()); setSubmitError('') }} placeholder={t('workspaces.join.placeholder')} aria-invalid={Boolean(submitError)} aria-describedby="workspace-setup-hint" />}
          <p id="workspace-setup-hint" className="workspace-field-hint">{mode === 'create' ? <>{t('workspaces.nameHint')}<WorkspaceNameCounter length={workspaceName.length} /></> : t('workspaces.join.hint')}</p>
          </div>
          <Button size="page" className="primary-action workspace-setup-submit" type="submit" disabled={isMutating || (mode === 'create' ? !workspaceName.trim() : !joinCode.trim())}>{isMutating ? (mode === 'create' ? t('workspaces.creating') : t('workspaces.join.joining')) : mode === 'create' ? t('workspaces.create') : t('workspaces.join.join')}<ArrowRight aria-hidden="true" /></Button>
        </form>
      </CardContent></Card> : <>
        <div className="workspace-setup-options">
          <button type="button" className="workspace-setup-option" autoFocus={previousMode === 'create'} onClick={() => setMode('create')}><span><strong>{t('workspaces.setup.createTitle')}</strong><small>{t('workspaces.setup.createOptionBody')}</small></span><ArrowRight className="workspace-setup-option-arrow" aria-hidden="true" /></button>
          <button type="button" className="workspace-setup-option" autoFocus={previousMode === 'join'} onClick={() => setMode('join')}><span><strong>{t('workspaces.setup.joinOptionTitle')}</strong><small>{t('workspaces.setup.joinOptionBody')}</small></span><ArrowRight className="workspace-setup-option-arrow" aria-hidden="true" /></button>
        </div>
      </>}
      <p className="workspace-setup-account">{t('workspaces.signedInAs', { email: user?.email ?? '' })} · <button type="button" className="workspace-setup-signout" disabled={isSigningOut} onClick={() => void handleSignOut()}>{isSigningOut ? t('workspaces.setup.signingOut') : t('workspaces.setup.signOut')}</button></p>
      <p className="workspace-setup-account workspace-setup-deleted-row"><Link className="workspace-setup-deleted" to={{ search: '?settings=deleted-workspaces' }}>{t('workspaces.deletedWorkspaces')}</Link> · {t('workspaces.deletedHint')}</p>
    </section>
  </main>
}

export function WorkspaceAccessDeniedPage({ onRetry }: { onRetry: WorkspaceSetupProps['onRetry'] }) {
  const { t } = useTranslation()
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
    catch (cause) { setSignOutError(cause instanceof Error ? cause.message : t('workspaces.setup.signOutError')) }
  }

  return <main className="workspace-setup-page">
    <a className="wordmark" href="/" aria-label={t('workspaces.homeAria', { name: BRAND.name })}><BrandLogo /></a>
    <section className="workspace-setup-content workspace-access-denied">
      <h1>{t('workspaces.setup.accessDeniedTitle')}</h1>
      <p className="workspace-setup-lede">{t('workspaces.setup.accessDeniedLede')}</p>
      {signOutError && <Alert variant="destructive" className="workspace-setup-alert"><AlertCircle aria-hidden="true" /><AlertDescription>{signOutError}</AlertDescription></Alert>}
      <div className="workspace-access-actions">
        <Button className="workspace-check-access" variant="outline" focusableWhenDisabled disabled={retrying} onClick={() => void retryAccess()}>{retrying ? t('workspaces.setup.checkingAccess') : t('workspaces.setup.checkAccess')}</Button>
        <Button className="primary-action" disabled={isPending} onClick={() => void handleSignOut()}><LogOut data-icon="inline-start" />{isPending ? t('workspaces.setup.signingOut') : t('workspaces.setup.signOut')}</Button>
      </div>
    </section>
  </main>
}
