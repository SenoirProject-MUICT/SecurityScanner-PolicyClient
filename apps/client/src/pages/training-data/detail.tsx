import { useEffect, useState } from 'react'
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
import { count, disagreementLabels, humanize, incompleteLabel, verdictLabel } from './format'
import './training-data.css'

export function TrainingDetailPage() {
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
    <Link to={{ pathname: training, search }} className="training-back"><ArrowLeft aria-hidden="true" />Training data</Link>
    {detail.isPending && <div className="training-detail-grid" role="status" aria-label="Loading training sample">
      <Skeleton className="h-64 w-full" /><Skeleton className="h-96 w-full" />
    </div>}
    {detail.isError && !detail.data && (detail.error instanceof ApiError && [404, 422].includes(detail.error.status)
      ? <StateView kind="not-found" headingLevel={1} title="Training sample not found" action={{ label: 'Back to training data', href: training }} />
      : detail.error instanceof ApiError && detail.error.status === 403
        ? <StateView kind="no-access" headingLevel={1} title="You can’t open this sample" action={{ label: 'Back to training data', href: training }} />
        : <StateView kind="error" headingLevel={1} title="Could not load the training sample" action={{ label: 'Try again', onClick: () => void detail.refetch() }} />)}
    {detail.data && <>
      {detail.isError && <StateNotice kind="error" message="Could not refresh this sample." action={{ label: 'Try again', onClick: () => void detail.refetch() }} />}
      <SampleDetail key={`${workspaceId}:${userId}:${sampleId}`} sample={detail.data} workspaceId={workspaceId} userId={userId} />
    </>}
  </div>
}

function SampleDetail({ sample, workspaceId, userId }: { sample: TrainingDetail; workspaceId: string; userId: string }) {
  const [fileId, setFileId] = useState<string>()
  const selected = sample.files.find((file) => file.id === fileId) ?? sample.files[0]
  const { answer, scanner } = sample
  const title = sample.files[0]?.path ?? 'Training sample'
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
      {!sample.complete && <span className="training-label">{['Incomplete', incompleteLabel(sample.incomplete_reason)].filter(Boolean).join(' · ')}</span>}
    </header>
    <div className="training-detail-grid">
      <div className="training-detail-info">
        <section className="training-detail-section">
          <h2>Human said</h2>
          <p><strong>{humanize(answer.decision)}</strong> · <span data-severity={answer.severity}>{humanize(answer.severity)}</span></p>
          {answer.risk_types.length > 0 && <div className="training-tags">{answer.risk_types.map((risk) => <span key={risk.key} className="training-label">{risk.name}</span>)}</div>}
          {answer.reason && <p className="training-review-reason">{answer.reason}</p>}
          <p className="training-quiet">{answer.reviewer_name ?? 'Unknown reviewer'} · <time dateTime={answer.decided_at}>{formatDateTime(answer.decided_at)}</time>{answer.revision > 1 && ' · Edited'}</p>
        </section>
        <section className="training-detail-section">
          <h2>Scanner said</h2>
          <p><strong>{verdictLabel(scanner.verdict)}</strong>{Object.entries(scanner.severity_counts ?? {}).filter(([, total]) => total > 0).map(([severity, total]) => ` · ${total} ${severity}`)}</p>
          {(scanner.reasons?.length ?? 0) > 0 && <ul className="training-bullets">{scanner.reasons?.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
          {answer.disagreement.length > 0 && <div className="training-tags">{answer.disagreement.map((item) => <span key={item} className="training-label">{disagreementLabels[item]}</span>)}</div>}
          {scanner.findings_truncated && <p className="training-quiet">The captured scan contains a partial list of findings.</p>}
          {sample.other_findings.length > 0 && <details><summary>Other scan findings ({sample.other_findings.length})</summary><ul>{sample.other_findings.map((item, index) => <li key={index}><Finding finding={item} showPath /></li>)}</ul></details>}
        </section>
        <TrainingExclusion workspaceId={workspaceId} userId={userId} sample={sample} />
        <section className="training-detail-section">
          <h2>History</h2>
          {sample.history.length ? <History entries={sample.history} /> : <p className="training-quiet">No history recorded.</p>}
        </section>
        <section className="training-detail-section training-links" aria-label="Source links">
          {prUrl && <a href={prUrl} target="_blank" rel="noreferrer">Open pull request{sample.pr_number == null ? '' : ` #${sample.pr_number}`} <ExternalLink aria-hidden="true" /></a>}
          <ScanLink workspaceId={workspaceId} userId={userId} sample={sample} />
          <Link to={withWorkspaceId(`/security-reviews/${encodeURIComponent(sample.links.review_id)}`, workspaceId)}>Open security review</Link>
          {(scanner.scanner_version || scanner.rulepack_version || scanner.policy_source) && <p className="training-quiet">
            {[scanner.scanner_version && `Scanner ${scanner.scanner_version}`, scanner.rulepack_version && `Rulepack ${scanner.rulepack_version}`, scanner.policy_source && `Policy ${humanize(scanner.policy_source)}`, scanner.policy_version].filter(Boolean).join(' · ')}
          </p>}
        </section>
      </div>
      <section className="training-file" aria-label="Captured file text">
        {sample.files.length > 1 && <label className="training-file-picker">Captured file
          <select className="training-select" value={selected?.id ?? ''} onChange={(event) => setFileId(event.target.value)}>
            {sample.files.map((file) => <option key={file.id} value={file.id}>{file.path}</option>)}
          </select>
        </label>}
        {selected ? <CapturedFile key={selected.id} file={selected} sampleId={sample.id} workspaceId={workspaceId} userId={userId} />
          : <StateView kind="empty" size="section" title="No files were captured" />}
      </section>
    </div>
  </>
}

function TrainingExclusion({ workspaceId, userId, sample }: { workspaceId: string; userId: string; sample: TrainingDetail }) {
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
      <h2 id="training-exclusion-label">Exclude from training</h2>
      <Switch aria-labelledby="training-exclusion-label" aria-describedby="training-exclusion-help" checked={sample.excluded}
        disabled={change.isPending} onCheckedChange={(excluded) => change.mutate(excluded)} />
    </div>
    <p id="training-exclusion-help" className="training-quiet">Keep this sample here and leave it out of fine-tuning downloads. Changes are recorded in History.</p>
    {sample.excluded && sample.excluded_at && <p className="training-quiet">Excluded {sample.excluded_by_name && `by ${sample.excluded_by_name} `}<time dateTime={sample.excluded_at}>{formatDateTime(sample.excluded_at)}</time></p>}
    {change.isError && <StateNotice kind="error" message="Could not update this sample’s exclusion. Try again." />}
  </section>
}

function ScanLink({ workspaceId, userId, sample }: { workspaceId: string; userId: string; sample: TrainingDetail }) {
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

  if (scan.data) return <a href={scan.data} target="_blank" rel="noreferrer">Open captured scan on GitHub <ExternalLink aria-hidden="true" /></a>
  const prUrl = safeHttpsUrl(sample.links.pr_url)
  if (scan.data === null) return <p className="training-quiet" role="status">
    We couldn’t find the captured scan in recent runs.
    {prUrl && <> <a href={prUrl} target="_blank" rel="noreferrer">Look for it on the pull request <ExternalLink aria-hidden="true" /></a></>}
  </p>
  return <button className="training-text-button" type="button" disabled={requested && scan.isFetching} onClick={() => {
    if (requested) void scan.refetch()
    else setRequested(true)
  }}>{scan.isFetching ? 'Looking up the captured scan…' : scan.isError ? 'Retry scan lookup' : 'Find captured scan on GitHub'}</button>
}

const historyLabels: Record<TrainingHistoryEntry['kind'], string> = {
  captured: 'Captured review',
  edited: 'Edited review',
  excluded: 'Excluded from training',
  included: 'Included in training',
  text_purged: 'Expired file text deleted',
}

function History({ entries }: { entries: TrainingHistoryEntry[] }) {
  return <ol className="training-history-list">
    {[...entries].reverse().map((entry) => {
      const { decision, severity, reason, risk_type_keys: riskTypes } = entry.details
      return <li key={entry.id}>
        <strong>{historyLabels[entry.kind]}</strong>
        <p><time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time>{entry.actor_name && ` · ${entry.actor_name}`}{entry.revision && ` · Revision ${entry.revision}`}</p>
        {(typeof decision === 'string' || typeof severity === 'string') && <p>{[decision, severity].filter((value): value is string => typeof value === 'string').map(humanize).join(' · ')}</p>}
        {Array.isArray(riskTypes) && riskTypes.length > 0 && <p>{riskTypes.filter((value): value is string => typeof value === 'string').map(humanize).join(' · ')}</p>}
        {typeof reason === 'string' && reason && <p className="training-review-reason">{reason}</p>}
      </li>
    })}
  </ol>
}

function CapturedFile({ file, workspaceId, userId, sampleId }: { file: TrainingFile; workspaceId: string; userId: string; sampleId: string }) {
  const text = useQuery({
    queryKey: [...trainingKey(workspaceId, userId), 'file', sampleId, file.id],
    queryFn: ({ signal }) => trainingApi.file(workspaceId, sampleId, file.id, signal),
    enabled: file.text_omitted && file.text === null,
  })
  // Only while the sample still says the text was left out: once purged, a cached copy must not come back.
  const captured = file.text_omitted ? text.data ?? file : file
  return <div>
    <h2 className="training-file-title">{file.path}</h2>
    {file.text_omitted && text.isPending && <Skeleton className="m-4 h-72" aria-label="Loading file text" role="status" />}
    {file.text_omitted && text.isError && <StateView kind="error" size="section" title="Could not load file text" action={{ label: 'Try again', onClick: () => void text.refetch() }} />}
    {captured.text !== null && <FileText file={captured} />}
    {captured.text === null && !captured.text_omitted && <StateView kind="empty" size="inline"
      title={captured.status === 'purged' ? 'File text was deleted by the retention setting' : 'File text is unavailable'}
      description={captured.detail ?? (incompleteLabel(captured.status) || undefined)} />}
    {captured.text === null && <StandaloneFindings findings={captured.findings} />}
    {captured.hidden_text && <details className="training-hidden-text"><summary>Decoded Unicode tag text</summary><pre dir="ltr">{captured.hidden_text}</pre></details>}
  </div>
}

function FileText({ file }: { file: TrainingFile }) {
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
    {file.invisible_count > 0 && <p className="training-file-note">{count(file.invisible_count, 'invisible character')} shown as Unicode code points.</p>}
    <div className="training-file-code" role="region" aria-label="File text and line findings" tabIndex={0}>
      {lines.slice(0, visible).map((line, index) => <div key={index} className="training-code-row">
        <span className="training-line-number" aria-hidden="true">{index + 1}</span>
        <div>
          <code dir="ltr">{line || '\u00a0'}</code>
          {findings.get(index + 1)?.map((finding, id) => <Finding key={id} finding={finding} />)}
        </div>
      </div>)}
    </div>
    {visible < lines.length && <div className="training-more"><Button variant="outline" onClick={() => setVisible((previous) => previous + 500)}>Show more lines</Button></div>}
    <StandaloneFindings findings={unplaced} />
  </>
}

function StandaloneFindings({ findings }: { findings: TrainingFinding[] }) {
  if (!findings.length) return null
  return <ul className="training-standalone-findings" aria-label="Scanner findings">{findings.map((finding, index) => <li key={index}><Finding finding={finding} /></li>)}</ul>
}

function Finding({ finding, showPath = false }: { finding: TrainingFinding; showPath?: boolean }) {
  const range = finding.line_start ? `Line ${finding.line_start}${finding.line_end && finding.line_end !== finding.line_start ? `–${finding.line_end}` : ''}` : ''
  const severity = finding.severity ?? finding.level
  return <div className="training-finding">
    {severity && <span className="training-label" data-severity={severity}>{humanize(severity)}</span>}
    {showPath && finding.path && <span>{finding.path}</span>}
    {range && <span className="training-quiet">{range}</span>}
    <span>{finding.message ?? finding.rule_id ?? 'Scanner finding'}</span>
    {finding.message && finding.rule_id && <code>{finding.rule_id}</code>}
    {finding.evidence && <details><summary>Evidence</summary><pre dir="ltr">{finding.evidence}</pre></details>}
  </div>
}
