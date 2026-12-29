import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useSetPlatformFlag } from '@/libs/platform/hooks'

export function RegistrationStep({ onContinue }: { onContinue: () => void }) {
  const { t } = useTranslation()
  const heading = useRef<HTMLHeadingElement>(null)
  const [open, setOpen] = useState(false)
  const save = useSetPlatformFlag()

  useEffect(() => { heading.current?.focus() }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (save.isPending) return
    save.mutate({ key: 'openRegistration', enabled: open }, { onSuccess: onContinue })
  }

  return <>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>{t('setup.registration.title')}</h1>
      <p>{t('setup.registration.lede')}</p>
    </header>
    <form className="setup-stack" onSubmit={submit}>
      <fieldset className="setup-choices" disabled={save.isPending}>
        <legend className="sr-only">{t('setup.registration.title')}</legend>
        <label className={open ? 'setup-choice' : 'setup-choice on'}>
          <input type="radio" name="registration" checked={!open} onChange={() => setOpen(false)} />
          <span><strong>{t('setup.registration.inviteOnlyTitle')}</strong><span>{t('setup.registration.inviteOnlyBody')}</span></span>
        </label>
        <label className={open ? 'setup-choice on' : 'setup-choice'}>
          <input type="radio" name="registration" checked={open} onChange={() => setOpen(true)} />
          <span><strong>{t('setup.registration.anyoneTitle')}</strong><span>{t('setup.registration.anyoneBody')}</span></span>
        </label>
      </fieldset>
      <p className="setup-hint">{t('setup.registration.hint')}</p>
      {save.isError && <p role="alert">{t('setup.registration.saveError')}</p>}
      <Button type="submit" className="setup-btn primary block" disabled={save.isPending}>{save.isPending ? t('setup.registration.saving') : t('setup.registration.continue')}</Button>
    </form>
  </>
}
