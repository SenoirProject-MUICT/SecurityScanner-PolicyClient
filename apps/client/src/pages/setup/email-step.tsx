import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AddEmailServiceDialog } from '@/components/settings-overlay/sections/admin/admin-email-dialogs'
import { EmailProviderLogo } from '@/components/settings-overlay/sections/admin/email-logos'
import { EmailFeatureRows, StillWorksRows } from '@/components/settings/feature-status-row'
import { EMAIL_PROVIDERS, getProviderSpec, isLocalEmailHostname } from '@/libs/platform/email'
import type { EmailProvider } from '@/libs/platform/types'
import { usePlatformEmail } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'

export function EmailStep({ onContinue }: { onContinue: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { user } = useAuth()
  const settings = usePlatformEmail()
  const [provider, setProvider] = useState<EmailProvider>('brevo')
  const [adding, setAdding] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const requiresEncryption = settings.data?.emailLinkState === 'https_required'
    && !isLocalEmailHostname(window.location.hostname)
  const connected = Boolean(settings.data?.activeServiceId)
  const unavailable = requiresEncryption || skipping

  useEffect(() => { heading.current?.focus() }, [unavailable])
  if (unavailable) {
    return <>
      <header className="setup-head">
        <h1 ref={heading} tabIndex={-1}>{requiresEncryption ? 'Email needs encryption' : 'Continue without email?'}</h1>
        <p>{requiresEncryption ? 'This Zentra uses http.' : 'You can connect it later in Settings.'}</p>
      </header>
      <div className="setup-stack">
        <div><h2>Can’t use without email</h2><EmailFeatureRows available={false} reason={requiresEncryption ? 'https_required' : 'off'} /></div>
        <div><h2>Still works</h2><StillWorksRows /></div>
        {requiresEncryption && <p className="setup-hint">To turn on encryption, run <code>sudo zentra address</code> on the server.</p>}
        <Button type="button" className="setup-btn primary block" onClick={onContinue}>Continue without email</Button>
        {!requiresEncryption && <Button type="button" variant="outline" className="setup-btn" onClick={() => setSkipping(false)}>Connect email</Button>}
      </div>
    </>
  }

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
              <span><EmailProviderLogo provider={service.id} size={20} /><strong>{service.name}</strong><span>{service.subtitle}</span></span>
            </label>)}
          </fieldset>
          <p className="setup-hint">You need an account there. You can switch later.</p>
          <Button type="button" className="setup-btn primary block" disabled={!settings.data} onClick={() => setAdding(true)}>Continue with {getProviderSpec(provider).name}</Button>
          <Button type="button" variant="outline" className="setup-btn" onClick={() => setSkipping(true)}>Skip for now</Button>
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
