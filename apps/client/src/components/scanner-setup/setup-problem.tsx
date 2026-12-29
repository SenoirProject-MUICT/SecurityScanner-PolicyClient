import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { ApiError } from '@/libs/api/client'
import type { SetupFile } from '@/libs/scanner-setup'

const PROBLEM_KEYS: Record<string, { heading: string; fallback: boolean }> = {
  permission_missing: { heading: 'scannerSetup.problems.permissionMissing', fallback: true },
  workflow_search_limited: { heading: 'scannerSetup.problems.searchLimited', fallback: true },
  github_refused: { heading: 'scannerSetup.problems.githubRefused', fallback: true },
  workflow_name_taken: { heading: 'scannerSetup.problems.nameTaken', fallback: true },
  setup_in_progress: { heading: 'scannerSetup.problems.inProgress', fallback: false },
  nothing_to_change: { heading: 'scannerSetup.problems.nothingToChange', fallback: false },
  app_access_lost: { heading: 'scannerSetup.problems.accessLost', fallback: false },
  no_scanner_version: { heading: 'scannerSetup.problems.noVersion', fallback: false },
}

function grantLines(body: ApiError['body']) {
  return Array.isArray(body?.grant) ? body.grant.filter((item): item is string => typeof item === 'string') : []
}

/** What went wrong when opening the pull request, in words, with the way forward. Rate limits get one line. */
export function SetupProblem({ error, files, onRetry }: { error: unknown; files: SetupFile[]; onRetry?: () => void }) {
  const { t } = useTranslation('reviews')
  if (!(error instanceof Error)) return null
  const api = error instanceof ApiError ? error : null
  if (api?.status === 429) {
    return <p role="alert" className="text-[var(--danger-text)]">{t('scannerSetup.problems.rateLimited')} {api.retryAfterSeconds ? t('scannerSetup.problems.rateLimitedSeconds', { count: api.retryAfterSeconds }) : t('scannerSetup.problems.rateLimitedMinute')}</p>
  }
  const copy = api?.code ? PROBLEM_KEYS[api.code] : undefined
  if (!copy) return <p role="alert" className="text-[var(--danger-text)]">{error.message || t('scannerSetup.problems.openFailed')}</p>
  const grant = grantLines(api?.body)
  const detail = typeof api?.body?.message === 'string' ? api.body.message : null
  return <section role="alert" aria-labelledby="setup-problem-heading" className="border-t border-border pt-4">
    <h2 id="setup-problem-heading" className="text-[length:var(--type-md,1.125rem)] font-semibold">{t(copy.heading as 'scannerSetup.problems.permissionMissing')}</h2>
    {detail && <p className="mt-2 font-mono text-xs [overflow-wrap:anywhere]">{detail}</p>}
    <p className="mt-2 text-muted-foreground">{error.message}</p>
    {grant.length > 0 && <>
      <p className="mt-3 font-medium">{t('scannerSetup.problems.askOwner')}</p>
      <ul className="mt-1 list-disc pl-5">{grant.map((line) => <li key={line}>{line}</li>)}</ul>
      <p className="mt-2 text-[length:var(--type-sm)] text-muted-foreground">{t('scannerSetup.problems.reviewSteps')}</p>
    </>}
    {onRetry && <Button type="button" variant="outline" className="mt-4 max-sm:h-11" onClick={onRetry}>{t('scannerSetup.problems.checkAgain')}</Button>}
    {copy.fallback && files.length > 0 && <div className="mt-4"><p className="font-medium">{t('scannerSetup.problems.addYourself')}</p>
      <div className="mt-2 flex flex-wrap gap-2">{files.map((file) => <CopyButton key={file.path} size="sm" variant="outline" className="max-sm:h-11" content={file.content} selectionLabel={t('scannerSetup.problems.code')} selectionTitle={file.path} aria-label={t('scannerSetup.problems.copyFile', { path: file.path })}>{t('scannerSetup.problems.copyFile', { path: file.path })}</CopyButton>)}</div></div>}
  </section>
}
