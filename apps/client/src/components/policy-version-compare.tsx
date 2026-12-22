import { Fragment, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { policyLifecycleLabels, policySeverity, type Policy, type PolicyVersion } from '@/libs/policies'
import { formatDay } from '@/libs/policies/status-view'
import {
  diffVersionText,
  versionComparisonState,
  type ComparableVersion,
  type TextDiffLine,
  type TextDiffSegment,
  type TextDiffStats,
  type VersionComparisonState,
  type VersionTextDiff,
} from '@/libs/policies/version-diff'
import { usePolicyVersions } from '@/libs/policies/version-hooks'
import { cn } from '@/libs/utils'
import './policy-version-compare.css'

const noVersions: PolicyVersion[] = []

export type VersionCompareProps = {
  policy: Policy
  open: boolean
  onOpenChange: (open: boolean) => void
  initialFromVersion?: number
  initialToVersion?: number
  /** Where focus goes after the dialog closes; the trigger usually returns it to itself. */
  returnFocus?: () => HTMLElement | null
}

type VersionSelection = { from?: number; to?: number }
type VersionEnd = 'from' | 'to'

/**
 * The version text comparison dialog. A pure overlay, so the Policy detail redesign can embed
 * it from the byline with its own trigger, or use `PolicyVersionCompareTrigger` below.
 */
export function VersionCompare({ policy, open, onOpenChange, initialFromVersion, initialToVersion, returnFocus }: VersionCompareProps) {
  const [selection, setSelection] = useState<VersionSelection>(() => ({ from: initialFromVersion, to: initialToVersion }))
  const { versions, isLoading, error, errorStatus, refetch } = usePolicyVersions(policy.id, { enabled: open })

  const ordered = useMemo(() => [...(versions.length ? versions : noVersions)].sort((a, b) => b.version - a.version), [versions])
  const selectedFrom = selection.from !== undefined ? ordered.find((version) => version.version === selection.from) : undefined
  const selectedTo = selection.to !== undefined ? ordered.find((version) => version.version === selection.to) : undefined
  const toVersion = selectedTo ?? ordered[0]
  let fromVersion = selectedFrom ?? ordered[1] ?? ordered[0]
  if (fromVersion && toVersion && fromVersion.version === toVersion.version) {
    fromVersion = ordered.find((version) => version.version !== toVersion.version) ?? fromVersion
  }

  const pairState: VersionComparisonState | null = ordered.length && fromVersion && toVersion
    ? versionComparisonState(ordered, fromVersion, toVersion)
    : null
  const ready = pairState === 'ready'
  const diff = useMemo(
    () => ready && fromVersion && toVersion ? diffVersionText(fromVersion.description, toVersion.description) : null,
    [ready, fromVersion, toVersion],
  )

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) setSelection({ from: initialFromVersion, to: initialToVersion })
    onOpenChange(nextOpen)
  }

  function selectVersion(end: VersionEnd, version: number) {
    if (!fromVersion || !toVersion) return
    const next = end === 'from'
      ? { from: version, to: toVersion.version }
      : { from: fromVersion.version, to: version }
    if (next.from === next.to) return
    setSelection(next)
  }

  const finalFocus = returnFocus ? { finalFocus: returnFocus } : {}

  return <Dialog open={open} onOpenChange={handleOpenChange}>
    <DialogContent className="policy-dialog policy-version-compare-dialog" overlayClassName="policy-dialog-overlay" {...finalFocus}>
      <span className="policy-dialog-handle" aria-hidden="true" />
      <DialogHeader className="policy-dialog-header">
        <DialogTitle>Compare versions</DialogTitle>
        <DialogDescription>See what changed in the policy text and severity between two versions.</DialogDescription>
      </DialogHeader>
      <div className="version-compare-scroll">
        {isLoading ? <VersionCompareSkeleton />
          : error && ordered.length === 0 ? (errorStatus === 401 || errorStatus === 403
            ? <StateView className="version-compare-state" size="section" headingLevel={3} kind="no-access" title="You can’t view these versions" description="Only people in this workspace can read a policy’s version history." />
            : <StateView className="version-compare-state" size="section" headingLevel={3} kind="error" title="Versions didn’t load" description={error || 'The server didn’t respond. Check your connection and try again.'} action={{ label: 'Try again', onClick: () => void refetch() }} />)
          : ordered.length === 0
            ? <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title="No versions yet" description="Versions show up here after this policy is saved." />
            : <>
              {error && <StateNotice kind="error" message="Couldn’t refresh the versions. You’re seeing the ones loaded earlier." action={{ label: 'Try again', onClick: () => void refetch() }} />}
              {ordered.length >= 2 && fromVersion && toVersion && <VersionControls versions={ordered} fromVersion={fromVersion} toVersion={toVersion} onSelect={selectVersion} />}
              {ordered.length >= 2 && fromVersion && toVersion && <VersionSeverity fromVersion={fromVersion} toVersion={toVersion} />}
              {pairState && pairState !== 'ready' && fromVersion && toVersion
                ? <VersionPairState state={pairState} fromVersion={fromVersion} toVersion={toVersion} />
                : ready && fromVersion && toVersion && diff
                  ? <>
                    <VersionOverview fromVersion={fromVersion} toVersion={toVersion} stats={diff.stats} />
                    <VersionDiff key={`${fromVersion.version}:${toVersion.version}`} diff={diff} fromVersion={fromVersion} toVersion={toVersion} />
                  </>
                  : null}
            </>}
      </div>
      <DialogFooter className="policy-dialog-footer">
        <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>Close</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** A quiet link-style trigger that owns its dialog, ready to drop into the policy meta line or byline. */
export function PolicyVersionCompareTrigger({ policy, className }: { policy: Policy; className?: string }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return <>
    <Button
      ref={triggerRef}
      type="button"
      variant="link"
      size="sm"
      className={cn('version-compare-trigger', className)}
      aria-haspopup="dialog"
      onClick={() => setOpen(true)}
    >
      Compare versions
    </Button>
    <VersionCompare policy={policy} open={open} onOpenChange={setOpen} returnFocus={() => triggerRef.current} />
  </>
}

function versionOptionLabel(version: PolicyVersion) {
  const when = version.createdAt ? formatDay(version.createdAt) : 'date unknown'
  return `v${version.version} · ${policyLifecycleLabels[version.status]} · ${when}`
}

function VersionControls({ versions, fromVersion, toVersion, onSelect }: {
  versions: PolicyVersion[]
  fromVersion: PolicyVersion
  toVersion: PolicyVersion
  onSelect: (end: VersionEnd, version: number) => void
}) {
  const idPrefix = useId()
  return <div className="version-compare-controls">
    <div className="version-compare-field">
      <label htmlFor={`${idPrefix}-from`}>From version</label>
      <select id={`${idPrefix}-from`} value={fromVersion.version} onChange={(event) => onSelect('from', Number(event.target.value))}>
        {versions.map((version) => <option key={version.version} value={version.version} disabled={version.version === toVersion.version}>{versionOptionLabel(version)}</option>)}
      </select>
    </div>
    <span className="version-compare-arrow" aria-hidden="true">→</span>
    <div className="version-compare-field">
      <label htmlFor={`${idPrefix}-to`}>To version</label>
      <select id={`${idPrefix}-to`} value={toVersion.version} onChange={(event) => onSelect('to', Number(event.target.value))}>
        {versions.map((version) => <option key={version.version} value={version.version} disabled={version.version === fromVersion.version}>{versionOptionLabel(version)}</option>)}
      </select>
    </div>
  </div>
}

/** Severity sits above the text comparison, so a version that only changed severity still shows it. */
function VersionSeverity({ fromVersion, toVersion }: { fromVersion: PolicyVersion; toVersion: PolicyVersion }) {
  const from = policySeverity(fromVersion)
  const to = policySeverity(toVersion)
  return <p className="version-compare-summary" role="group" aria-label="Severity">
    {from === to
      ? <>Severity is <SeverityWord severity={to} /> in both versions</>
      : <>Severity changed from <SeverityWord severity={from} /> to <SeverityWord severity={to} /></>}
  </p>
}

function VersionPairState({ state, fromVersion, toVersion }: { state: Exclude<VersionComparisonState, 'ready'>; fromVersion: ComparableVersion; toVersion: ComparableVersion }) {
  if (state === 'first-version') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title="Only one version so far"
      description={`This policy hasn’t changed since v${fromVersion.version} was saved. Versions to compare show up here after an edit.`} />
  }
  if (state === 'identical-text') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="done"
      title={`No text changes between v${fromVersion.version} and v${toVersion.version}`}
      description="Both versions have the same policy text. Labels, dates or other details may still differ." />
  }
  if (state === 'no-text') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title="No policy text to compare"
      description={`Neither v${fromVersion.version} nor v${toVersion.version} has policy text yet.`} />
  }
  const legacy = isLegacyBlank(fromVersion) ? fromVersion : toVersion
  return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty"
    title={`v${legacy.version} has no saved text`}
    description="It was saved before policy text history was kept, so there’s nothing to compare. Try comparing two newer versions." />
}

function isLegacyBlank(version: ComparableVersion) {
  return version.description.trim() === '' && version.createdAt === null
}

function VersionOverview({ fromVersion, toVersion, stats }: { fromVersion: PolicyVersion; toVersion: PolicyVersion; stats: TextDiffStats }) {
  return <div className="version-compare-overview">
    <p className="version-compare-summary" role="status">From v{fromVersion.version} to v{toVersion.version}: {summarizeChanges(stats)}</p>
    <ul className="version-compare-legend" aria-label="How changes are marked">
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--added" aria-hidden="true">+</span>Added</li>
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--removed" aria-hidden="true">−</span>Removed</li>
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--changed" aria-hidden="true">±</span>Changed</li>
    </ul>
  </div>
}

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return count === 1 ? singular : plural
}

function summarizeChanges(stats: TextDiffStats) {
  const parts: string[] = []
  if (stats.addedWords > 0) parts.push(`${stats.addedWords} ${pluralize(stats.addedWords, 'word')} added`)
  if (stats.removedWords > 0) parts.push(`${stats.removedWords} ${pluralize(stats.removedWords, 'word')} removed`)
  if (!parts.length) {
    if (stats.addedLines > 0) parts.push(`${stats.addedLines} ${pluralize(stats.addedLines, 'line')} added`)
    if (stats.removedLines > 0) parts.push(`${stats.removedLines} ${pluralize(stats.removedLines, 'line')} removed`)
    if (stats.changedLines > 0) parts.push(`${stats.changedLines} ${pluralize(stats.changedLines, 'line')} changed`)
  }
  return parts.length ? parts.join(', ') : 'policy text changed'
}

function VersionDiff({ diff, fromVersion, toVersion }: { diff: VersionTextDiff; fromVersion: PolicyVersion; toVersion: PolicyVersion }) {
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<number>>(() => new Set())
  function toggleFold(index: number) {
    setExpandedFolds((previous) => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  return <div className="version-compare-diff" role="group" aria-label={`Text changes from v${fromVersion.version} to v${toVersion.version}`}>
    {diff.rows.map((row, index) => {
      if (row.kind !== 'fold') return <DiffLine key={`line-${index}`} line={row} />
      const expanded = expandedFolds.has(index)
      const label = `${row.count} unchanged ${pluralize(row.count, 'line')}`
      return <Fragment key={`fold-${index}`}>
        {expanded && row.lines.map((line, lineIndex) => <DiffLine key={`fold-${index}-${lineIndex}`} line={line} />)}
        <div className="version-compare-fold-row">
          <button type="button" className="version-compare-fold-button" aria-expanded={expanded} onClick={() => toggleFold(index)}>
            {expanded ? <ChevronUp className="version-compare-fold-icon" aria-hidden="true" /> : <ChevronDown className="version-compare-fold-icon" aria-hidden="true" />}
            {expanded ? `Hide ${label}` : `Show ${label}`}
          </button>
        </div>
      </Fragment>
    })}
  </div>
}

function DiffLine({ line }: { line: TextDiffLine }) {
  const marker = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : line.kind === 'changed' ? '±' : ''
  const lineNumber = line.kind === 'removed' ? line.fromLine : line.toLine
  return <div className={`version-compare-line version-compare-line--${line.kind}`}>
    <span className={`version-compare-marker version-compare-marker--${line.kind}`} aria-hidden="true">{marker || '\u00A0'}</span>
    <span className="version-compare-number" aria-hidden="true">{lineNumber ?? ''}</span>
    <span className="version-compare-text">
      {line.segments.map((segment, index) => {
        const previous = line.segments[index - 1]
        // A replaced phrase keeps its old and new text apart instead of running them together.
        const separate = Boolean(previous && previous.kind !== 'equal' && segment.kind !== 'equal')
        return <Fragment key={index}>{separate && ' '}<VersionSegment segment={segment} /></Fragment>
      })}
    </span>
  </div>
}

function VersionSegment({ segment }: { segment: TextDiffSegment }) {
  if (segment.kind === 'added') {
    return <ins className="version-compare-segment version-compare-segment--added"><span className="sr-only">Added: </span>{segment.text}</ins>
  }
  if (segment.kind === 'removed') {
    return <del className="version-compare-segment version-compare-segment--removed"><span className="sr-only">Removed: </span>{segment.text}</del>
  }
  return <span>{segment.text}</span>
}

function VersionCompareSkeleton() {
  return <LoadingStatus label="Loading policy versions" className="version-compare-skeleton">
    <div className="version-compare-skeleton-controls">
      <Skeleton className="version-compare-skeleton-field" />
      <Skeleton className="version-compare-skeleton-field" />
    </div>
    <div className="version-compare-skeleton-rows">
      <Skeleton className="version-compare-skeleton-row" />
      <Skeleton className="version-compare-skeleton-row" />
      <Skeleton className="version-compare-skeleton-row" />
      <Skeleton className="version-compare-skeleton-row" />
      <Skeleton className="version-compare-skeleton-row" />
      <Skeleton className="version-compare-skeleton-row" />
    </div>
  </LoadingStatus>
}
