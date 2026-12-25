import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { NameRow } from '@/components/settings/account/name-row'
import { PasswordRow } from '@/components/settings/account/password-row'
import { PhotoRow } from '@/components/settings/account/photo-row'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import { useReportDirty } from '../settings-context'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/settings/account/account.css'
import '@/components/settings/settings-button.css'

export default function AccountSection() {
  const { user } = useAuth()
  const section = sectionById('account')
  if (!user) return <><SectionHeader section={section} /><div aria-busy="true" aria-label="Loading account"><Skeleton className="settings-skeleton settings-skeleton-title" /><Skeleton className="settings-skeleton settings-skeleton-description" /><Skeleton className="settings-skeleton settings-skeleton-input" /></div></>
  return <AccountBody key={user.id} user={user} />
}

function AccountBody({ user }: { user: AuthUser }) {
  const { signOut } = useAuthMutations()
  const navigate = useNavigate()
  const reportDirty = useReportDirty()
  const [nameDirty, setNameDirty] = useState(false)
  const [passwordDirty, setPasswordDirty] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => { reportDirty(nameDirty || passwordDirty) }, [nameDirty, passwordDirty, reportDirty])
  useEffect(() => () => reportDirty(false), [reportDirty])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try { await signOut() } catch { setSigningOut(false); return }
    navigate('/login', { replace: true })
  }

  return <>
    <SectionHeader section={sectionById('account')} />
    <SettingsSection id="account-profile" headingLevel="h3" title="Profile" description="How teammates see you next to policies and reviews.">
      <PhotoRow user={user} />
      <NameRow savedName={user.name} onDirtyChange={setNameDirty} />
    </SettingsSection>
    <SettingsSection id="account-sign-in" headingLevel="h3" title="Sign-in" description="The details you use to get into Zentra.">
      <SettingsRow rowId="email" label="Email" help="Managed by your sign-in provider.">
        <p className="settings-static-value">{user.email}</p>
      </SettingsRow>
      <PasswordRow onDirtyChange={setPasswordDirty} />
    </SettingsSection>
    <SettingsSection id="account-session" headingLevel="h3" title="Session" description="You are signed in on this device.">
      <SettingsRow rowId="sign-out" label="Sign out" help="Ends your session in this browser.">
        <div><Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" disabled={signingOut} onClick={() => void handleSignOut()}>Sign out</Button></div>
      </SettingsRow>
    </SettingsSection>
  </>
}
