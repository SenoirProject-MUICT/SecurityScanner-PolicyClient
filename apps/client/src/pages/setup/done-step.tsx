import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'

export function DoneStep({ onOpen }: { onOpen: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <>
    <header className="setup-head"><h1 ref={heading} tabIndex={-1}>You&apos;re the platform owner</h1><p>Zentra is set up. Everyone on this install can now sign in and use it.</p></header>
    <p className="setup-private"><b>Workspaces stay private</b>You see a workspace&apos;s policies, repositories and members only if you&apos;re a member of it.</p>
    <Button type="button" className="setup-btn primary block" onClick={onOpen}>Open Zentra</Button>
  </>
}
