import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
import { CopyTextField } from '@/components/ui/copy-text-field'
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
  usePlatformServer,
  useStartPlatformGithubManifest,
} from '@/libs/platform/hooks'
import type { PlatformGithubInfo, PlatformServerGithubApp } from '@/libs/platform/types'
import { useGithubAppVisibility } from '@/libs/repositories/hooks'
import { PlainState } from '../../plain-state'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'
import '@/components/settings/settings-button.css'

export default function AdminGithubSection() {
  const { t } = useTranslation('settings')
  const section = sectionById('admin-github')
  const query = usePlatformGithub()
  const serverQuery = usePlatformServer()
  const addresses = serverQuery.data?.installKind === 'server' ? serverQuery.data.githubApp : undefined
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
  const resultText = unconfirmed ? null : result === 'connected' ? t('admin.github.resultConnected') : result === 'already_connected'
    ? t('admin.github.resultAlready') : result === 'cancelled'
      ? t('admin.github.resultCancelled') : result === 'expired'
        ? t('admin.github.resultExpired') : result === 'github_error'
          ? t('admin.github.resultError') : null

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
      setReplaceError(error instanceof Error ? error.message : t('admin.github.replaceFailed'))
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
      }, { replace: true, state })}>{t('admin.github.dismiss')}</Button></div>
    </div>}

    {query.isPending || (unconfirmed && query.isFetching && !query.isError) ? (
      <div className="adm-skeleton" aria-busy="true">
        {cameBack ? <p role="status" className="adm-muted">{t('admin.github.finishing')}</p> : <span className="sr-only">{t('admin.github.loading')}</span>}
        <Skeleton className="adm-skeleton-bar" style={{ width: '28%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '50%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '40%' }} />
        <Skeleton className="adm-skeleton-bar" style={{ width: '62%' }} />
      </div>
    ) : query.isError || !data ? (
      <PlainState
        role="alert"
        title={t('admin.github.loadError')}
        body={t('admin.github.loadErrorBody')}
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t('admin.github.tryAgain')}</Button>}
      />
    ) : unconfirmed ? (
      <PlainState
        role="status"
        title={t('admin.github.finishing')}
        body={t('admin.github.unconfirmedBody')}
        action={<Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t('admin.github.checkAgain')}</Button>}
      />
    ) : !data.connected ? (
      <PlainState
        title={t('admin.github.notConnectedTitle')}
        body={t('admin.github.notConnectedBody')}
        action={
          <Button
            type="button"
            size="sm"
            className="settings-button settings-button-primary settings-button-sm"
            onClick={() => setConnectOpen(true)}
          >
            {t('admin.github.connectGithub')}
          </Button>
        }
      />
    ) : (
      <>
        {data.checkError && (
          <div className="adm-block">
            <div className="adm-act">
              <span className="adm-status is-danger" role="alert"><i aria-hidden="true" />{t('admin.github.cantReach')}</span>
              <p className="adm-act-lead">
                {t('admin.github.showingKnew', { time: formatTimeOnly(data.checkedAt) || t('admin.github.lastCheck') })}
              </p>
              <div className="adm-act-btns">
                <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                  {query.isFetching ? t('admin.github.checking') : t('admin.github.tryAgain')}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className={data.checkError ? 'adm-block adm-dimmed' : 'adm-block'}>
          <ConnectionRows data={data} addresses={addresses} />
        </div>

        <SettingsSection
          id="adm-github-replace"
          headingLevel="h3"
          title={t('admin.github.replaceTitle')}
          description={data.canReplace
            ? t('admin.github.replaceDesc')
            : ''}
        >
          <div id="settings-row-github-replace" className="adm-act">
            {!data.canReplace && (
              <p id="adm-replace-disabled-reason" className="adm-muted">
                {t('admin.github.replaceDisabledPrefix')}<code className="adm-code">GITHUB_APP_ID</code>{t('admin.github.replaceDisabledSuffix')}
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
                {t('admin.github.replaceButton')}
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
          <AlertDialogTitle>{t('admin.github.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('admin.github.confirmBodyBefore')} <strong>{data?.app?.name ?? appSlug}</strong>{t('admin.github.confirmBodyAfter')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="adm-dialog-field">
          <label htmlFor="adm-replace-slug">
            {t('admin.github.typePrefix')} <span className="adm-mono">{appSlug}</span> {t('admin.github.typeSuffix')}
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
          <AlertDialogCancel ref={cancelButtonRef} disabled={manifestMutation.isPending}>{t('admin.github.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!slugMatched || manifestMutation.isPending}
            onClick={() => void handleReplace()}
          >
            {manifestMutation.isPending ? t('admin.github.opening') : t('admin.github.replaceConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function ConnectionRows({ data, addresses }: { data: PlatformGithubInfo; addresses?: PlatformServerGithubApp }) {
  const { t } = useTranslation('settings')
  const manageUrl = safeHttpsUrl(data.manageUrl) ?? safeHttpsUrl(data.app?.url)
  return <>
    <SettingsRow rowId="github-connection" label={t('admin.github.connection')}>
      <div className="adm-col">
        <span className="adm-status is-ok"><i aria-hidden="true" />{t('admin.github.connected')}</span>
      </div>
    </SettingsRow>
    {data.app && (
      <SettingsRow label={t('admin.github.app')}>
        <div className="adm-inline">
          <strong>{data.app.name}</strong>
          {manageUrl && (
            <a className="adm-link" href={manageUrl} target="_blank" rel="noopener noreferrer">
              {t('admin.github.manage')}
              <ExternalLink aria-hidden="true" strokeWidth={1.75} />
            </a>
          )}
        </div>
      </SettingsRow>
    )}
    <SettingsRow rowId="github-visibility" label={t('admin.github.whoInstall')}>
      <InstallAccess data={data} />
    </SettingsRow>
    {data.app?.createdAt && (
      <SettingsRow label={t('admin.github.connectedOn')}>
        <span className="so-tabular">{formatLongDate(data.app.createdAt)}</span>
      </SettingsRow>
    )}
    {addresses && (
      <>
        <SettingsRow rowId="github-homepage-address" label={t('admin.github.homepageAddress')} help={t('admin.github.addressHelp')}>
          <CopyTextField value={addresses.homepageUrl} label="address" />
        </SettingsRow>
        <SettingsRow rowId="github-callback-address" label={t('admin.github.callbackAddress')}>
          <CopyTextField value={addresses.callbackUrl} label="address" />
        </SettingsRow>
      </>
    )}
  </>
}

/** A private App can only be installed on the account it is registered under. GitHub has no API to change that. */
function InstallAccess({ data }: { data: PlatformGithubInfo }) {
  const { t } = useTranslation('settings')
  const { visibility, isChecking, recheck } = useGithubAppVisibility()
  if (visibility === null) return <span className="adm-muted">{t('admin.github.checking')}</span>
  if (visibility === 'public') return <span>{t('admin.github.anyAccount')}</span>
  const settingsUrl = safeHttpsUrl(data.manageUrl)
  const advancedUrl = settingsUrl?.endsWith('/permissions') ? settingsUrl.replace(/permissions$/, 'advanced') : settingsUrl
  return <div className="adm-col">
    {visibility === 'private' ? <>
      <strong>{t('admin.github.onlyAccount', { account: data.target?.login ?? t('admin.github.defaultAccount') })}</strong>
      <p className="adm-muted" style={{ marginTop: 6 }}>{t('admin.github.privateNoteBefore')} <strong>{t('admin.github.makePublic')}</strong>.</p>
      {advancedUrl && (
        <a className="adm-link" style={{ marginTop: 8 }} href={advancedUrl} target="_blank" rel="noopener noreferrer">
          {t('admin.github.openAdvanced')}
          <ExternalLink aria-hidden="true" strokeWidth={1.75} />
        </a>
      )}
    </> : <>
      <span>{t('admin.github.cantCheck')}</span>
      <p className="adm-muted" style={{ marginTop: 6 }}>{t('admin.github.cantCheckBody')}</p>
    </>}
    <div className="adm-act-btns" style={{ marginTop: 10 }}>
      <Button type="button" variant="outline" size="sm" disabled={isChecking} onClick={recheck}>{isChecking ? t('admin.github.checking') : t('admin.github.checkAgain')}</Button>
    </div>
  </div>
}
