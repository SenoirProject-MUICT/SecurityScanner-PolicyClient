import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('reviews')
  const prUrl = safeUrl(pullRequest.url)
  const keyUrl = safeUrl(pullRequest.key_url)
  const steps = [
    { title: t('scannerSetup.result.buyTitle'), text: t('scannerSetup.result.buyBody'), action: <External href={keyUrl} label={t('scannerSetup.result.buyLabel')} >typesafe.ai</External> },
    { title: t('scannerSetup.result.secretTitle'), text: t('scannerSetup.result.secretBody'), action: <External href={`${repositoryUrl}/settings/secrets/actions`} label={t('scannerSetup.result.secretsLabel')}>{t('scannerSetup.result.secretsButton')}</External> },
    { title: t('scannerSetup.result.mergeTitle', { number: pullRequest.number }), text: t('scannerSetup.result.mergeBody'), action: <External href={prUrl} label={t('scannerSetup.result.openPrLabel', { number: pullRequest.number })}>{`#${pullRequest.number}`}</External> },
  ]
  return <section aria-labelledby="setup-result-heading" className="max-w-[44rem]">
    <h2 id="setup-result-heading" className="text-[length:var(--type-lg)] font-semibold">{t(alreadyOpen ? 'scannerSetup.result.titleAlready' : 'scannerSetup.result.titleOpen', { number: pullRequest.number })}</h2>
    <p className="mt-1 text-muted-foreground">{alreadyOpen
      ? t('scannerSetup.result.bodyAlready', { name: pullRequest.opened_by_name ?? t('scannerSetup.result.someone'), version: pullRequest.version })
      : t('scannerSetup.result.bodyOpen')}</p>
    <ol className="m-0 mt-4 flex list-none flex-col p-0">
      {steps.map((step, index) => <li key={step.title} className="grid grid-cols-[1.5rem_1fr_auto] items-center gap-3 border-t border-border py-3 first:border-t-0">
        <span aria-hidden="true" className="text-muted-foreground tabular-nums">{index + 1}</span>
        <div><div className="font-medium">{step.title}</div><div className="text-[length:var(--type-sm)] text-muted-foreground">{step.text}</div></div>
        {step.action}
      </li>)}
    </ol>
    <Button className="mt-4 max-sm:h-11" nativeButton={false} render={<Link role="link" to={backTo} />}>{t('scannerSetup.result.back')}</Button>
  </section>
}
