import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Search } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { NamedLabelDot } from '@/components/label-dot'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { compareNames } from '@/libs/format'
import { POLICY_SEVERITIES, type PolicySeverity } from '@/libs/policies'
import { POLICY_STATE_OPTIONS, policyStateLabel, type PolicyFacetCounts, type PolicyLifecycle } from '@/libs/policies/library'

const COLLAPSED_LABEL_LIMIT = 8

export function PolicyFilterSheet({
  open,
  onOpenChange,
  isMobile,
  reviewEnabled,
  facets,
  selectedStatus,
  selectedLabels,
  selectedAuthors,
  selectedSeverities,
  resultCount,
  onChangeStatus,
  onToggleLabel,
  onToggleAuthor,
  onToggleSeverity,
  onClearAll,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isMobile: boolean
  reviewEnabled: boolean
  facets: PolicyFacetCounts
  selectedStatus: string
  selectedLabels: string[]
  selectedAuthors: string[]
  selectedSeverities: PolicySeverity[]
  resultCount: number
  onChangeStatus: (status: string) => void
  onToggleLabel: (label: string) => void
  onToggleAuthor: (authorId: string) => void
  onToggleSeverity: (severity: PolicySeverity) => void
  onClearAll: () => void
}) {
  const { t, i18n } = useTranslation('policies')
  const [labelSearch, setLabelSearch] = useState('')
  const [showAllLabels, setShowAllLabels] = useState(false)

  const stateOptions = useMemo(
    () =>
      POLICY_STATE_OPTIONS.filter(
        (option) => reviewEnabled || (option.value !== 'pending' && option.value !== 'rejected'),
      ),
    [reviewEnabled],
  )

  const allLabels = useMemo(() => {
    const names = Object.keys(facets.labels)
    return names.sort((a, b) => (facets.labels[b] ?? 0) - (facets.labels[a] ?? 0) || compareNames(a, b))
  }, [facets.labels])

  const filteredLabels = useMemo(() => {
    const needle = labelSearch.trim().toLocaleLowerCase()
    if (!needle) return allLabels
    return allLabels.filter((label) => label.toLocaleLowerCase().includes(needle))
  }, [allLabels, labelSearch])

  const showLabelSearch = allLabels.length > COLLAPSED_LABEL_LIMIT || Boolean(labelSearch)
  const visibleLabels =
    labelSearch.trim() || showAllLabels ? filteredLabels : filteredLabels.slice(0, COLLAPSED_LABEL_LIMIT)
  const hiddenLabelCount = Math.max(0, filteredLabels.length - visibleLabels.length)
  const hasFilters = Boolean(selectedStatus || selectedLabels.length || selectedAuthors.length || selectedSeverities.length)
  const showCountLabel =
    resultCount === 1 ? t('policyFilter.showOne') : t('policyFilter.showMany', { n: resultCount })

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setLabelSearch('')
      setShowAllLabels(false)
    }
    onOpenChange(nextOpen)
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side={isMobile ? 'bottom' : 'right'}
        className={`policy-filter-sheet${isMobile ? ' is-mobile' : ''}`}
        aria-label={t('policyFilter.aria')}
      >
        {isMobile && <span className="policy-filter-grab" aria-hidden="true" data-sheet-grab="" />}
        <SheetHeader className="policy-filter-header">
          <SheetTitle>{t('policyFilter.title')}</SheetTitle>
          <SheetDescription className="sr-only">
            {t('policyFilter.description')}
          </SheetDescription>
          {isMobile && (
            <button
              type="button"
              className="policy-filter-clear-link"
              disabled={!hasFilters}
              onClick={onClearAll}
            >
              {t('policyFilter.clearAll')}
            </button>
          )}
        </SheetHeader>

        <ScrollArea className="policy-filter-scroll" viewportClassName="policy-filter-viewport">
          <div className="policy-filter-body">
            <section className="policy-filter-section" aria-labelledby="policy-filter-state-heading">
              <h3 id="policy-filter-state-heading">{t('policyFilter.state')}</h3>
              <div role="radiogroup" aria-labelledby="policy-filter-state-heading" className="policy-filter-options">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!selectedStatus}
                  className={`policy-filter-row${!selectedStatus ? ' is-selected' : ''}`}
                  onClick={() => onChangeStatus('')}
                >
                  <span className={`policy-filter-radio${!selectedStatus ? ' is-checked' : ''}`} aria-hidden="true" />
                  <span className="policy-filter-label">{t('policyFilter.anyState')}</span>
                  <span className="policy-filter-count">{facets.total}</span>
                </button>
                {stateOptions.map((option) => {
                  const active = selectedStatus === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`policy-filter-row${active ? ' is-selected' : ''}`}
                      onClick={() => onChangeStatus(option.value as PolicyLifecycle)}
                    >
                      <span className={`policy-filter-radio${active ? ' is-checked' : ''}`} aria-hidden="true" />
                      <PolicyStatusMark status={option.value} />
                      <span className="policy-filter-label">{policyStateLabel(option.value as PolicyLifecycle, i18n.language)}</span>
                      <span className="policy-filter-count">{facets.states[option.value] ?? 0}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section className="policy-filter-section" aria-labelledby="policy-filter-severity-heading">
              <h3 id="policy-filter-severity-heading">{t('policyFilter.severity')}</h3>
              <div className="policy-filter-options">
                {POLICY_SEVERITIES.map((severity) => {
                  const checked = selectedSeverities.includes(severity)
                  return (
                    <button
                      key={severity}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      className={`policy-filter-row${checked ? ' is-picked' : ''}`}
                      onClick={() => onToggleSeverity(severity)}
                    >
                      <span className={`policy-filter-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                        {checked && <Check aria-hidden="true" />}
                      </span>
                      <span className="policy-filter-label"><SeverityWord severity={severity} /></span>
                      <span className="policy-filter-count">{facets.severities[severity]}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section className="policy-filter-section" aria-labelledby="policy-filter-labels-heading">
              <h3 id="policy-filter-labels-heading">{t('policyFilter.labels')}</h3>
              {showLabelSearch && (
                <label className="policy-filter-search">
                  <Search aria-hidden="true" />
                  <span className="sr-only">{t('policyFilter.findLabel')}</span>
                  <Input
                    value={labelSearch}
                    onChange={(event) => setLabelSearch(event.target.value)}
                    placeholder={t('policyFilter.findLabel')}
                  />
                </label>
              )}
              {visibleLabels.length === 0 ? (
                <p className="policy-filter-empty">
                  {allLabels.length === 0 ? t('policyFilter.noLabels') : t('policyFilter.noLabelMatch')}
                </p>
              ) : (
                <div className="policy-filter-options">
                  {visibleLabels.map((label) => {
                    const checked = selectedLabels.includes(label)
                    return (
                      <button
                        key={label}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        className={`policy-filter-row${checked ? ' is-picked' : ''}`}
                        onClick={() => onToggleLabel(label)}
                      >
                        <span className={`policy-filter-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                          {checked && <Check aria-hidden="true" />}
                        </span>
                        <NamedLabelDot name={label} />
                        <span className="policy-filter-label">{label}</span>
                        <span className="policy-filter-count">{facets.labels[label] ?? 0}</span>
                      </button>
                    )
                  })}
                  {hiddenLabelCount > 0 && (
                    <button
                      type="button"
                      className="policy-filter-more"
                      onClick={() => setShowAllLabels(true)}
                    >
                      {hiddenLabelCount === 1 ? t('policyFilter.showMoreOne') : t('policyFilter.showMoreMany', { n: hiddenLabelCount })}
                    </button>
                  )}
                </div>
              )}
            </section>

            {facets.authors.length > 0 && (
              <section className="policy-filter-section" aria-labelledby="policy-filter-people-heading">
                <h3 id="policy-filter-people-heading">{t('policyFilter.people')}</h3>
                <div className="policy-filter-options">
                  {facets.authors.map((author) => {
                    const checked = selectedAuthors.includes(author.id)
                    return (
                      <button
                        key={author.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        className={`policy-filter-row${checked ? ' is-picked' : ''}`}
                        onClick={() => onToggleAuthor(author.id)}
                      >
                        <span className={`policy-filter-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                          {checked && <Check aria-hidden="true" />}
                        </span>
                        <span className={author.isFormer ? 'policy-avatar-former' : undefined}>
                          <Avatar name={author.name} src={author.avatarUrl} size={24} />
                        </span>
                        <span className="policy-filter-label">
                          <span className="policy-filter-author-name">{author.name}</span>
                          {author.role && <span className="policy-filter-author-role"> · {author.role}</span>}
                        </span>
                        <span className="policy-filter-count">{author.count}</span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}
          </div>
        </ScrollArea>

        <SheetFooter className="policy-filter-footer">
          {!isMobile && (
            <button
              type="button"
              className="policy-filter-clear-link"
              disabled={!hasFilters}
              onClick={onClearAll}
            >
              {t('policyFilter.clearAll')}
            </button>
          )}
          <Button size="page"
            type="button"
            className="primary-action policy-filter-apply"
            onClick={() => handleOpenChange(false)}
          >
            {showCountLabel}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
