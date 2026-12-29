import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AddEmailServiceDialog } from '@/components/settings-overlay/sections/admin/admin-email-dialogs'
import { EmailProviderLogo } from '@/components/settings-overlay/sections/admin/email-logos'
import { EMAIL_PROVIDERS, getProviderSpec } from '@/libs/platform/email'
import type { EmailProvider } from '@/libs/platform/types'
import { usePlatformEmail } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'

export function EmailStep({ onContinue }: { onContinue: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { user } = useAuth()
  const settings = usePlatformEmail()
  const [provider, setProvider] = useState<EmailProvider>('brevo')
  const [adding, setAdding] = useState(false)

  useEffect(() => { heading.current?.focus() }, [])

  const connected = Boolean(settings.data?.activeServiceId)
  return <>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>Connect email</h1>
      <p>Which service sends Zentra’s emails?</p>
    </header>
    <div className="setup-stack">
      {settings.isError && <p role="alert">Couldn’t load email settings. <button type="button" onClick={() => void settings.refetch()}>Try again</button></p>}
      {connected
        ? <Button type="button" className="setup-btn primary block" onClick={onContinue}>Continue</Button>
        : <>
          <fieldset className="setup-choices">
            <legend className="sr-only">Email service</legend>
            {EMAIL_PROVIDERS.map((service) => <label key={service.id} className={provider === service.id ? 'setup-choice on' : 'setup-choice'}>
              <input type="radio" name="email-provider" checked={provider === service.id} onChange={() => setProvider(service.id)} />
              <span><EmailProviderLogo provider={service.id} size={20} /><strong>{service.name}</strong><span>{service.id === 'ses' ? 'You choose the region' : service.id === 'other' ? 'Any SMTP server' : 'Server filled in for you'}</span></span>
            </label>)}
          </fieldset>
          <p className="setup-hint">You need an account there. You can switch later.</p>
          <Button type="button" className="setup-btn primary block" disabled={!settings.data} onClick={() => setAdding(true)}>Continue with {getProviderSpec(provider).name}</Button>
          <Button type="button" variant="outline" className="setup-btn" onClick={onContinue}>Skip for now</Button>
        </>}
    </div>
    {adding && settings.data && user && <AddEmailServiceDialog
      open
      initialProvider={provider}
      settings={settings.data}
      ownerEmail={user.email}
      onClose={() => setAdding(false)}
      onActivated={onContinue}
    />}
  </>
}
