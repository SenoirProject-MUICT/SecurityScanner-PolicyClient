import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { SetupFrame } from './setup-frame'

/** Fails closed: when the server can't be asked whether setup is open, the app never opens. */
export function SetupUnreachable({ onRetry }: { onRetry: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <SetupFrame bare>
    <h1 ref={heading} tabIndex={-1} className="setup-bare-title">Can&apos;t reach Zentra</h1>
    <p className="setup-bare-text">Make sure pnpm start is still running, then try again.</p>
    <Button type="button" className="setup-btn primary" onClick={onRetry}>Try again</Button>
  </SetupFrame>
}
