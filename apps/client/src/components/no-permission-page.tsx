import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { BrandLogo } from '@/components/brand-logo'
import { WorkspaceLoading } from '@/components/workspace-loading'
import { BRAND } from '@/constants/brand'
import { useAuth } from '@/stores/auth-store'
import './no-permission-page.css'

/**
 * A plain screen for a page the person may not open. It says nothing about why, so the page it stands
 * in for is not revealed: one headline, one sentence, one action.
 */
export function NoPermissionPage() {
  const { t } = useTranslation()
  const { user, isLoading } = useAuth()
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const previous = document.title
    document.title = t('common.noPermissionDocumentTitle', { name: BRAND.name })
    return () => { document.title = previous }
  }, [t])
  useEffect(() => { if (!isLoading) heading.current?.focus() }, [isLoading])

  if (isLoading) return <WorkspaceLoading />
  return <div className="np-page">
    <main className="np-panel">
      <BrandLogo className="np-wordmark" />
      <h1 ref={heading} tabIndex={-1}>{t('common.noPermissionTitle')}</h1>
      <p>{user ? t('common.noPermissionUser') : t('common.noPermissionGuest')}</p>
      {user ? <Link className="np-action" to="/">{t('common.goToZentra')}</Link> : <Link className="np-action" to="/login">{t('common.signIn')}</Link>}
    </main>
  </div>
}
