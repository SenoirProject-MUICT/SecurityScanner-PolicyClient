import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsSection } from '@/components/settings/settings-section'
import { EmailRow } from '@/components/settings/account/email-row'
import { NameRow } from '@/components/settings/account/name-row'
import { PasswordRow } from '@/components/settings/account/password-row'
import { PhotoRow } from '@/components/settings/account/photo-row'
import { DevicesSection, type DevicesNotice } from '@/components/settings/account/devices-section'
import { DeleteAccountFlow, DeleteAccountSection } from '@/components/settings/account/delete-account-section'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import { useReportDirty } from '../settings-context'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/settings/account/account.css'
import '@/components/settings/settings-button.css'

export default function AccountSection() {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const section = sectionById('account')
  if (!user) return <><SectionHeader section={section} /><div aria-busy="true" aria-label={t('accountSection.loading')}><Skeleton className="settings-skeleton settings-skeleton-title" /><Skeleton className="settings-skeleton settings-skeleton-description" /><Skeleton className="settings-skeleton settings-skeleton-input" /></div></>
  return <AccountBody key={user.id} user={user} />
}

function AccountBody({ user }: { user: AuthUser }) {
  const { t } = useTranslation('settings')
  const { signOut } = useAuthMutations()
  const navigate = useNavigate()
  const reportDirty = useReportDirty()
  const [nameDirty, setNameDirty] = useState(false)
  const [passwordDirty, setPasswordDirty] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [devicesNotice, setDevicesNotice] = useState<DevicesNotice>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)

  useEffect(() => { reportDirty(nameDirty || passwordDirty) }, [nameDirty, passwordDirty, reportDirty])
  useEffect(() => () => reportDirty(false), [reportDirty])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try { await signOut() } catch { setSigningOut(false); return }
    navigate('/login', { replace: true })
  }

  if (deleteOpen) return <DeleteAccountFlow user={user} onClose={() => setDeleteOpen(false)} />

  return <>
    <SectionHeader section={sectionById('account')} />
    <SettingsSection id="account-profile" headingLevel="h3" title={t('accountSection.profile')} description={t('accountSection.profileDescription')}>
      <PhotoRow user={user} />
      <NameRow savedName={user.name} onDirtyChange={setNameDirty} />
    </SettingsSection>
    <SettingsSection id="account-sign-in" headingLevel="h3" title={t('accountSection.signIn')} description={t('accountSection.signInDescription')}>
      <EmailRow user={user} />
      <PasswordRow onDirtyChange={setPasswordDirty} onChanged={() => setDevicesNotice({ kind: 'password' })} />
    </SettingsSection>
    <DevicesSection userId={user.id} notice={devicesNotice} onNotice={setDevicesNotice} signingOutHere={signingOut} onSignOutHere={() => void handleSignOut()} />
    <DeleteAccountSection onOpen={() => setDeleteOpen(true)} />
  </>
}
