import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { Link, useLocation, useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { ApiError } from '@/libs/api/client'
import { formatDateTime } from '@/libs/platform/format'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { trainingApi, trainingKey, type TrainingDetail, type TrainingFile, type TrainingFinding, type TrainingHistoryEntry } from '@/libs/training-data/api'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useAuth } from '@/stores/auth-store'
import { count, decisionLabel, disagreementLabels, humanize, incompleteLabel, severityLabel, verdictLabel } from './format'
import './training-data.css'

export function TrainingDetailPage() {
  const { t } = useTranslation('settings')
  const { workspaceId = '', sampleId = '' } = useParams()
  const { user } = useAuth()
  const { search } = useLocation()
  const userId = user?.id ?? ''
  const detail = useQuery({
    queryKey: [...trainingKey(workspaceId, userId), 'detail', sampleId],
    queryFn: ({ signal }) => trainingApi.detail(workspaceId, sampleId, signal),
    retry: (attempt, error) => !(error instanceof ApiError && [403, 404, 422].includes(error.status)) && attempt < 2,
  })
  const training = withWorkspaceId('/training-data', workspaceId)

  return <div className="training-page training-detail">
    <Link to={{ pathname: training, search }} className="training-back"><ArrowLeft aria-hidden="true" />{t('trainingData.detail.back')}</Link>
    {detail.isPending && <div className="training-detail-grid" role="status" aria-label={t('trainingData.detail.loading')}>
      <Skeleton className="h-64 w-full" /><Skeleton className="h-96 w-full" />
    </div>}
    {detail.isError && !detail.data && (detail.error instanceof ApiError && [404, 422].includes(detail.error.status)
      ? <StateView kind="not-found" headingLevel={1} title={t('trainingData.detail.notFound')} action={{ label: t('trainingData.detail.backToData'), href: training }} />
      : detail.error instanceof ApiError && detail.error.status === 403
        ? <StateView kind="no-access" headingLevel={1} title={t('trainingData.detail.noAccess')} action={{ label: t('trainingData.detail.backToData'), href: training }} />
        : <StateView kind="error" headingLevel={1} title={t('trainingData.detail.loadError')} action={{ label: t('trainingData.detail.tryAgain'), onClick: () => void detail.refetch() }} />)}
    {detail.data && <>
      {detail.isError && <StateNotice kind="error" message={t('trainingData.detail.refreshError')} action={{ label: t('trainingData.detail.tryAgain'), onClick: () => void detail.refetch() }} />}
      <SampleDetail key={`${workspaceId}:${userId}:${sampleId}`} sample={detail.data} workspaceId={workspaceId} userId={userId} />
    </>}
  </div>
}

function SampleDetail({ sample, workspaceId, userId }: { sample: TrainingDetail; workspaceId: string; userId: string }) {
  const { t } = useTranslation('settings')
  const [fileId, setFileId] = useState<string>()
  const selected = sample.files.find((file) => file.id === fileId) ?? sample.files[0]
  const { answer, scanner } = sample
  const title = sample.files[0]?.path ?? t('trainingData.detail.defaultTitle')
  const prUrl = safeHttpsUrl(sample.links.pr_url)
  const client = useQueryClient()

  // Text the sample no longer offers (purged or unavailable) must not stay in memory, for any of its files.
  useEffect(() => {
    for (const file of sample.files) {
      if (!file.text_omitted) client.removeQueries({ queryKey: [...trainingKey(workspaceId, userId), 'file', sample.id, file.id], exact: true })
    }
  }, [client, workspaceId, userId, sample.id, sample.files])

  return <>
    <header className="training-detail-heading">
      <h1>{title}</h1>
      <p>{sample.repository_full_name}{sample.pr_number == null ? '' : ` #${sample.pr_number}`} · {count(sample.files.length, 'file')}</p>
      {!sample.complete && <span className="training-label">{[t('trainingData.incomplete'), incompleteLabel(sample.incomplete_reason)].filter(Boolean).join(' · ')}</span>}
    </header>
    <div className="training-detail-grid">
      <div className="training-detail-info">
        <section className="training-detail-section">
          <h2>{t('trainingData.detail.humanSaid')}</h2>
          <p><strong>{decisionLabel(answer.decision)}</strong> · <span data-severity={answer.severity}>{severityLabel(answer.severity)}</span></p>
          {answer.risk_types.length > 0 && <div className="training-tags">{answer.risk_types.map((risk) => <span key={risk.key} className="training-label">{risk.name}</span>)}</div>}
          {answer.reason && <p className="training-review-reason">{answer.reason}</p>}
          <p className="training-quiet">{answer.reviewer_name ?? t('trainingData.page.unknownReviewer')} · <time dateTime={answer.decided_at}>{formatDateTime(answer.decided_at)}</time>{answer.revision > 1 && ` · ${t('trainingData.page.edited')}`}</p>
        </section>
        <section className="training-detail-section">
          <h2>{t('trainingData.detail.scannerSaid')}</h2>
          <p><strong>{verdictLabel(scanner.verdict)}</strong>{Object.entries(scanner.severity_counts ?? {}).filter(([, total]) => total > 0).map(([severity, total]) => ` · ${total} ${severityLabel(severity)}`)}</p>
          {(scanner.reasons?.length ?? 0) > 0 && <ul className="training-bullets">{scanner.reasons?.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
          {answer.disagreement.length > 0 && <div className="training-tags">{answer.disagreement.map((item) => <span key={item} className="training-label">{disagreementLabels[item]}</span>)}</div>}
          {scanner.findings_truncated && <p className="training-quiet">{t('trainingData.detail.partialFindings')}</p>}
          {sample.other_findings.length > 0 && <details><summary>{t('trainingData.detail.otherFindings', { count: sample.other_findings.length })}</summary><ul>{sample.other_findings.map((item, index) => <li key={index}><Finding finding={item} showPath /></li>)}</ul></details>}
        </section>
        <TrainingExclusion workspaceId={workspaceId} userId={userId} sample={sample} />
        <section className="training-detail-section">
          <h2>{t('trainingData.detail.history')}</h2>
          {sample.history.length ? <History entries={sample.history} /> : <p className="training-quiet">{t('trainingData.detail.noHistory')}</p>}
        </section>
        <section className="training-detail-section training-links" aria-label={t('trainingData.detail.sourceLinks')}>
          {prUrl && <a href={prUrl} target="_blank" rel="noreferrer">{t('trainingData.detail.openPullRequest')}{sample.pr_number == null ? '' : ` #${sample.pr_number}`} <ExternalLink aria-hidden="true" /></a>}
          <ScanLink workspaceId={workspaceId} userId={userId} sample={sample} />
          <Link to={withWorkspaceId(`/security-reviews/${encodeURIComponent(sample.links.review_id)}`, workspaceId)}>{t('trainingData.detail.openSecurityReview')}</Link>
          {(scanner.scanner_version || scanner.rulepack_version || scanner.policy_source) && <p className="training-quiet">
            {[scanner.scanner_version && t('trainingData.detail.scannerVersion', { version: scanner.scanner_version }), scanner.rulepack_version && t('trainingData.detail.rulepackVersion', { version: scanner.rulepack_version }), scanner.policy_source && t('trainingData.detail.policySource', { name: humanize(scanner.policy_source) }), scanner.policy_version].filter(Boolean).join(' · ')}
          </p>}
        </section>
      </div>
      <section className="training-file" aria-label={t('trainingData.detail.capturedFileAria')}>
        {sample.files.length > 1 && <label className="training-file-picker">{t('trainingData.detail.capturedFile')}
          <select className="training-select" value={selected?.id ?? ''} onChange={(event) => setFileId(event.target.value)}>
            {sample.files.map((file) => <option key={file.id} value={file.id}>{file.path}</option>)}
          </select>
        </label>}
        {selected ? <CapturedFile key={selected.id} file={selected} sampleId={sample.id} workspaceId={workspaceId} userId={userId} />
          : <StateView kind="empty" size="section" title={t('trainingData.detail.noFiles')} />}
      </section>
    </div>
  </>
}

function TrainingExclusion({ workspaceId, userId, sample }: { workspaceId: string; userId: string; sample: TrainingDetail }) {
  const { t } = useTranslation('settings')
  const client = useQueryClient()
  const root = trainingKey(workspaceId, userId)
  const key = [...root, 'detail', sample.id]
  const change = useMutation({
    mutationFn: (excluded: boolean) => trainingApi.exclude(workspaceId, sample.id, excluded),
    onSuccess: async (exclusion) => {
      await client.cancelQueries({ queryKey: key })
      client.setQueryData<TrainingDetail>(key, (current) => current && {
        ...current, excluded: exclusion.excluded, excluded_at: exclusion.excluded_at, excluded_by: exclusion.excluded_by, excluded_by_name: null,
      })
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: [...root, 'samples'] }),
        client.invalidateQueries({ queryKey: [...root, 'summary'] }),
      ])
    },
  })
  return <section className="training-detail-section">
    <div className="training-exclusion">
      <h2 id="training-exclusion-label">{t('trainingData.detail.excludeTitle')}</h2>
      <Switch aria-labelledby="training-exclusion-label" aria-describedby="training-exclusion-help" checked={sample.excluded}
        disabled={change.isPending} onCheckedChange={(excluded) => change.mutate(excluded)} />
    </div>
    <p id="training-exclusion-help" className="training-quiet">{t('trainingData.detail.excludeHelp')}</p>
    {sample.excluded && sample.excluded_at && <p className="training-quiet">{sample.excluded_by_name ? t('trainingData.detail.excludedBy', { name: sample.excluded_by_name }) : t('trainingData.detail.excluded')} <time dateTime={sample.excluded_at}>{formatDateTime(sample.excluded_at)}</time></p>}
    {change.isError && <StateNotice kind="error" message={t('trainingData.detail.excludeError')} />}
  </section>
}

function ScanLink({ workspaceId, userId, sample }: { workspaceId: string; userId: string; sample: TrainingDetail }) {
  const { t } = useTranslation('settings')
  const [requested, setRequested] = useState(false)
  const scan = useQuery({
    queryKey: [...trainingKey(workspaceId, userId), 'scan-link', sample.links.scan_run_id],
    enabled: requested,
    retry: false,
    queryFn: async ({ signal }) => {
      // Three pages at most: there is no lookup by scan id yet, and history can be very long.
      for (let offset = 0; offset < 300; offset += 100) {
        const scans = await trainingApi.scans(workspaceId, sample.links.repository_id, offset, signal)
        const match = scans.find((item) => item.id === sample.links.scan_run_id && item.authority === 'trusted')
        const [owner, repo] = sample.repository_full_name.split('/')
        if (match && owner && repo) return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${match.provider_run_id}`
        if (scans.length < 100) return null
      }
      return null
    },
  })

  if (scan.data) return <a href={scan.data} target="_blank" rel="noreferrer">{t('trainingData.detail.openCapturedScan')} <ExternalLink aria-hidden="true" /></a>
  const prUrl = safeHttpsUrl(sample.links.pr_url)
  if (scan.data === null) return <p className="training-quiet" role="status">
    {t('trainingData.detail.scanNotFound')}
    {prUrl && <> <a href={prUrl} target="_blank" rel="noreferrer">{t('trainingData.detail.lookOnPullRequest')} <ExternalLink aria-hidden="true" /></a></>}
  </p>
  return <button className="training-text-button" type="button" disabled={requested && scan.isFetching} onClick={() => {
    if (requested) void scan.refetch()
    else setRequested(true)
  }}>{scan.isFetching ? t('trainingData.detail.lookingUpScan') : scan.isError ? t('trainingData.detail.retryScan') : t('trainingData.detail.findScan')}</button>
}

const historyKeys = {
  captured: 'trainingData.detail.historyCaptured',
  edited: 'trainingData.detail.historyEdited',
  excluded: 'trainingData.detail.historyExcluded',
  included: 'trainingData.detail.historyIncluded',
  text_purged: 'trainingData.detail.historyPurged',
} as const satisfies Record<TrainingHistoryEntry['kind'], string>

function History({ entries }: { entries: TrainingHistoryEntry[] }) {
  const { t } = useTranslation('settings')
  return <ol className="training-history-list">
    {[...entries].reverse().map((entry) => {
      const { decision, severity, reason, risk_type_keys: riskTypes } = entry.details
      return <li key={entry.id}>
        <strong>{t(historyKeys[entry.kind])}</strong>
        <p><time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time>{entry.actor_name && ` · ${entry.actor_name}`}{entry.revision && ` · ${t('trainingData.detail.revision', { count: entry.revision })}`}</p>
        {(typeof decision === 'string' || typeof severity === 'string') && <p>{[decision, severity].filter((value): value is string => typeof value === 'string').map(humanize).join(' · ')}</p>}
        {Array.isArray(riskTypes) && riskTypes.length > 0 && <p>{riskTypes.filter((value): value is string => typeof value === 'string').map(humanize).join(' · ')}</p>}
        {typeof reason === 'string' && reason && <p className="training-review-reason">{reason}</p>}
      </li>
    })}
  </ol>
}

function CapturedFile({ file, workspaceId, userId, sampleId }: { file: TrainingFile; workspaceId: string; userId: string; sampleId: string }) {
  const { t } = useTranslation('settings')
  const text = useQuery({
    queryKey: [...trainingKey(workspaceId, userId), 'file', sampleId, file.id],
    queryFn: ({ signal }) => trainingApi.file(workspaceId, sampleId, file.id, signal),
    enabled: file.text_omitted && file.text === null,
  })
  // Only while the sample still says the text was left out: once purged, a cached copy must not come back.
  const captured = file.text_omitted ? text.data ?? file : file
  return <div>
    <h2 className="training-file-title">{file.path}</h2>
    {file.text_omitted && text.isPending && <Skeleton className="m-4 h-72" aria-label={t('trainingData.detail.loadingFile')} role="status" />}
    {file.text_omitted && text.isError && <StateView kind="error" size="section" title={t('trainingData.detail.loadFileError')} action={{ label: t('trainingData.detail.tryAgain'), onClick: () => void text.refetch() }} />}
    {captured.text !== null && <FileText file={captured} />}
    {captured.text === null && !captured.text_omitted && <StateView kind="empty" size="inline"
      title={captured.status === 'purged' ? t('trainingData.detail.purgedTitle') : t('trainingData.detail.unavailableTitle')}
      description={captured.detail ?? (incompleteLabel(captured.status) || undefined)} />}
    {captured.text === null && <StandaloneFindings findings={captured.findings} />}
    {captured.hidden_text && <details className="training-hidden-text"><summary>{t('trainingData.detail.hiddenSummary')}</summary><pre dir="ltr">{captured.hidden_text}</pre></details>}
  </div>
}

function FileText({ file }: { file: TrainingFile }) {
  const { t } = useTranslation('settings')
  const [visible, setVisible] = useState(500)
  const lines = (file.text ?? '').split(/\r?\n/)
  const findings = new Map<number, TrainingFinding[]>()
  const unplaced: TrainingFinding[] = []
  for (const item of file.findings) {
    const line = item.line_start
    if (!line || line < 1 || line > lines.length) unplaced.push(item)
    else findings.set(line, [...(findings.get(line) ?? []), item])
  }
  return <>
    {file.invisible_count > 0 && <p className="training-file-note">{count(file.invisible_count, 'invisible character')}{t('trainingData.detail.invisibleSuffix')}</p>}
    <div className="training-file-code" role="region" aria-label={t('trainingData.detail.fileAria')} tabIndex={0}>
      {lines.slice(0, visible).map((line, index) => <div key={index} className="training-code-row">
        <span className="training-line-number" aria-hidden="true">{index + 1}</span>
        <div>
          <code dir="ltr">{line || '\u00a0'}</code>
          {findings.get(index + 1)?.map((finding, id) => <Finding key={id} finding={finding} />)}
        </div>
      </div>)}
    </div>
    {visible < lines.length && <div className="training-more"><Button variant="outline" onClick={() => setVisible((previous) => previous + 500)}>{t('trainingData.detail.showMoreLines')}</Button></div>}
    <StandaloneFindings findings={unplaced} />
  </>
}

function StandaloneFindings({ findings }: { findings: TrainingFinding[] }) {
  const { t } = useTranslation('settings')
  if (!findings.length) return null
  return <ul className="training-standalone-findings" aria-label={t('trainingData.detail.findingsAria')}>{findings.map((finding, index) => <li key={index}><Finding finding={finding} /></li>)}</ul>
}

function Finding({ finding, showPath = false }: { finding: TrainingFinding; showPath?: boolean }) {
  const { t } = useTranslation('settings')
  const range = finding.line_start ? (finding.line_end && finding.line_end !== finding.line_start ? t('trainingData.detail.lineRange', { start: finding.line_start, end: finding.line_end }) : t('trainingData.detail.line', { start: finding.line_start })) : ''
  const severity = finding.severity ?? finding.level
  return <div className="training-finding">
    {severity && <span className="training-label" data-severity={severity}>{humanize(severity)}</span>}
    {showPath && finding.path && <span>{finding.path}</span>}
    {range && <span className="training-quiet">{range}</span>}
    <span>{finding.message ?? finding.rule_id ?? t('trainingData.detail.scannerFinding')}</span>
    {finding.message && finding.rule_id && <code>{finding.rule_id}</code>}
    {finding.evidence && <details><summary>{t('trainingData.detail.evidence')}</summary><pre dir="ltr">{finding.evidence}</pre></details>}
  </div>
}
