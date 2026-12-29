import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { RepositoryConnection } from '@/libs/repositories'

type DisconnectDialogProps = {
  open: boolean
  connection: RepositoryConnection
  /** The other accounts this workspace keeps: while one is connected, this one cannot come back. */
  otherLogins: string[]
  isDisconnecting: boolean
  hasFailed: boolean
  onClose: () => void
  onConfirm: () => void
  finalFocus: () => HTMLElement | boolean
}

export function DisconnectDialog({ open, connection, otherLogins, isDisconnecting, hasFailed, onClose, onConfirm, finalFocus }: DisconnectDialogProps) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const login = connection.accountLogin
  const linked = connection.repositories.filter((repository) => repository.isLinked).length
  const openReviews = connection.openReviewCount ?? 0
  const oneWay = otherLogins.length > 0

  return <AlertDialog open={open} onOpenChange={(next) => { if (!next && !isDisconnecting) onClose() }}>
    <AlertDialogContent initialFocus={cancelRef} finalFocus={finalFocus} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto data-[size=default]:max-w-[500px] data-[size=default]:sm:max-w-[500px]">
      <AlertDialogHeader className="place-items-start text-left">
        <AlertDialogTitle className="[overflow-wrap:anywhere]">{t('github.disconnect.title', { login })}</AlertDialogTitle>
        <AlertDialogDescription className="text-left">
          {t(linked === 0 ? 'github.disconnect.bodyAccount' : linked === 1 ? 'github.disconnect.bodyOneRepo' : 'github.disconnect.bodyManyRepos', { count: linked })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <dl className="gh-outcome">
        <dt>{t('github.disconnect.stays')}</dt>
        <dd>{t('github.disconnect.staysBody')}</dd>
        <dt>{t('github.disconnect.goes')}</dt>
        <dd>{t('github.disconnect.goesBody')}{!oneWay && t('github.disconnect.goesReconnect')}</dd>
        <dt>{t('github.disconnect.keepsWorking')}</dt>
        <dd>{t('github.disconnect.keepsBodyBefore')}<Link to={withWorkspaceId('/api-keys', workspaceId)}>{t('github.disconnect.apiKeys')}</Link>{t('github.disconnect.keepsBodyAfter')}</dd>
        {openReviews > 0 && <>
          <dt>{t('github.disconnect.onHold')}</dt>
          <dd>{t(openReviews === 1 ? 'github.disconnect.onHoldOne' : 'github.disconnect.onHoldOther', { count: openReviews, login })}</dd>
        </>}
      </dl>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {oneWay
          ? <><strong className="text-foreground">{t('github.disconnect.oneWayBold', { others: otherLogins.join(' or ') })}</strong> {t('github.disconnect.oneWayNote')}</>
          : t('github.disconnect.canReconnect', { login })}
      </p>
      {hasFailed && <p role="alert" className="text-sm text-[var(--danger-text)] [overflow-wrap:anywhere]">{t('github.disconnect.failed', { login })}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel ref={cancelRef} className="max-sm:h-11" disabled={isDisconnecting}>{t('securityReviews.common.cancel')}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" focusableWhenDisabled className="max-sm:h-11 aria-disabled:opacity-50" disabled={isDisconnecting} onClick={onConfirm}>{isDisconnecting ? t('github.disconnect.disconnecting') : t('github.disconnect.disconnect')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
