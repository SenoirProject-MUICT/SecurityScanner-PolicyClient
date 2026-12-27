import './policies.css'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { CHECKS_FILTER_OPTIONS, sheetFilterCount, type PullRequestFilters } from '@/libs/repositories/pull-request-groups'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  isMobile: boolean
  filters: PullRequestFilters
  repositories: string[]
  authors: string[]
  resultCount: number
  onChange: (next: PullRequestFilters) => void
}

function toggle(list: string[], value: string) { return list.includes(value) ? list.filter((item) => item !== value) : [...list, value] }

/** Filters for the pull request list: a side sheet on a wide screen, a bottom sheet on a phone. */
export function PullRequestFilterSheet({ open, onOpenChange, isMobile, filters, repositories, authors, resultCount, onChange }: Props) {
  const hasFilters = sheetFilterCount(filters) > 0
  const clear = <button type="button" className="policy-filter-clear-link" disabled={!hasFilters} onClick={() => onChange({ ...filters, repos: [], checks: '', authors: [], hideDrafts: false })}>Clear all</button>

  const checkbox = (key: string, label: string, checked: boolean, onClick: () => void) => <button key={key} type="button" role="checkbox" aria-checked={checked} className={`policy-filter-row${checked ? ' is-picked' : ''}`} onClick={onClick}>
    <span className={`policy-filter-check${checked ? ' is-checked' : ''}`} aria-hidden="true">{checked && <Check aria-hidden="true" />}</span>
    <span className="policy-filter-label [overflow-wrap:anywhere]">{label}</span>
  </button>

  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isMobile ? 'bottom' : 'right'} className={`policy-filter-sheet${isMobile ? ' is-mobile' : ''}`} aria-label="Filters">
      {isMobile && <span className="policy-filter-grab" aria-hidden="true" />}
      <SheetHeader className="policy-filter-header">
        <SheetTitle>Filters</SheetTitle>
        <SheetDescription className="sr-only">Narrow the pull requests by repository, checks or author.</SheetDescription>
        {isMobile && clear}
      </SheetHeader>
      <ScrollArea className="policy-filter-scroll" viewportClassName="policy-filter-viewport">
        <div className="policy-filter-body">
          <section className="policy-filter-section" aria-labelledby="pr-filter-repo">
            <h3 id="pr-filter-repo">Repository</h3>
            <div className="policy-filter-options">{repositories.map((name) => checkbox(name, name, filters.repos.includes(name), () => onChange({ ...filters, repos: toggle(filters.repos, name) })))}</div>
          </section>
          <section className="policy-filter-section" aria-labelledby="pr-filter-checks">
            <h3 id="pr-filter-checks">Checks</h3>
            <div role="radiogroup" aria-labelledby="pr-filter-checks" className="policy-filter-options">
              {CHECKS_FILTER_OPTIONS.map((option) => {
                const active = filters.checks === option.value
                return <button key={option.label} type="button" role="radio" aria-checked={active} className={`policy-filter-row${active ? ' is-selected' : ''}`} onClick={() => onChange({ ...filters, checks: option.value })}>
                  <span className={`policy-filter-radio${active ? ' is-checked' : ''}`} aria-hidden="true" />
                  <span className="policy-filter-label">{option.label}</span>
                </button>
              })}
            </div>
          </section>
          <section className="policy-filter-section" aria-labelledby="pr-filter-author">
            <h3 id="pr-filter-author">Author</h3>
            <div className="policy-filter-options">
              {authors.map((login) => checkbox(login, login, filters.authors.includes(login), () => onChange({ ...filters, authors: toggle(filters.authors, login) })))}
            </div>
          </section>
          <section className="policy-filter-section" aria-labelledby="pr-filter-drafts">
            <h3 id="pr-filter-drafts">Drafts</h3>
            <div className="policy-filter-options">{checkbox('drafts', 'Hide drafts', filters.hideDrafts, () => onChange({ ...filters, hideDrafts: !filters.hideDrafts }))}</div>
          </section>
        </div>
      </ScrollArea>
      <SheetFooter className="policy-filter-footer">
        {!isMobile && clear}
        <Button size="page" type="button" className="primary-action policy-filter-apply" onClick={() => onOpenChange(false)}>{resultCount === 1 ? 'Show 1 pull request' : `Show ${resultCount} pull requests`}</Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
