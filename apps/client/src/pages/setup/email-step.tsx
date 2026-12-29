import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { AddEmailServiceDialog } from '@/components/settings-overlay/sections/admin/admin-email-dialogs'
import { EmailProviderLogo } from '@/components/settings-overlay/sections/admin/email-logos'
import { EmailFeatureRows, StillWorksRows } from '@/components/settings/feature-status-row'
import { EMAIL_PROVIDERS, getProviderSpec, isLocalEmailHostname } from '@/libs/platform/email'
import type { EmailProvider } from '@/libs/platform/types'
import { usePlatformEmail } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'

function providerSubtitleKey(id: EmailProvider) {
  return id === 'ses' ? 'setup.email.providers.ses' : id === 'other' ? 'setup.email.providers.other' : 'setup.email.providers.filled'
}

export function EmailStep({ onContinue }: { onContinue: () => void }) {
  const { t } = useTranslation()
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
        <h1 ref={heading} tabIndex={-1}>{requiresEncryption ? t('setup.email.needsEncryptionTitle') : t('setup.email.skipTitle')}</h1>
        <p>{requiresEncryption ? t('setup.email.needsEncryptionLede') : t('setup.email.skipLede')}</p>
      </header>
      <div className="setup-stack">
        <div><h2>{t('setup.email.cantUse')}</h2><EmailFeatureRows available={false} reason={requiresEncryption ? 'https_required' : 'off'} /></div>
        <div><h2>{t('setup.email.stillWorks')}</h2><StillWorksRows /></div>
        {requiresEncryption && <p className="setup-hint">{t('setup.email.encryptHintBefore')}<code>sudo zentra address</code>{t('setup.email.encryptHintAfter')}</p>}
        <Button type="button" className="setup-btn primary block" onClick={onContinue}>{t('setup.email.continueWithout')}</Button>
        {!requiresEncryption && <Button type="button" variant="outline" className="setup-btn" onClick={() => setSkipping(false)}>{t('setup.email.connect')}</Button>}
      </div>
    </>
  }

  return <>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>{t('setup.email.title')}</h1>
      <p>{t('setup.email.lede')}</p>
    </header>
    <div className="setup-stack">
      {settings.isError && <p role="alert">{t('setup.email.loadError')} <button type="button" onClick={() => void settings.refetch()}>{t('setup.email.tryAgain')}</button></p>}
      {connected
        ? <Button type="button" className="setup-btn primary block" onClick={onContinue}>{t('setup.code.continue')}</Button>
        : <>
          <fieldset className="setup-choices">
            <legend className="sr-only">{t('setup.email.legend')}</legend>
            {EMAIL_PROVIDERS.map((service) => <label key={service.id} className={provider === service.id ? 'setup-choice on' : 'setup-choice'}>
              <input type="radio" name="email-provider" checked={provider === service.id} onChange={() => setProvider(service.id)} />
              <span><EmailProviderLogo provider={service.id} size={20} /><strong>{service.name}</strong><span>{t(providerSubtitleKey(service.id))}</span></span>
            </label>)}
          </fieldset>
          <p className="setup-hint">{t('setup.email.hint')}</p>
          <Button type="button" className="setup-btn primary block" disabled={!settings.data} onClick={() => setAdding(true)}>{t('setup.email.continueWith', { service: getProviderSpec(provider).name })}</Button>
          <Button type="button" variant="outline" className="setup-btn" onClick={() => setSkipping(true)}>{t('setup.email.skip')}</Button>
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
