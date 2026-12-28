import { useEffect, useRef, useState } from 'react'
import { ConnectionHelpTrigger } from '@/components/connection-notice'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer } from '@/libs/setup/install'
import { SetupFrame } from './setup-frame'

/** Fails closed: when the server can't be asked whether setup is open, the app never opens. */
export function SetupUnreachable({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [tried, setTried] = useState(false)
  useEffect(() => { heading.current?.focus() }, [])
  const stillOffline = isCompanyServer && tried && !retrying

  return <SetupFrame bare>
    <h1 ref={heading} tabIndex={-1} className="setup-bare-title">Can&apos;t reach Zentra</h1>
    <p className="setup-bare-text">{isCompanyServer
      ? 'It may be restarting. Wait a minute, then try again.'
      : 'Make sure pnpm start is still running, then try again.'}</p>
    <Button type="button" className="setup-btn primary" aria-disabled={retrying} aria-busy={retrying} onClick={() => {
      if (retrying) return
      setTried(true)
      onRetry()
    }}>{retrying ? 'Trying…' : 'Try again'}</Button>
    {isCompanyServer && <>
      <div className="mt-2 text-sm text-muted-foreground" role="status">
        {stillOffline && 'Still no answer. Ask the person who looks after your Zentra server.'}
      </div>
      <Collapsible className="mt-3">
        <ConnectionHelpTrigger>I look after the server</ConnectionHelpTrigger>
        <CollapsibleContent>
          <div className="grid gap-2 py-1 text-[13.5px] leading-normal text-[var(--text-secondary)]">
            <p>See what is running:</p>
            <CopyTextField label="command" value="sudo zentra status" />
            <p>Start Zentra:</p>
            <CopyTextField label="command" value="sudo zentra start" />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </>}
  </SetupFrame>
}
