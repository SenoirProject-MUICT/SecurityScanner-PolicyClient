import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { StateView } from '@/components/state-view/state-view'
import { groupByFile, lineRange, showInvisible, isReviewSeverity } from '@/libs/scan-reviews/format'
import type { ScanFinding, ScanRun } from '@/libs/scan-reviews/types'
import { SeverityWord } from './severity'

const verdictText: Record<NonNullable<ScanRun['verdict']>, string> = { allow: 'allowed it', review: 'needs review', block: 'blocked it', error: 'could not finish', nothing_to_scan: 'found nothing to scan' }

/** What the scanner said, then every flagged file with each finding written under its lines. */
/**
 * `fileText` is the slot for whole files (path to text). Until the server can serve file text it stays
 * empty and each finding shows its own snippet; when a file's text is given, the file is shown as a
 * document with the flagged lines marked and the findings listed under it.
 */
export function ReviewEvidence({ scan, findings, loading, error, onRetry, scanLookupIncomplete = false, fileText = {} }: { scan: ScanRun | null; findings: ScanFinding[]; loading: boolean; error: string; onRetry: () => void; scanLookupIncomplete?: boolean; fileText?: Record<string, string> }) {
  const files = groupByFile(findings)
  const counts = Object.entries(scan?.severity_counts ?? {}).filter(([, count]) => count > 0)
  const total = scan?.finding_count_total ?? findings.length
  return <section aria-label="Scanner evidence">
    {!scan && scanLookupIncomplete && <p role="status" className="mb-6 text-muted-foreground">The scanner’s verdict isn’t shown: this scan is further back in the repository’s history than could be searched. The findings below are still the ones it reported.</p>}
    {scan && <div className="mb-6">
      <h2 className="text-[length:var(--type-base)] font-semibold">The scanner said: {scan.verdict ? verdictText[scan.verdict] : 'no verdict yet'}</h2>
      {scan.reasons.length > 0 && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">{scan.reasons.join(' · ')}</p>}
      {counts.length > 0 && <p className="mt-1.5 flex flex-wrap gap-x-3 text-[length:var(--type-sm)]">{counts.map(([severity, count]) => <span key={severity} className="whitespace-nowrap">{count} {isReviewSeverity(severity) ? <SeverityWord severity={severity} className="lowercase" /> : severity}</span>)}</p>}
    </div>}
    {loading ? <LoadingStatus label="Loading findings"><Skeleton className="h-5 w-48" /><Skeleton className="mt-3 h-24 w-full" /><Skeleton className="mt-3 h-24 w-full" /></LoadingStatus>
      : error ? <StateView kind="error" size="section" title="Couldn’t load the findings" description={error} action={{ label: 'Try again', onClick: onRetry }} />
      : files.length === 0 ? <p className="text-muted-foreground">The scanner reported no findings with lines to show.</p>
      : <>
        {files.map((file) => { const text = Object.hasOwn(fileText, file.path) ? fileText[file.path] : undefined; return <section key={file.path} aria-label={file.path} className="mb-7">
          <h3 className="mb-2 font-mono text-[length:var(--type-sm)] font-medium [overflow-wrap:anywhere]">{file.path} <span className="font-sans font-normal text-muted-foreground">· {file.findings.length} {file.findings.length === 1 ? 'finding' : 'findings'}</span></h3>
          {text !== undefined && <pre className="mb-3 max-h-96 overflow-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={`Text of ${file.path}`}>
            {showInvisible(text).split('\n').map((line, row) => {
              const number = row + 1
              const flagged = file.findings.some((finding) => number >= finding.line_start && number <= finding.line_end)
              return <span key={number} data-flagged={flagged || undefined} className={`grid grid-cols-[56px_minmax(0,1fr)] ${flagged ? 'bg-[var(--warning-surface)]' : ''}`}><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{number}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>
            })}
          </pre>}
          <ol className="space-y-4">
            {file.findings.map((finding, index) => <li key={`${finding.rule_id}-${finding.line_start}-${index}`}>
              {finding.evidence && text === undefined && <pre className="overflow-x-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={`${lineRange(finding)} of ${file.path}`}>
                {showInvisible(finding.evidence).split('\n').map((line, row) => <span key={row} className="grid grid-cols-[56px_minmax(0,1fr)]"><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{finding.line_start + row}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>)}
              </pre>}
              <p className="mt-1.5 text-[length:var(--type-sm)] [overflow-wrap:anywhere]">
                {isReviewSeverity(finding.severity) ? <SeverityWord severity={finding.severity} className="font-medium" /> : finding.severity} <span className="text-muted-foreground">· {lineRange(finding)} ·</span> {finding.message} <span className="font-mono text-xs text-muted-foreground">{finding.rule_id}</span>
              </p>
              {finding.truncated && <p className="text-xs text-muted-foreground">Evidence shortened by the scanner.</p>}
            </li>)}
          </ol>
        </section> })}
        {(scan?.findings_truncated || total > findings.length) && <p className="text-[length:var(--type-sm)] text-muted-foreground">Showing the first {findings.length} of {total} findings. Open the pull request’s scan for the rest.</p>}
      </>}
  </section>
}
