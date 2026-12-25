import { useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { ExternalLink } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ConnectGithubDialog } from '@/components/github/connect-github-dialog'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { postManifestToGithub } from '@/libs/repositories/github-manifest'
import { formatLongDate, formatTimeOnly } from '@/libs/platform/format'
import { safeHttpsUrl } from '@/libs/platform/urls'
import {
  isForbiddenError,
  usePlatformGithub,
  useStartPlatformGithubManifest,
} from '@/libs/platform/hooks'
import type { PlatformGithubInfo } from '@/libs/platform/types'
import { useGithubAppVisibility } from '@/libs/repositories/hooks'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'
import '@/components/settings/settings-button.css'

export default function AdminGithubSection() {
  const section = sectionById('admin-github')
  const query = usePlatformGithub()
  const manifestMutation = useStartPlatformGithubManifest()
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const [connectOpen, setConnectOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [confirmSlug, setConfirmSlug] = useState('')
  const [replaceError, setReplaceError] = useState<string | null>(null)
  const replaceTriggerRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  if (query.isError && isForbiddenError(query.error)) {
    return <AdminLostAccess />
  }

  const data = query.data
  const appSlug = data?.app?.slug ?? ''
  const slugMatched = Boolean(appSlug) && confirmSlug === appSlug
  const result = params.get('github-result')
  // GitHub just sent the owner back saying it worked: until the server agrees, this is neither done nor failed.
  const cameBack = result === 'connected' || result === 'already_connected'
  const unconfirmed = cameBack && !data?.connected
  const resultText = unconfirmed ? null : result === 'connected' ? 'GitHub App connected.' : result === 'already_connected'
    ? 'A GitHub App is already connected. Check the connection below.' : result === 'cancelled'
      ? 'You cancelled on GitHub. Nothing was changed.' : result === 'expired'
        ? 'The GitHub link expired. Start again from this section.' : result === 'github_error'
          ? 'GitHub couldn’t finish connecting the app. Try again from this section.' : null

  function openReplaceDialog() {
    setConfirmSlug('')
    setReplaceError(null)
    setReplaceOpen(true)
  }

  async function handleReplace() {
    if (!data?.app || !slugMatched || manifestMutation.isPending) return
    setReplaceError(null)
    try {
      const target = data.target?.type === 'Organization' ? 'organization' : 'personal'
      const result = await manifestMutation.mutateAsync({
        target,
        organization: target === 'organization' ? data.target?.login : undefined,
        replace: true,
        confirmSlug: data.app.slug,
      })
      if (result.postUrl) {
        postManifestToGithub(
          result.postUrl,
          typeof result.manifest === 'string' ? result.manifest : JSON.stringify(result.manifest),
        )
      } else {
        setReplaceOpen(false)
      }
    } catch (error) {
      if (isForbiddenError(error)) {
        setReplaceOpen(false)
        return
      }
      setReplaceError(error instanceof Error ? error.message : 'Couldn’t start GitHub App replacement.')
    }
  }

  return <>
    <SectionHeader section={section} />
    {resultText && <div className="adm-block adm-act">
      <p role="status">{resultText}</p>
      <div className="adm-act-btns"><Button type="button" variant="ghost" size="sm" onClick={() => setParams((current) => {
        const next = new URLSearchParams(current)
        next.delete('github-result')
        return next
      }, { replace: true, state })}>Dismiss</Button></div>
    </div>}

    {query.isPending || (unconfirmed && query.isFetching && !query.isError) ? (
      <div className="adm-skeleton" aria-busy="true">
        {cameBack ? <p role="status" className="adm-muted">Finishing the connection…</p> : <span className="sr-only">Loading GitHub App</span>}
        <Skeleton className="adm-skeleton-bar" style={{ width: '28%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '50%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '40%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '62%' }} />
      </div>
    ) : query.isError || !data ? (
      <PlainState
        role="alert"
        title="Couldn’t load GitHub App"
        body="Check your connection and try again."
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>}
      />
    ) : unconfirmed ? (
      <PlainState
        role="status"
        title="Finishing the connection…"
        body="GitHub said the app was created, but it isn’t showing here yet."
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Check again</Button>}
      />
    ) : !data.connected ? (
      <PlainState
        title="GitHub isn’t connected"
        body="Connect a GitHub App so Zentra can review pull requests. Policies work without it."
        action={
          <Button
            type="button"
            size="sm"
            className="settings-button settings-button-primary settings-button-sm"
            onClick={() => setConnectOpen(true)}
          >
            Connect GitHub
          </Button>
        }
      />
    ) : (
      <>
        {data.checkError && (
          <div className="adm-block">
            <div className="adm-act">
              <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />Couldn’t reach GitHub</span>
              <p className="adm-act-lead">
                Showing what Zentra knew at {formatTimeOnly(data.checkedAt) || 'the last check'}.
              </p>
              <div className="adm-act-btns">
                <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                  {query.isFetching ? 'Checking…' : 'Try again'}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className={data.checkError ? 'adm-block adm-dimmed' : 'adm-block'}>
          <ConnectionRows data={data} />
        </div>

        <SettingsSection
          id="adm-github-replace"
          headingLevel="h3"
          title="Replace the GitHub App"
          description={data.canReplace
            ? 'Creates a new app. Every workspace has to connect its repositories again.'
            : ''}
        >
          <div id="settings-row-github-replace" className="adm-act">
            {!data.canReplace && (
              <p id="adm-replace-disabled-reason" className="adm-muted">
                This app is set in the server’s settings (<code className="adm-code">GITHUB_APP_ID</code>), so it can’t be replaced here.
              </p>
            )}
            <div className="adm-act-btns">
              <Button
                ref={replaceTriggerRef}
                type="button"
                variant="outline"
                size="sm"
                disabled={!data.canReplace}
                aria-describedby={!data.canReplace ? 'adm-replace-disabled-reason' : undefined}
                onClick={openReplaceDialog}
              >
                Replace GitHub App…
              </Button>
            </div>
          </div>
        </SettingsSection>
      </>
    )}

    <RecentChanges area="github" />

    {connectOpen && <ConnectGithubDialog
      open
      onClose={() => setConnectOpen(false)}
      aboveSettings
      onStartManifest={(input) => manifestMutation.mutateAsync(input)}
    />}
    <GithubReturnDialog headingId="so-heading-admin-github" canRetry={data?.connected === false} onStartManifest={(input) => manifestMutation.mutateAsync(input)} />

    <AlertDialog open={replaceOpen} onOpenChange={(next) => { if (!manifestMutation.isPending) setReplaceOpen(next) }}>
      <AlertDialogContent
        initialFocus={cancelButtonRef}
        finalFocus={replaceTriggerRef}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Replace the GitHub App?</AlertDialogTitle>
          <AlertDialogDescription>
            Zentra creates a new GitHub App and stops using <strong>{data?.app?.name ?? appSlug}</strong>. Repositories in every workspace stop syncing until their owners connect them again. The old app stays on GitHub until you delete it there.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="adm-dialog-field">
          <label htmlFor="adm-replace-slug">
            Type <span className="adm-mono">{appSlug}</span> to confirm
          </label>
          <Input
            id="adm-replace-slug"
            value={confirmSlug}
            disabled={manifestMutation.isPending}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => {
              setConfirmSlug(event.target.value)
              if (replaceError) setReplaceError(null)
            }}
          />
          {replaceError && <p className="adm-field-error" role="alert">{replaceError}</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelButtonRef} disabled={manifestMutation.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!slugMatched || manifestMutation.isPending}
            onClick={() => void handleReplace()}
          >
            {manifestMutation.isPending ? 'Opening GitHub…' : 'Replace GitHub App'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function ConnectionRows({ data }: { data: PlatformGithubInfo }) {
  const manageUrl = safeHttpsUrl(data.manageUrl) ?? safeHttpsUrl(data.app?.url)
  return <>
    <SettingsRow rowId="github-connection" label="Connection">
      <div className="adm-col">
        <span className="adm-status is-ok"><i aria-hidden="true" />Connected</span>
      </div>
    </SettingsRow>
    {data.app && (
      <SettingsRow label="App">
        <div className="adm-inline">
          <strong>{data.app.name}</strong>
          {manageUrl && (
            <a className="adm-link" href={manageUrl} target="_blank" rel="noopener noreferrer">
              Manage on GitHub
              <ExternalLink aria-hidden="true" strokeWidth={1.75} />
            </a>
          )}
        </div>
      </SettingsRow>
    )}
    <SettingsRow rowId="github-visibility" label="Who can install it">
      <InstallAccess data={data} />
    </SettingsRow>
    {data.app?.createdAt && (
      <SettingsRow label="Connected on">
        <span className="so-tabular">{formatLongDate(data.app.createdAt)}</span>
      </SettingsRow>
    )}
  </>
}

/** A private App can only be installed on the account it is registered under. GitHub has no API to change that. */
function InstallAccess({ data }: { data: PlatformGithubInfo }) {
  const { visibility, isChecking, recheck } = useGithubAppVisibility()
  if (visibility === null) return <span className="adm-muted">Checking…</span>
  if (visibility === 'public') return <span>Any GitHub account</span>
  const settingsUrl = safeHttpsUrl(data.manageUrl)
  const advancedUrl = settingsUrl?.endsWith('/permissions') ? settingsUrl.replace(/permissions$/, 'advanced') : settingsUrl
  return <div className="adm-col">
    {visibility === 'private' ? <>
      <strong>Only {data.target?.login ?? 'the account that owns it'} can install this app</strong>
      <p className="adm-muted" style={{ marginTop: 6 }}>Workspace owners can’t connect their own accounts. In the app’s Advanced settings on GitHub, click <strong>Make public</strong>.</p>
      {advancedUrl && (
        <a className="adm-link" style={{ marginTop: 8 }} href={advancedUrl} target="_blank" rel="noopener noreferrer">
          Open Advanced settings on GitHub
          <ExternalLink aria-hidden="true" strokeWidth={1.75} />
        </a>
      )}
    </> : <>
      <span>Couldn’t check</span>
      <p className="adm-muted" style={{ marginTop: 6 }}>GitHub didn’t say. It may be rate limiting or unreachable.</p>
    </>}
    <div className="adm-act-btns" style={{ marginTop: 10 }}>
      <Button type="button" variant="outline" size="sm" disabled={isChecking} onClick={recheck}>{isChecking ? 'Checking…' : 'Check again'}</Button>
    </div>
  </div>
}
