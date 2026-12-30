import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { StateView } from '@/components/state-view/state-view'
import { groupByFile, lineRange, showInvisible, isReviewSeverity } from '@/libs/scan-reviews/format'
import type { FileView } from '@/libs/scan-reviews/hooks'
import type { ScanFinding, ScanRun } from '@/libs/scan-reviews/types'
import { SeverityWord } from './severity'

const VERDICT_KEYS = { allow: 'securityReviews.evidence.verdict.allow', review: 'securityReviews.evidence.verdict.review', block: 'securityReviews.evidence.verdict.block', error: 'securityReviews.evidence.verdict.error', nothing_to_scan: 'securityReviews.evidence.verdict.nothing' } as const

/** What the scanner said, then every flagged file with each finding written under its lines. */
const PROBLEM_KEYS = {
  changed: 'securityReviews.evidence.problem.changed', missing: 'securityReviews.evidence.problem.missing',
  too_large: 'securityReviews.evidence.problem.tooLarge', not_text: 'securityReviews.evidence.problem.notText',
  unavailable: 'securityReviews.evidence.problem.unavailable',
} as const

/**
 * `files` holds each file's full text as the server read it from GitHub. A verified file is shown as a
 * document with the flagged lines marked; in every other state the findings keep their own snippets.
 */
export function ReviewEvidence({ scan, findings, loading, error, onRetry, scanLookupIncomplete = false, pullRequestUrl = null, scanRunId = null, files: fileViews = {}, noPullRequest = false }: { scan: ScanRun | null; findings: ScanFinding[]; loading: boolean; error: string; onRetry: () => void; scanLookupIncomplete?: boolean; pullRequestUrl?: string | null; scanRunId?: string | null; files?: Record<string, FileView>; noPullRequest?: boolean }) {
  const { t } = useTranslation('reviews')
  const files = groupByFile(findings)
  const counts = Object.entries(scan?.severity_counts ?? {}).filter(([, count]) => count > 0)
  const total = scan?.finding_count_total ?? findings.length
  const showLoading = useLoadingIndicator(loading)
  return <section aria-label={t('securityReviews.evidence.aria')}>
    {!scan && scanLookupIncomplete && <p role="status" className="mb-6 text-muted-foreground">{t('securityReviews.evidence.oldScan')}{pullRequestUrl && <> <a href={pullRequestUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{t('securityReviews.evidence.openPr')}</a></>}</p>}
    {scan && <div className="mb-6">
      <h2 className="text-[length:var(--type-base)] font-semibold">{t('securityReviews.evidence.scannerSaid', { verdict: scan.verdict ? t(VERDICT_KEYS[scan.verdict]) : t('securityReviews.evidence.noVerdict') })}</h2>
      {scan.reasons.length > 0 && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">{scan.reasons.join(' · ')}</p>}
      {counts.length > 0 && <p className="mt-1.5 flex flex-wrap gap-x-3 text-[length:var(--type-sm)]">{counts.map(([severity, count]) => <span key={severity} className="whitespace-nowrap">{count} {isReviewSeverity(severity) ? <SeverityWord severity={severity} className="lowercase" /> : severity}</span>)}</p>}
    </div>}
    {loading || showLoading ? <LoadingStatus visible={showLoading} label={t('securityReviews.evidence.loading')}><Skeleton className="h-5 w-48" /><Skeleton className="mt-3 h-24 w-full" /><Skeleton className="mt-3 h-24 w-full" /></LoadingStatus>
      : error ? <StateView kind="error" size="section" title={t('securityReviews.evidence.loadFailed')} description={error} action={{ label: t('securityReviews.tryAgain'), onClick: onRetry }} />
      : files.length === 0 ? <p className="text-muted-foreground">{t('securityReviews.evidence.noFindings')}</p>
      : <>
        {files.map((file) => { const view = Object.hasOwn(fileViews, file.path) ? fileViews[file.path] : undefined; const sameScan = view?.state === 'ready' && view.file.scan_run_id === scanRunId
          // Text read from a different (newer) scan must not replace the snippets or mark lines under this scan's verdict.
          const verified = view?.state === 'ready' && sameScan && view.file.status === 'verified' && view.file.content !== null ? view.file : null; return <section key={file.path} aria-label={file.path} className="mb-7">
          <h3 className="mb-2 font-mono text-[length:var(--type-sm)] font-medium [overflow-wrap:anywhere]">{file.path} <span className="font-sans font-normal text-muted-foreground">· {t(file.findings.length === 1 ? 'securityReviews.evidence.findingOne' : 'securityReviews.evidence.findingOther', { count: file.findings.length })}</span></h3>
          {view?.state === 'loading' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.evidence.loadingFile')}</p>}
          {view?.state === 'rate-limited' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.evidence.rateLimited', { retry: view.retryAfterSeconds ? t('securityReviews.evidence.rateLimitedRetry', { count: view.retryAfterSeconds }) : '' })} <button type="button" className="underline" onClick={view.retry}>{t('securityReviews.tryAgain')}</button></p>}
          {view?.state === 'failed' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{view.message} <button type="button" className="underline" onClick={view.retry}>{t('securityReviews.tryAgain')}</button></p>}
          {view?.state === 'ready' && !sameScan && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.evidence.otherScan')}</p>}
          {view?.state === 'ready' && sameScan && !verified && view.file.status !== 'verified' && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t(PROBLEM_KEYS[view.file.status])}</p>}
          {verified && <>
            {verified.hidden_text && <p className="mb-2 text-[length:var(--type-sm)] [overflow-wrap:anywhere]"><span className="font-medium">{t('securityReviews.evidence.hiddenDecoded')}</span> <code className="font-mono text-xs">{verified.hidden_text}</code></p>}
            {verified.invisible_count > 0 && <p className="mb-2 text-xs text-muted-foreground">{t(verified.invisible_count === 1 ? 'securityReviews.evidence.invisibleOne' : 'securityReviews.evidence.invisibleOther', { count: verified.invisible_count })}</p>}
            <pre className="mb-3 max-h-96 overflow-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={t('securityReviews.evidence.textOf', { path: file.path })}>
              {verified.content!.split('\n').map((line, row) => {
                const number = row + 1
                const flagged = verified.findings.some((finding) => number >= finding.line_start && number <= finding.line_end)
                return <span key={number} data-flagged={flagged || undefined} className={`grid grid-cols-[56px_minmax(0,1fr)] ${flagged ? 'bg-[var(--warning-surface)]' : ''}`}><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{number}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>
              })}
            </pre>
          </>}
          <ol className="space-y-4">
            {file.findings.map((finding, index) => <li key={`${finding.rule_id}-${finding.line_start}-${index}`}>
              {finding.evidence && !verified && <pre className="overflow-x-auto rounded-[var(--radius-control)] border bg-[var(--surface-panel)] py-2 text-xs leading-5" aria-label={t('securityReviews.evidence.linesOf', { lines: lineRange(finding), path: file.path })}>
                {showInvisible(finding.evidence).split('\n').map((line, row) => <span key={row} className="grid grid-cols-[56px_minmax(0,1fr)]"><span className="select-none pr-3 text-right text-muted-foreground tabular-nums">{finding.line_start + row}</span><code className="whitespace-pre-wrap break-all pr-3">{line}</code></span>)}
              </pre>}
              <p className="mt-1.5 text-[length:var(--type-sm)] [overflow-wrap:anywhere]">
                {isReviewSeverity(finding.severity) ? <SeverityWord severity={finding.severity} className="font-medium" /> : finding.severity} <span className="text-muted-foreground">· {lineRange(finding)} ·</span> {finding.message} <span className="font-mono text-xs text-muted-foreground">{finding.rule_id}</span>
              </p>
              {finding.truncated && <p className="text-xs text-muted-foreground">{t('securityReviews.evidence.shortened')}</p>}
            </li>)}
          </ol>
        </section> })}
        {(scan?.findings_truncated || total > findings.length) && <p className="text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.evidence.showing', { shown: findings.length, total })}{!noPullRequest && t('securityReviews.evidence.openScanForRest')}</p>}
      </>}
  </section>
}
