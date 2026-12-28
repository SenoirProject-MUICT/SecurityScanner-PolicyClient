import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { ApiError } from '@/libs/api/client'
import type { SetupFile } from '@/libs/scanner-setup'

type Copy = { heading: string; fallback: boolean }
const PROBLEMS: Record<string, Copy> = {
  permission_missing: { heading: 'Zentra needs one more permission on GitHub', fallback: true },
  workflow_search_limited: { heading: 'Zentra can’t tell whether the scanner is already set up', fallback: true },
  github_refused: { heading: 'GitHub didn’t let Zentra open the pull request', fallback: true },
  workflow_name_taken: { heading: 'The scanner workflow’s file name is taken', fallback: true },
  setup_in_progress: { heading: 'A setup pull request is being opened', fallback: false },
  nothing_to_change: { heading: 'The scanner files already match', fallback: false },
  app_access_lost: { heading: 'Zentra lost access to this repository', fallback: false },
  no_scanner_version: { heading: 'No scanner version is published yet', fallback: false },
}

function grantLines(body: ApiError['body']) {
  return Array.isArray(body?.grant) ? body.grant.filter((item): item is string => typeof item === 'string') : []
}

/** What went wrong when opening the pull request, in words, with the way forward. Rate limits get one line. */
export function SetupProblem({ error, files, onRetry }: { error: unknown; files: SetupFile[]; onRetry?: () => void }) {
  if (!(error instanceof Error)) return null
  const api = error instanceof ApiError ? error : null
  if (api?.status === 429) {
    return <p role="alert" className="text-[var(--danger-text)]">GitHub is limiting requests right now. {api.retryAfterSeconds ? `Try again in ${api.retryAfterSeconds} seconds.` : 'Try again in a minute.'}</p>
  }
  const copy = api?.code ? PROBLEMS[api.code] : undefined
  if (!copy) return <p role="alert" className="text-[var(--danger-text)]">{error.message || 'The pull request could not be opened. Try again.'}</p>
  const grant = grantLines(api?.body)
  const detail = typeof api?.body?.message === 'string' ? api.body.message : null
  return <section role="alert" aria-labelledby="setup-problem-heading" className="border-t border-border pt-4">
    <h2 id="setup-problem-heading" className="text-[length:var(--type-md,1.125rem)] font-semibold">{copy.heading}</h2>
    {detail && <p className="mt-2 font-mono text-xs [overflow-wrap:anywhere]">{detail}</p>}
    <p className="mt-2 text-muted-foreground">{error.message}</p>
    {grant.length > 0 && <>
      <p className="mt-3 font-medium">Ask a GitHub owner of this account to approve:</p>
      <ul className="mt-1 list-disc pl-5">{grant.map((line) => <li key={line}>{line}</li>)}</ul>
      <p className="mt-2 text-[length:var(--type-sm)] text-muted-foreground">On GitHub: Settings → Installations → your GitHub App → review the request. Then come back and open the pull request again.</p>
    </>}
    {onRetry && <Button type="button" variant="outline" className="mt-4 max-sm:h-11" onClick={onRetry}>Check again</Button>}
    {copy.fallback && files.length > 0 && <div className="mt-4"><p className="font-medium">Or add the files yourself</p>
      <div className="mt-2 flex flex-wrap gap-2">{files.map((file) => <CopyButton key={file.path} size="sm" variant="outline" className="max-sm:h-11" content={file.content} selectionLabel="code" selectionTitle={file.path} aria-label={`Copy ${file.path}`}>{`Copy ${file.path}`}</CopyButton>)}</div></div>}
  </section>
}
