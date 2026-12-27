import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SEVERITIES, severityLabel } from '@/libs/scan-reviews/format'
import '../policies.css'

export type ReviewFilters = { repo: string; reviewer: string; severity: string }
type Option = { value: string; label: string; count?: number }

function Group({ id, title, value, options, onChange }: { id: string; title: string; value: string; options: Option[]; onChange: (value: string) => void }) {
  return <section className="policy-filter-section" aria-labelledby={id}>
    <h3 id={id}>{title}</h3>
    <div role="radiogroup" aria-labelledby={id} className="policy-filter-options">
      {[{ value: '', label: 'Any' }, ...options].map((option) => {
        const active = value === option.value
        return <button key={option.value || 'any'} type="button" role="radio" aria-checked={active} className={`policy-filter-row${active ? ' is-selected' : ''}`} onClick={() => onChange(option.value)}>
          <span className={`policy-filter-radio${active ? ' is-checked' : ''}`} aria-hidden="true" />
          <span className="policy-filter-label">{option.label}</span>
          {option.count != null && <span className="policy-filter-count">{option.count}</span>}
        </button>
      })}
    </div>
  </section>
}

/** Filters live in a sheet: at the side on desktop, from the bottom on a phone. */
export function ReviewFilterSheet({ open, onOpenChange, isMobile, filters, repositories, reviewers, resultCount, onChange, onClear }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isMobile: boolean
  filters: ReviewFilters
  repositories: Option[]
  reviewers: Option[]
  resultCount: number
  onChange: (next: Partial<ReviewFilters>) => void
  onClear: () => void
}) {
  const hasFilters = Boolean(filters.repo || filters.reviewer || filters.severity)
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isMobile ? 'bottom' : 'right'} className={`policy-filter-sheet${isMobile ? ' is-mobile' : ''}`} aria-label="Filter security reviews">
      {isMobile && <span className="policy-filter-grab" aria-hidden="true" />}
      <SheetHeader className="policy-filter-header">
        <SheetTitle>Filter</SheetTitle>
        <SheetDescription className="sr-only">Narrow the list by repository, reviewer or the scanner’s highest severity.</SheetDescription>
        {isMobile && <button type="button" className="policy-filter-clear-link" disabled={!hasFilters} onClick={onClear}>Clear all</button>}
      </SheetHeader>
      <ScrollArea className="policy-filter-scroll" viewportClassName="policy-filter-viewport">
        <div className="policy-filter-body">
          <Group id="review-filter-repo" title="Repository" value={filters.repo} options={repositories} onChange={(repo) => onChange({ repo })} />
          <Group id="review-filter-reviewer" title="Reviewer" value={filters.reviewer} options={reviewers} onChange={(reviewer) => onChange({ reviewer })} />
          <Group id="review-filter-severity" title="Highest finding" value={filters.severity} options={SEVERITIES.map((severity) => ({ value: severity, label: severityLabel[severity] }))} onChange={(severity) => onChange({ severity })} />
        </div>
      </ScrollArea>
      <SheetFooter className="policy-filter-footer">
        {!isMobile && <button type="button" className="policy-filter-clear-link" disabled={!hasFilters} onClick={onClear}>Clear all</button>}
        <Button size="page" type="button" className="primary-action policy-filter-apply" onClick={() => onOpenChange(false)}>{resultCount === 1 ? 'Show 1 review' : `Show ${resultCount} reviews`}</Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
