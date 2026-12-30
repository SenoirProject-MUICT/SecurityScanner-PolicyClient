import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Clock } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Button } from '@/components/ui/button'
import { formatRestoreDeadline, remainingTextKey, remainingUntil } from '@/libs/deleted-workspaces/deadline'
import { useDeletedWorkspaceResultStore } from '@/stores/deleted-workspace-result-store'
import { BRAND } from '@/constants/brand'
import '@/components/settings/account/account-safety.css'
import './page.css'

type Tr = (key: string, options?: Record<string, unknown>) => string

/** The "workspace deleted" screen shown right after a workspace moves to Deleted workspaces. */
export function DeletedWorkspaceResultPage() {
  const { t, i18n } = useTranslation('settings')
  const { t: tCommon } = useTranslation()
  const tr = t as unknown as Tr
  const navigate = useNavigate()
  const result = useDeletedWorkspaceResultStore((state) => state.justDeleted)
  const clear = useDeletedWorkspaceResultStore((state) => state.clear)
  if (!result) return null
  const remaining = remainingUntil(result.purgeAfter)
  const remainingText = tr(remainingTextKey(remaining), remaining.expired ? undefined : { count: remaining.count })
  const deadline = formatRestoreDeadline(result.purgeAfter, i18n.language)

  function openDeletedWorkspaces() {
    clear()
    navigate('/?settings=deleted-workspaces', { replace: true })
  }

  return <main className="workspace-setup-page">
    <a className="wordmark" href="/" aria-label={tCommon('workspaces.homeAria', { name: BRAND.name })} onClick={() => clear()}><BrandLogo /></a>
    <section className="workspace-setup-content deleted-result-page" aria-labelledby="deleted-result-title">
      <span className={`safety-status ${remaining.expired ? 'is-muted' : 'is-wait'}`} role="status">
        {!remaining.expired && <Clock aria-hidden="true" />}
        {remainingText}
      </span>
      <h1 id="deleted-result-title">{tr('deletedWorkspaces.deletedResultTitle', { name: result.name })}</h1>
      <p className="workspace-setup-lede">{tr('deletedWorkspaces.deletedResultBody', { date: deadline })}</p>
      <p className="workspace-setup-lede">{tr('deletedWorkspaces.newKeysNote')}</p>
      <div className="deleted-result-actions">
        <Button type="button" size="page" className="primary-action" onClick={openDeletedWorkspaces}>{tr('deletedWorkspaces.backToList')}</Button>
        <Link to="/" onClick={() => clear()}>{tr('deletedWorkspaces.allWorkspaces')}</Link>
      </div>
    </section>
  </main>
}
