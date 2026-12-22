import { Link } from 'react-router'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SetupPullRequest } from '@/libs/scanner-setup'

/** Only a GitHub address is ever linked, whatever the server sent. */
function safeUrl(url: string) {
  try { return new URL(url).protocol === 'https:' ? url : undefined } catch { return undefined }
}

function External({ href, label, children }: { href: string | undefined; label: string; children: string }) {
  if (!href) return null
  return <Button variant="outline" size="sm" className="max-sm:h-11" nativeButton={false} render={<a role="link" href={href} target="_blank" rel="noreferrer" aria-label={label} />}>{children}<ArrowUpRight aria-hidden="true" className="size-3.5" /></Button>
}

/** After the pull request is open (or already was): the three things left, in order. */
export function SetupResult({ pullRequest, repositoryUrl, backTo, alreadyOpen }: { pullRequest: SetupPullRequest; repositoryUrl: string; backTo: string; alreadyOpen: boolean }) {
  const prUrl = safeUrl(pullRequest.url)
  const keyUrl = safeUrl(pullRequest.key_url)
  const steps = [
    { title: 'Buy a TypeSafe key', text: 'A paid service for Jev intent analysis.', action: <External href={keyUrl} label="Buy a key at typesafe.ai" >typesafe.ai</External> },
    { title: 'Add it as the TYPESAFE_API_KEY secret', text: 'In this repository’s Actions secrets. Policy Desk never sees the key.', action: <External href={`${repositoryUrl}/settings/secrets/actions`} label="Open Actions secrets on GitHub">Secrets</External> },
    { title: `Merge #${pullRequest.number}`, text: 'The Scanner tab then waits for the first scan.', action: <External href={prUrl} label={`Open pull request #${pullRequest.number} on GitHub`}>{`#${pullRequest.number}`}</External> },
  ]
  return <section aria-labelledby="setup-result-heading" className="max-w-[44rem]">
    <h2 id="setup-result-heading" className="text-[length:var(--type-lg)] font-semibold">Pull request #{pullRequest.number} is {alreadyOpen ? 'already open' : 'open'}</h2>
    <p className="mt-1 text-muted-foreground">{alreadyOpen
      ? `${pullRequest.opened_by_name ?? 'Someone on your team'} opened it for version ${pullRequest.version}. Policy Desk opens only one setup pull request per repository.`
      : 'Nothing changes until someone merges it. Three things left, in this order:'}</p>
    <ol className="m-0 mt-4 flex list-none flex-col p-0">
      {steps.map((step, index) => <li key={step.title} className="grid grid-cols-[1.5rem_1fr_auto] items-center gap-3 border-t border-border py-3 first:border-t-0">
        <span aria-hidden="true" className="text-muted-foreground tabular-nums">{index + 1}</span>
        <div><div className="font-medium">{step.title}</div><div className="text-[length:var(--type-sm)] text-muted-foreground">{step.text}</div></div>
        {step.action}
      </li>)}
    </ol>
    <Button className="mt-4 max-sm:h-11" nativeButton={false} render={<Link role="link" to={backTo} />}>Back to repository</Button>
  </section>
}
