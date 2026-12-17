import { useEffect, useRef } from 'react'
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
  const { user, isLoading } = useAuth()
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const previous = document.title
    document.title = `No permission · ${BRAND.name}`
    return () => { document.title = previous }
  }, [])
  useEffect(() => { if (!isLoading) heading.current?.focus() }, [isLoading])

  if (isLoading) return <WorkspaceLoading />
  return <div className="np-page">
    <main className="np-panel">
      <BrandLogo className="np-wordmark" />
      <h1 ref={heading} tabIndex={-1}>You don&apos;t have permission to view this page</h1>
      <p>{user ? 'Check the address, or go back to Zentra.' : 'Check the address, or sign in to Zentra.'}</p>
      {user ? <Link className="np-action" to="/">Go to Zentra</Link> : <Link className="np-action" to="/login">Sign in</Link>}
    </main>
  </div>
}
