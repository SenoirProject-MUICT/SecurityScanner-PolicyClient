import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetTitle } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { organizationError } from '@/libs/repositories/github-login'
import { postManifestToGithub } from '@/libs/repositories/github-manifest'
import { useStartGithubApp } from '@/libs/repositories/hooks'
import type { GithubAppStatus, GithubAppTarget } from '@/libs/repositories'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './connect-github-dialog.css'

export type GithubReturnError = { title: string; message: string }

type ConnectGithubDialogProps = {
  open: boolean
  /** Called when the dialog closes: dismissed (Not now, X, Esc, scrim) or done with a result. */
  onClose: (why: 'dismissed' | 'done') => void
  /** Called when Continue is chosen and the form is valid, before GitHub is contacted. */
  onContinue?: () => void
  /** Shows the error step first, with the reason GitHub sent the user back with. */
  returnError?: GithubReturnError | null
  /** An App exists and the person has agreed to replace it. */
  confirmReplace?: boolean
  initialTarget?: GithubAppTarget
  /** Moves focus here when the dialog closes; the first-entry case uses the main content. */
  restoreFocus?: () => void
  /** Override manifest start (e.g. POST /platform/github/app/manifest in Administration). */
  onStartManifest?: (input: { target: GithubAppTarget; organization?: string }) => Promise<{ postUrl: string; manifest: unknown }>
  /** Lift the picker above the Settings overlay. */
  aboveSettings?: boolean
  /** Explain a callback without offering a retry to someone who cannot connect GitHub. */
  readOnly?: boolean
}

type Step = 'picker' | 'error' | 'result'

type GithubPickerProps = ConnectGithubDialogProps & {
  workspaceId?: string
  workspaceStart?: ReturnType<typeof useStartGithubApp>
}

export function ConnectGithubDialog(props: ConnectGithubDialogProps) {
  if (props.onStartManifest || props.readOnly) return <GithubPicker {...props} />
  return <WorkspaceGithubPicker {...props} />
}

function WorkspaceGithubPicker(props: ConnectGithubDialogProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const workspaceStart = useStartGithubApp()
  return <GithubPicker {...props} workspaceId={workspaceId} workspaceStart={workspaceStart} />
}

function GithubPicker({ open, onClose, onContinue, returnError = null, confirmReplace = false, initialTarget = 'personal', restoreFocus, onStartManifest, aboveSettings = false, readOnly = false, workspaceId = '', workspaceStart }: GithubPickerProps) {
  const isMobile = useIsMobile()
  const [step, setStep] = useState<Step>(returnError ? 'error' : 'picker')
  const [target, setTarget] = useState<GithubAppTarget>(initialTarget)
  const [organization, setOrganization] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [isLeaving, setIsLeaving] = useState(false)
  const [connected, setConnected] = useState<GithubAppStatus | null>(null)
  const personalRef = useRef<HTMLInputElement>(null)
  const organizationRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const primaryRef = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const busy = Boolean(workspaceStart?.isStarting) || isLeaving

  // Coming back with the browser's Back button can restore this page as it was left.
  useEffect(() => {
    const restore = () => setIsLeaving(false)
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])

  // A result step puts focus on its main action, as the picker puts it on the selected radio.
  useEffect(() => { if (step !== 'picker') primaryRef.current?.focus() }, [step])

  function close(why: 'dismissed' | 'done') {
    onClose(why)
    restoreFocus?.()
  }

  async function submit() {
    if (busy) return
    if (target === 'organization') {
      const problem = organizationError(organization)
      setFieldError(problem)
      if (problem) { nameRef.current?.focus(); return }
    }
    setStartError(null)
    onContinue?.()
    try {
      if (onStartManifest) {
        const result = await onStartManifest({ target, organization: target === 'organization' ? organization.trim() : undefined })
        if (result.postUrl) {
          setIsLeaving(true)
          postManifestToGithub(result.postUrl, typeof result.manifest === 'string' ? result.manifest : JSON.stringify(result.manifest))
        } else {
          close('done')
        }
        return
      }
      if (!workspaceStart) return
      const result = await workspaceStart.start({ target, organization: target === 'organization' ? organization.trim() : undefined, confirmReplace })
      if (result.kind === 'form') {
        setIsLeaving(true)
        postManifestToGithub(result.postUrl, result.manifest)
      } else {
        setConnected(result.status)
        setStep('result')
      }
    } catch (cause) {
      setStartError(cause instanceof Error && cause.message ? cause.message : 'Check your connection and try again.')
      setStep('picker')
    }
  }

  function tryAgain() {
    setStartError(null)
    setStep('picker')
  }

  const title = step === 'result' ? 'GitHub is connected' : step === 'error' ? 'GitHub didn’t finish' : confirmReplace ? 'Replace the GitHub app' : 'Connect GitHub'
  const description = step === 'result'
    ? 'Zentra created its GitHub app and it is installed. Next, link repositories to this workspace so their pull requests show up in Code review.'
    : step === 'error'
      ? 'Nothing was saved, so you can try again.'
      : confirmReplace
        ? 'Zentra will create a new GitHub app and use it instead of the current one. Repositories linked through the old app stop syncing until they are connected again.'
        : 'Zentra can review pull requests against your policies. This is optional, and you can do it later in Settings.'

  const content: ReactNode = step === 'picker'
    ? <>
      <fieldset className="connect-github-choices" disabled={busy}>
        <legend className="sr-only">Where should Zentra connect?</legend>
        <label className="connect-github-choice" data-selected={target === 'personal'}>
          <input ref={personalRef} type="radio" name="github-target" value="personal" checked={target === 'personal'} onChange={() => { setTarget('personal'); setFieldError(null) }} />
          <span className="connect-github-choice-copy"><strong>My personal account</strong><span>Repositories you own.</span></span>
        </label>
        <label className="connect-github-choice" data-selected={target === 'organization'}>
          <input ref={organizationRef} type="radio" name="github-target" value="organization" checked={target === 'organization'} onChange={() => { setTarget('organization'); window.requestAnimationFrame(() => nameRef.current?.focus()) }} />
          <span className="connect-github-choice-copy"><strong>An organization</strong><span>Repositories in an organization you own or manage.</span></span>
        </label>
      </fieldset>
      {target === 'organization' && <div className="connect-github-org">
        <label htmlFor="github-organization">Organization name</label>
        <div className="connect-github-input" data-invalid={fieldError ? 'true' : undefined}>
          <span aria-hidden="true">github.com/</span>
          <input
            ref={nameRef} id="github-organization" value={organization} disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false}
            aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'github-organization-error github-organization-help' : 'github-organization-help'}
            onChange={(event) => { setOrganization(event.target.value); if (fieldError) setFieldError(null) }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submit() } }}
          />
        </div>
        <span id="github-organization-help" className="sr-only">github.com slash, then the organization’s name. </span>
        {fieldError && <p id="github-organization-error" role="alert" className="connect-github-error-text">{fieldError}</p>}
        <p className="connect-github-help">An organization owner may need to approve the app on GitHub.</p>
      </div>}
      {startError && <div role="alert" className="connect-github-alert"><strong>Couldn’t start the GitHub connection.</strong> <span>{startError}</span></div>}
      <p className="connect-github-fine">GitHub opens in this tab. You’ll create the Zentra app, choose repositories, then come back here.</p>
    </>
    : step === 'error'
      ? <div role="alert" className="connect-github-alert"><strong>{returnError?.title}</strong> <span>{returnError?.message}</span></div>
      : <div className="connect-github-summary">
        <strong>{connected?.target?.login}</strong>
        <span className="connect-github-pill">{connected?.target?.type === 'organization' ? 'Organization' : 'Personal'}</span>
        <span className="connect-github-summary-app">GitHub app: {connected?.appName ?? connected?.appSlug}</span>
      </div>

  const footer = step === 'picker'
    ? <>
      <Button ref={primaryRef} type="button" className="connect-github-primary" aria-busy={busy || undefined} disabled={busy} focusableWhenDisabled onClick={() => void submit()}>
        {busy ? <><LoaderCircle className="connect-github-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</> : 'Continue to GitHub'}
      </Button>
      <Button type="button" variant="ghost" className="connect-github-secondary" disabled={busy} onClick={() => close('dismissed')}>Not now</Button>
    </>
    : step === 'error'
      ? <>
        {!readOnly && <Button ref={primaryRef} type="button" className="connect-github-primary" onClick={tryAgain}>Try again</Button>}
        <Button ref={readOnly ? primaryRef : undefined} type="button" variant={readOnly ? 'default' : 'ghost'} className={readOnly ? 'connect-github-primary' : 'connect-github-secondary'} onClick={() => close('dismissed')}>Close</Button>
      </>
      : <>
        <Button ref={primaryRef} className="connect-github-primary" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />} onClick={() => onClose('done')}>Link repositories</Button>
        <Button type="button" variant="ghost" className="connect-github-secondary" onClick={() => close('done')}>Done</Button>
      </>

  // Closing while the page is on its way to GitHub would leave the redirect half-cancelled.
  const handleOpenChange = (next: boolean) => { if (!next && !busy) close(step === 'result' ? 'done' : 'dismissed') }
  const initialFocus = step === 'picker' ? (target === 'personal' ? personalRef : organizationRef) : primaryRef
  const heading = <>
    {isMobile
      ? <><SheetTitle className="connect-github-title">{title}</SheetTitle><SheetDescription className="connect-github-description">{description}</SheetDescription></>
      : <><DialogTitle className="connect-github-title">{title}</DialogTitle><DialogDescription className="connect-github-description">{description}</DialogDescription></>}
  </>

  if (isMobile) {
    return <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="bottom" layer={aboveSettings ? 'dialog' : 'sheet'} showCloseButton={false} initialFocus={initialFocus} className="connect-github-sheet">
        <span className="connect-github-handle" aria-hidden="true" />
        {heading}
        <div className="connect-github-body">{content}</div>
        <SheetFooter className="connect-github-footer">{footer}</SheetFooter>
      </SheetContent>
    </Sheet>
  }
  return <Dialog open={open} onOpenChange={handleOpenChange}>
    <DialogContent
      showCloseButton={!busy}
      initialFocus={initialFocus}
      overlayClassName={aboveSettings ? 'z-(--z-alert)' : undefined}
      className={`connect-github-dialog${aboveSettings ? ' z-(--z-alert)' : ''}`}
    >
      {heading}
      <div className="connect-github-body">{content}</div>
      <DialogFooter className="connect-github-footer">{footer}</DialogFooter>
    </DialogContent>
  </Dialog>
}
