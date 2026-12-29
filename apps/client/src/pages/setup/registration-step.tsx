import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { useSetPlatformFlag } from '@/libs/platform/hooks'

export function RegistrationStep({ onContinue }: { onContinue: () => void }) {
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
      <h1 ref={heading} tabIndex={-1}>Who can register?</h1>
      <p>Choose who can create an account on this Zentra.</p>
    </header>
    <form className="setup-stack" onSubmit={submit}>
      <fieldset className="setup-choices" disabled={save.isPending}>
        <legend className="sr-only">Who can register?</legend>
        <label className={open ? 'setup-choice' : 'setup-choice on'}>
          <input type="radio" name="registration" checked={!open} onChange={() => setOpen(false)} />
          <span><strong>Only people with an invitation</strong><span>They need an invite link or a join code. Only you can create workspaces.</span></span>
        </label>
        <label className={open ? 'setup-choice on' : 'setup-choice'}>
          <input type="radio" name="registration" checked={open} onChange={() => setOpen(true)} />
          <span><strong>Anyone who can open this Zentra</strong><span>They create an account by themselves. They see no workspace until someone invites them or they create their own.</span></span>
        </label>
      </fieldset>
      <p className="setup-hint">You can change this later in Settings, under Feature flags.</p>
      {save.isError && <p role="alert">Couldn’t save. Check your connection and try again.</p>}
      <Button type="submit" className="setup-btn primary block" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Continue'}</Button>
    </form>
  </>
}
