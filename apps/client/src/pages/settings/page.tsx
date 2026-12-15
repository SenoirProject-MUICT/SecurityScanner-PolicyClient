import { useState } from 'react'
import { useBlocker, useNavigate } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import { NameRow } from './name-row'
import { PasswordRow } from './password-row'
import { PhotoRow } from './photo-row'
import './page.css'

export function SettingsPage() {
  const { user } = useAuth()
  if (!user) return <AccountSkeleton />
  return <AccountSettings key={user.id} user={user} />
}

function AccountSettings({ user }: { user: AuthUser }) {
  const { signOut } = useAuthMutations()
  const navigate = useNavigate()
  const [nameDirty, setNameDirty] = useState(false)
  const [passwordDirty, setPasswordDirty] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const blocker = useBlocker(nameDirty || passwordDirty)

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await signOut()
    } catch {
      setSigningOut(false)
      return
    }
    navigate('/login', { replace: true })
  }

  return <div className="settings-page">
    <header className="settings-header">
      <h1>Account</h1>
      <p>Your profile and how you sign in. Changes here apply in every workspace.</p>
    </header>

    <SettingsSection id="account-profile" title="Profile" description="How teammates see you next to policies and reviews.">
      <PhotoRow user={user} />
      <NameRow savedName={user.name} onDirtyChange={setNameDirty} />
    </SettingsSection>

    <SettingsSection id="account-sign-in" title="Sign-in" description="The details you use to get into Zentra.">
      <SettingsRow label="Email" help="Managed by your sign-in provider.">
        <p className="settings-static-value">{user.email}</p>
      </SettingsRow>
      <PasswordRow onDirtyChange={setPasswordDirty} />
    </SettingsSection>

    <SettingsSection id="account-session" title="Session" description="You are signed in on this device.">
      <SettingsRow label="Sign out" help="Ends your session in this browser.">
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="settings-button settings-button-secondary settings-button-sm"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
          >Sign out</Button>
        </div>
      </SettingsRow>
    </SettingsSection>

    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(nextOpen) => { if (!nextOpen && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>Your changes haven’t been saved yet and will be lost if you leave.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>Discard changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

function AccountSkeleton() {
  return <div className="settings-page" aria-busy="true" aria-label="Loading account">
    <header className="settings-header">
      <h1>Account</h1>
      <p>Your profile and how you sign in. Changes here apply in every workspace.</p>
    </header>
    <section className="settings-section" aria-hidden="true">
      <Skeleton className="settings-skeleton settings-skeleton-title" />
      <Skeleton className="settings-skeleton settings-skeleton-description" />
      <div className="settings-row">
        <div className="settings-row-label"><Skeleton className="settings-skeleton settings-skeleton-label" /></div>
        <div className="settings-row-control">
          <div className="settings-photo">
            <Skeleton className="settings-skeleton settings-skeleton-avatar" />
            <Skeleton className="settings-skeleton settings-skeleton-button" />
          </div>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-label"><Skeleton className="settings-skeleton settings-skeleton-label" /></div>
        <div className="settings-row-control"><Skeleton className="settings-skeleton settings-skeleton-input" /></div>
      </div>
    </section>
  </div>
}
