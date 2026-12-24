import type { MouseEvent, ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'

/** A section heading with a link to itself. */
export function HelpHeading({ level, id, children }: { level: 2 | 3; id: string; children?: ReactNode }) {
  const Heading = level === 2 ? 'h2' : 'h3'

  const copyLink = async (event: MouseEvent) => {
    event.preventDefault()
    // Keeps the router's own history state; only the address changes.
    window.history.replaceState(window.history.state, '', `#${id}`)
    document.getElementById(id)?.scrollIntoView()
    try {
      await navigator.clipboard.writeText(window.location.href)
      toast.success('Link copied')
    } catch {
      toast('Your browser blocked copying. The link is in the address bar.')
    }
  }

  // Focusable from script, so a link to the section can hand it the keyboard.
  return <Heading id={id} tabIndex={-1}>
    {children}
    <a className="anchor" href={`#${id}`} aria-label="Copy link to this section" aria-describedby={id} onClick={(event) => void copyLink(event)}>
      <Link2 aria-hidden="true" />
    </a>
  </Heading>
}

/** “On this page”: one line of section links. Long lists fold into one row on a phone. */
export function HelpToc({ items }: { items: string }) {
  const sections = JSON.parse(items) as [id: string, name: string][]
  const links = sections.map(([id, name]) => <Link key={id} to={`#${id}`}>{name}</Link>)
  const many = sections.length > 4
  return <>
    <nav className={many ? 'toc many' : 'toc'} aria-label="On this page">{links}</nav>
    {many && <details className="tocfold">
      <summary>On this page</summary>
      <nav aria-label="On this page" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>{links}</nav>
    </details>}
  </>
}
