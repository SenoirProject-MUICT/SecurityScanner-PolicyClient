import { useRef, useState } from 'react'
import { useLocation, useMatches, useSearchParams } from 'react-router'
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
import { formatLongDate, formatRelativeTime, formatTimeOnly } from '@/libs/platform/format'
import { safeHttpsUrl } from '@/libs/platform/urls'
import {
  isForbiddenError,
  usePlatformGithub,
  useStartPlatformGithubManifest,
} from '@/libs/platform/hooks'
import type { GithubProblemKind, GithubSyncProblem, PlatformGithubInfo } from '@/libs/platform/types'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import { WorkspaceInstallation } from './workspace-installation'
import './admin.css'

const PROBLEM_COPY: Record<GithubProblemKind, { title: string; body: string; showAccessLink?: boolean }> = {
  lost_permission: {
    title: 'Lost permission',
    body: 'GitHub answered 403: the app can no longer read them. Usually they were removed from the app’s repository access. Workspace owners see which ones on their Repositories page.',
    showAccessLink: true,
  },
  not_found: {
    title: 'Not found',
    body: 'GitHub answered 404: the repository was deleted, renamed, or moved out of reach. Workspace owners can see which ones on their Repositories page.',
  },
  rate_limited: {
    title: 'Rate limited',
    body: 'GitHub is throttling requests for this app. Syncing resumes automatically once the limit resets.',
  },
  other: {
    title: 'Sync error',
    body: 'Some repositories failed to sync on the last attempt. Workspace owners see the latest status on their Repositories page.',
  },
}

export default function AdminGithubSection() {
  const section = sectionById('admin-github')
  const query = usePlatformGithub()
  const manifestMutation = useStartPlatformGithubManifest()
  const workspaceId = useWorkspaceStore((state) => state.enteredWorkspaceId)
  const matches = useMatches()
  const inWorkspace = Boolean(workspaceId && matches.some((match) => match.params.workspaceId === workspaceId))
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
  const resultText = result === 'connected' ? 'GitHub App connected.' : result === 'already_connected'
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

    {query.isPending ? (
      <div className="adm-skeleton" aria-busy="true">
        <span className="sr-only">Loading GitHub App</span>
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
                Showing what Zentra knew at {formatTimeOnly(data.checkedAt) || 'the last check'}. Sync health may be out of date.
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
          {inWorkspace && <WorkspaceInstallation workspaceId={workspaceId} />}
        </div>

        <SettingsSection
          id="adm-github-sync"
          headingLevel="h3"
          title="Sync health"
          description="Totals across all workspaces. Workspace and repository names stay private."
        >
          {data.sync ? (
            <>
              <SettingsRow rowId="github-sync" label="Last successful sync">
                <span className="so-tabular">{formatRelativeTime(data.sync.lastSuccessAt)}</span>
              </SettingsRow>
              <SettingsRow label="Repositories">
                {data.sync.total === 0 ? (
                  <span className="adm-muted">No repositories linked yet</span>
                ) : (
                  <span className="so-tabular">
                    {data.sync.healthy} syncing
                    {data.sync.failing > 0 && <> · <span className="adm-dtext">{data.sync.failing} failing</span></>}
                  </span>
                )}
              </SettingsRow>
              {data.sync.problems.map((problem) => (
                <ProblemBlock key={problem.kind} problem={problem} manageUrl={safeHttpsUrl(data.manageUrl) ?? safeHttpsUrl(data.app?.url)} />
              ))}
            </>
          ) : (
            <p className="adm-muted">Sync health isn’t available right now.</p>
          )}
        </SettingsSection>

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
        {data.installation === 'suspended' ? (
          <>
            <span className="adm-status is-warn"><i aria-hidden="true" />Suspended on GitHub</span>
            <p className="adm-muted" style={{ marginTop: 6 }}>No pull requests are checked until someone unsuspends it on GitHub.</p>
            {manageUrl && (
              <a className="adm-link" style={{ marginTop: 8 }} href={manageUrl} target="_blank" rel="noopener noreferrer">
                Open on GitHub
                <ExternalLink aria-hidden="true" strokeWidth={1.75} />
              </a>
            )}
          </>
        ) : data.installation === 'uninstalled' ? (
          <>
            <span className="adm-status is-danger">
              <i aria-hidden="true" />
              {data.target?.login ? `Removed from ${data.target.login}` : 'Uninstalled on GitHub'}
            </span>
            <p className="adm-muted" style={{ marginTop: 6 }}>The app was uninstalled on GitHub. Install it again, or replace it.</p>
            {manageUrl && (
              <a className="adm-link" style={{ marginTop: 8 }} href={manageUrl} target="_blank" rel="noopener noreferrer">
                Install again on GitHub
                <ExternalLink aria-hidden="true" strokeWidth={1.75} />
              </a>
            )}
          </>
        ) : data.installation === null ? (
          <span className="adm-status is-warn"><i aria-hidden="true" />App created · installation pending</span>
        ) : (
          <span className="adm-status is-ok"><i aria-hidden="true" />Connected</span>
        )}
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
    {data.target && (
      <SettingsRow label="Installed on">
        <div className="adm-inline">
          <span>{data.target.login}</span>
          <span className="adm-tag">{data.target.type}</span>
        </div>
      </SettingsRow>
    )}
    {data.app?.createdAt && (
      <SettingsRow label="Connected on">
        <span className="so-tabular">{formatLongDate(data.app.createdAt)}</span>
      </SettingsRow>
    )}
  </>
}

function ProblemBlock({ problem, manageUrl }: { problem: GithubSyncProblem; manageUrl: string | null }) {
  const copy = PROBLEM_COPY[problem.kind] ?? PROBLEM_COPY.other
  const repoLabel = problem.count === 1 ? 'repository' : 'repositories'
  return (
    <div className="adm-problem">
      <h4>{copy.title} · {problem.count} {repoLabel}</h4>
      <p>{copy.body}</p>
      {copy.showAccessLink && manageUrl && (
        <a className="adm-link" href={manageUrl} target="_blank" rel="noopener noreferrer">
          Review repository access on GitHub
          <ExternalLink aria-hidden="true" strokeWidth={1.75} />
        </a>
      )}
    </div>
  )
}
