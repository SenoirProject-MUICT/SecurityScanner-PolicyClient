import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { StateView } from '@/components/state-view/state-view'
import { groupByFile, lineRange, showInvisible, isReviewSeverity } from '@/libs/scan-reviews/format'
import type { FileView } from '@/libs/scan-reviews/hooks'
import type { ReviewFileStatus, ScanFinding, ScanRun } from '@/libs/scan-reviews/types'
import { SeverityWord } from './severity'

const verdictText: Record<NonNullable<ScanRun['verdict']>, string> = { allow: 'allowed it', review: 'needs review', block: 'blocked it', error: 'could not finish', nothing_to_scan: 'found nothing to scan' }

/** What the scanner said, then every flagged file with each finding written under its lines. */
const fileProblem: Record<Exclude<ReviewFileStatus, 'verified'>, string> = {
  changed: 'The file at this commit no longer matches what the scanner read, so its text isn’t shown.',
  missing: 'The file is no longer at this commit, so its text can’t be shown.',
  too_large: 'The file is too large to show here.',
  not_text: 'The file isn’t plain text, so it can’t be shown.',
  unavailable: 'GitHub couldn’t provide the file just now.',
}

/**
 * `files` holds each file's full text as the server read it from GitHub. A verified file is shown as a
 * document with the flagged lines marked; in every other state the findings keep their own snippets.
 */
export function ReviewEvidence({ scan, findings, loading, error, onRetry, scanLookupIncomplete = false, pullRequestUrl = null, scanRunId = null, files: fileViews = {}, noPullRequest = false }: { scan: ScanRun | null; findings: ScanFinding[]; loading: boolean; error: string; onRetry: () => void; scanLookupIncomplete?: boolean; pullRequestUrl?: string | null; scanRunId?: string | null; files?: Record<string, FileView>; noPullRequest?: boolean }) {
  const files = groupByFile(findings)
  const counts = Object.entries(scan?.severity_counts ?? {}).filter(([, count]) => count > 0)
  const total = scan?.finding_count_total ?? findings.length
  return <section aria-label="Scanner evidence">
    {!scan && scanLookupIncomplete && <p role="status" className="mb-6 text-muted-foreground">This review’s scan is too old to load here: it is further back in the repository’s history than could be searched, so its verdict isn’t shown. The findings below are still the ones it reported.{pullRequestUrl && <> <a href={pullRequestUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">Open the pull request on GitHub</a></>}</p>}
    {scan && <div className="mb-6">
      <h2 className="text-[length:var(--type-base)] font-semibold">The scanner said: {scan.verdict ? verdictText[scan.verdict] : 'no verdict yet'}</h2>
      {scan.reasons.length > 0 && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">{scan.reasons.join(' · ')}</p>}
      {counts.length > 0 && <p className="mt-1.5 flex flex-wrap gap-x-3 text-[length:var(--type-sm)]">{counts.map(([severity, count]) => <span key={severity} className="whitespace-nowrap">{count} {isReviewSeverity(severity) ? <SeverityWord severity={severity} className="lowercase" /> : severity}</span>)}</p>}
    </div>}
    {loading ? <LoadingStatus label="Loading findings"><Skeleton className="h-5 w-48" /><Skeleton className="mt-3 h-24 w-full" /><Skeleton className="mt-3 h-24 w-full" /></LoadingStatus>
      : error ? <StateView kind="error" size="section" title="Couldn’t load the findings" description={error} action={{ label: 'Try again', onClick: onRetry }} />
      : files.length === 0 ? <p className="text-muted-foreground">The scanner reported no findings with lines to show.</p>
      : <>
        {files.map((file) => { const view = Object.hasOwn(fileViews, file.path) ? fileViews[file.path] : undefined; const sameScan = view?.state === 'ready' && view.file.scan_run_id === scanRunId
          // Text read from a different (newer) scan must not replace the snippets or mark lines under this scan's verdict.
          const verified = view?.state === 'ready' && sameScan && view.file.status === 'verified' && view.file.content !== null ? view.file : null; return <section key={file.path} aria-label={file.path} className="mb-7">
          <h3 className="mb-2 font-mono text-[length:var(--type-sm)] font-medium [overflow-wrap:anywhere]">{file.path} <span className="font-sans font-normal text-muted-foreground">· {file.findings.length} {file.findings.length === 1 ? 'finding' : 'findings'}</span></h3>
          {view?.state === 'loading' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">Loading the full file…</p>}
          {view?.state === 'rate-limited' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">GitHub is limiting reads for this repository{view.retryAfterSeconds ? `. Try again in ${view.retryAfterSeconds} seconds` : ''}. <button type="button" className="underline" onClick={view.retry}>Try again</button></p>}
          {view?.state === 'failed' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{view.message} <button type="button" className="underline" onClick={view.retry}>Try again</button></p>}
          {view?.state === 'ready' && !sameScan && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">Full file shown only for the scan this review was decided on. The snippets below are from that scan.</p>}
          {view?.state === 'ready' && sameScan && !verified && view.file.status !== 'verified' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{fileProblem[view.file.status]}</p>}
          {verified && <>
            {verified.hidden_text && <p className="mb-2 text-[length:var(--type-sm)] [overflow-wrap:anywhere]"><span className="font-medium">Text hidden in this file, decoded:</span> <code className="font-mono text-xs">{verified.hidden_text}</code></p>}
            {verified.invisible_count > 0 && <p className="mb-2 text-xs text-muted-foreground">{verified.invisible_count} hidden {verified.invisible_count === 1 ? 'character is' : 'characters are'} shown as {'⟨U+…⟩'} codes.</p>}
            <pre className="mb-3 max-h-96 overflow-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={`Text of ${file.path}`}>
              {verified.content!.split('\n').map((line, row) => {
                const number = row + 1
                const flagged = verified.findings.some((finding) => number >= finding.line_start && number <= finding.line_end)
                return <span key={number} data-flagged={flagged || undefined} className={`grid grid-cols-[56px_minmax(0,1fr)] ${flagged ? 'bg-[var(--warning-surface)]' : ''}`}><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{number}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>
              })}
            </pre>
          </>}
          <ol className="space-y-4">
            {file.findings.map((finding, index) => <li key={`${finding.rule_id}-${finding.line_start}-${index}`}>
              {finding.evidence && !verified && <pre className="overflow-x-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={`${lineRange(finding)} of ${file.path}`}>
                {showInvisible(finding.evidence).split('\n').map((line, row) => <span key={row} className="grid grid-cols-[56px_minmax(0,1fr)]"><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{finding.line_start + row}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>)}
              </pre>}
              <p className="mt-1.5 text-[length:var(--type-sm)] [overflow-wrap:anywhere]">
                {isReviewSeverity(finding.severity) ? <SeverityWord severity={finding.severity} className="font-medium" /> : finding.severity} <span className="text-muted-foreground">· {lineRange(finding)} ·</span> {finding.message} <span className="font-mono text-xs text-muted-foreground">{finding.rule_id}</span>
              </p>
              {finding.truncated && <p className="text-xs text-muted-foreground">Evidence shortened by the scanner.</p>}
            </li>)}
          </ol>
        </section> })}
        {(scan?.findings_truncated || total > findings.length) && <p className="text-[length:var(--type-sm)] text-muted-foreground">Showing the first {findings.length} of {total} findings.{!noPullRequest && ' Open the pull request’s scan for the rest.'}</p>}
      </>}
  </section>
}
