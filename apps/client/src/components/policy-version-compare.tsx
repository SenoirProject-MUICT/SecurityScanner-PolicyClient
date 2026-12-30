import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { Fragment, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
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
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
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

  const showLoading = useLoadingIndicator(open && isLoading)
  return <Dialog open={open} onOpenChange={handleOpenChange}>
    <DialogContent className="policy-dialog policy-version-compare-dialog" overlayClassName="policy-dialog-overlay" {...finalFocus}>
      <span className="policy-dialog-handle" aria-hidden="true" data-sheet-grab="" />
      <DialogHeader className="policy-dialog-header">
        <DialogTitle>{t('versionCompare.title')}</DialogTitle>
        <DialogDescription>{t('versionCompare.description')}</DialogDescription>
      </DialogHeader>
      <div className="version-compare-scroll">
        {isLoading || showLoading ? <VersionCompareSkeleton visible={showLoading} />
          : error && ordered.length === 0 ? (errorStatus === 401 || errorStatus === 403
            ? <StateView className="version-compare-state" size="section" headingLevel={3} kind="no-access" title={t('versionCompare.noAccessTitle')} description={t('versionCompare.noAccessBody')} />
            : <StateView className="version-compare-state" size="section" headingLevel={3} kind="error" title={t('versionCompare.loadErrorTitle')} description={error || t('versionCompare.loadErrorBody')} action={{ label: t('policyDetail.common.tryAgain'), onClick: () => void refetch() }} />)
          : ordered.length === 0
            ? <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title={t('versionCompare.noVersionsTitle')} description={t('versionCompare.noVersionsBody')} />
            : <>
              {error && <StateNotice kind="error" message={t('versionCompare.refreshError')} action={{ label: t('policyDetail.common.tryAgain'), onClick: () => void refetch() }} />}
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
        <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>{tCommon('actions.close')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** A quiet link-style trigger that owns its dialog, ready to drop into the policy meta line or byline. */
export function PolicyVersionCompareTrigger({ policy, className }: { policy: Policy; className?: string }) {
  const { t } = useTranslation('policies')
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
      {t('versionCompare.title')}
    </Button>
    <VersionCompare policy={policy} open={open} onOpenChange={setOpen} returnFocus={() => triggerRef.current} />
  </>
}

function versionOptionLabel(version: PolicyVersion, language?: string) {
  const lng = language ?? i18n.language
  const when = version.createdAt ? formatDay(version.createdAt, lng) : i18n.t('policies:versionCompare.dateUnknown', { lng })
  return i18n.t('policies:versionCompare.option', { version: version.version, status: policyLifecycleLabels[version.status], when, lng })
}

function VersionControls({ versions, fromVersion, toVersion, onSelect }: {
  versions: PolicyVersion[]
  fromVersion: PolicyVersion
  toVersion: PolicyVersion
  onSelect: (end: VersionEnd, version: number) => void
}) {
  const { t, i18n } = useTranslation('policies')
  const idPrefix = useId()
  return <div className="version-compare-controls">
    <div className="version-compare-field">
      <label htmlFor={`${idPrefix}-from`}>{t('versionCompare.fromVersion')}</label>
      <select id={`${idPrefix}-from`} value={fromVersion.version} onChange={(event) => onSelect('from', Number(event.target.value))}>
        {versions.map((version) => <option key={version.version} value={version.version} disabled={version.version === toVersion.version}>{versionOptionLabel(version, i18n.language)}</option>)}
      </select>
    </div>
    <span className="version-compare-arrow" aria-hidden="true">→</span>
    <div className="version-compare-field">
      <label htmlFor={`${idPrefix}-to`}>{t('versionCompare.toVersion')}</label>
      <select id={`${idPrefix}-to`} value={toVersion.version} onChange={(event) => onSelect('to', Number(event.target.value))}>
        {versions.map((version) => <option key={version.version} value={version.version} disabled={version.version === fromVersion.version}>{versionOptionLabel(version, i18n.language)}</option>)}
      </select>
    </div>
  </div>
}

/** Severity sits above the text comparison, so a version that only changed severity still shows it. */
function VersionSeverity({ fromVersion, toVersion }: { fromVersion: PolicyVersion; toVersion: PolicyVersion }) {
  const { t } = useTranslation('policies')
  const from = policySeverity(fromVersion)
  const to = policySeverity(toVersion)
  return <p className="version-compare-summary" role="group" aria-label={t('policyDetail.spine.severity')}>
    {from === to
      ? <>{t('versionCompare.severityPrefix')} <SeverityWord severity={to} /> {t('versionCompare.severitySameSuffix')}</>
      : <>{t('versionCompare.severityChangedPrefix')} <SeverityWord severity={from} /> {t('versionCompare.severityChangedMid')} <SeverityWord severity={to} /></>}
  </p>
}

function VersionPairState({ state, fromVersion, toVersion }: { state: Exclude<VersionComparisonState, 'ready'>; fromVersion: ComparableVersion; toVersion: ComparableVersion }) {
  const { t } = useTranslation('policies')
  if (state === 'first-version') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title={t('versionCompare.firstVersionTitle')}
      description={t('versionCompare.firstVersionBody', { version: fromVersion.version })} />
  }
  if (state === 'identical-text') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="done"
      title={t('versionCompare.identicalTitle', { from: fromVersion.version, to: toVersion.version })}
      description={t('versionCompare.identicalBody')} />
  }
  if (state === 'no-text') {
    return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty" title={t('versionCompare.noTextTitle')}
      description={t('versionCompare.noTextBody', { from: fromVersion.version, to: toVersion.version })} />
  }
  const legacy = isLegacyBlank(fromVersion) ? fromVersion : toVersion
  return <StateView className="version-compare-state" size="section" headingLevel={3} kind="empty"
    title={t('versionCompare.legacyTitle', { version: legacy.version })}
    description={t('versionCompare.legacyBody')} />
}

function isLegacyBlank(version: ComparableVersion) {
  return version.description.trim() === '' && version.createdAt === null
}

function VersionOverview({ fromVersion, toVersion, stats }: { fromVersion: PolicyVersion; toVersion: PolicyVersion; stats: TextDiffStats }) {
  const { t, i18n } = useTranslation('policies')
  return <div className="version-compare-overview">
    <p className="version-compare-summary" role="status">{t('versionCompare.overview', { from: fromVersion.version, to: toVersion.version, summary: summarizeChanges(stats, i18n.language) })}</p>
    <ul className="version-compare-legend" aria-label={t('versionCompare.legendAria')}>
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--added" aria-hidden="true">+</span>{t('versionCompare.added')}</li>
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--removed" aria-hidden="true">−</span>{t('versionCompare.removed')}</li>
      <li className="version-compare-legend-item"><span className="version-compare-marker version-compare-marker--changed" aria-hidden="true">±</span>{t('versionCompare.changed')}</li>
    </ul>
  </div>
}

function summarizeChanges(stats: TextDiffStats, language?: string) {
  const lng = language ?? i18n.language
  const parts: string[] = []
  const one = (key: string, n: number) => i18n.t(`policies:versionCompare.${key}One` as 'policies:versionCompare.addedWordsOne', { n, lng })
  const many = (key: string, n: number) => i18n.t(`policies:versionCompare.${key}Many` as 'policies:versionCompare.addedWordsMany', { n, lng })
  const countText = (key: string, n: number) => (n === 1 ? one(key, n) : many(key, n))
  if (stats.addedWords > 0) parts.push(countText('addedWords', stats.addedWords))
  if (stats.removedWords > 0) parts.push(countText('removedWords', stats.removedWords))
  if (!parts.length) {
    if (stats.addedLines > 0) parts.push(countText('addedLines', stats.addedLines))
    if (stats.removedLines > 0) parts.push(countText('removedLines', stats.removedLines))
    if (stats.changedLines > 0) parts.push(countText('changedLines', stats.changedLines))
  }
  return parts.length ? parts.join(', ') : i18n.t('policies:versionCompare.policyTextChanged', { lng })
}

function VersionDiff({ diff, fromVersion, toVersion }: { diff: VersionTextDiff; fromVersion: PolicyVersion; toVersion: PolicyVersion }) {
  const { t } = useTranslation('policies')
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<number>>(() => new Set())
  function toggleFold(index: number) {
    setExpandedFolds((previous) => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  return <div className="version-compare-diff" role="group" aria-label={t('versionCompare.textChangesAria', { from: fromVersion.version, to: toVersion.version })}>
    {diff.rows.map((row, index) => {
      if (row.kind !== 'fold') return <DiffLine key={`line-${index}`} line={row} />
      const expanded = expandedFolds.has(index)
      const label = row.count === 1 ? t('versionCompare.unchangedOne') : t('versionCompare.unchangedMany', { n: row.count })
      return <Fragment key={`fold-${index}`}>
        {expanded && row.lines.map((line, lineIndex) => <DiffLine key={`fold-${index}-${lineIndex}`} line={line} />)}
        <div className="version-compare-fold-row">
          <button type="button" className="version-compare-fold-button" aria-expanded={expanded} onClick={() => toggleFold(index)}>
            {expanded ? <ChevronUp className="version-compare-fold-icon" aria-hidden="true" /> : <ChevronDown className="version-compare-fold-icon" aria-hidden="true" />}
            {expanded ? t('versionCompare.hideFold', { label }) : t('versionCompare.showFold', { label })}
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
  const { t } = useTranslation('policies')
  if (segment.kind === 'added') {
    return <ins className="version-compare-segment version-compare-segment--added"><span className="sr-only">{t('versionCompare.addedSr')}{' '}</span>{segment.text}</ins>
  }
  if (segment.kind === 'removed') {
    return <del className="version-compare-segment version-compare-segment--removed"><span className="sr-only">{t('versionCompare.removedSr')}{' '}</span>{segment.text}</del>
  }
  return <span>{segment.text}</span>
}

function VersionCompareSkeleton({ visible }: { visible: boolean }) {
  const { t } = useTranslation('policies')
  return <LoadingStatus visible={visible} label={t('versionCompare.loadingVersions')} className="version-compare-skeleton">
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
