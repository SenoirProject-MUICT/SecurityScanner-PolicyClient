import { useId, useState, type KeyboardEvent, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import type { SearchResult } from './settings-search'

type Props = { inputRef: Ref<HTMLInputElement>; onOpen: (result: SearchResult) => void }

export function SearchBox({ inputRef, query, setQuery, results, onOpen }: Props & { query: string; setQuery: (value: string) => void; results: SearchResult[] }) {
  const { t } = useTranslation('settings')
  const id = useId()
  const [active, setActive] = useState(0)
  const listId = `${id}-results`
  const hasQuery = query.trim().length > 0
  const current = Math.min(active, Math.max(results.length - 1, 0))

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); return }
    if (!results.length) return
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((current + 1) % results.length) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((current - 1 + results.length) % results.length) }
    else if (event.key === 'Enter') { event.preventDefault(); onOpen(results[current]) }
  }

  return <>
    <div className="so-search">
      <Search aria-hidden="true" strokeWidth={1.75} />
      <input
        ref={inputRef} type="text" role="combobox" aria-label={t('overlay.searchLabel')} aria-expanded={hasQuery && results.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={hasQuery && results.length ? `${id}-option-${current}` : undefined}
        placeholder={t('overlay.searchLabel')} autoComplete="off" spellCheck={false} value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0) }} onKeyDown={onKeyDown}
      />
    </div>
    <p className="sr-only" role="status" aria-live="polite">{hasQuery ? results.length ? t(results.length === 1 ? 'overlay.resultOne' : 'overlay.resultMany', { count: results.length }) : t('overlay.noResults', { query: query.trim() }) : ''}</p>
    {hasQuery && <div id={listId} className="so-results" role="listbox" aria-label={t('overlay.searchResults')}>
      {results.length === 0 && <p className="so-no-results">{t('overlay.noResults', { query: query.trim() })}</p>}
      {results.map((result, index) => <button
        key={`${result.sectionId}-${result.rowId ?? 'section'}`} id={`${id}-option-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === current}
        aria-label={result.rowId ? `${result.label}, ${result.sectionLabel}` : result.label} className="so-result" onMouseEnter={() => setActive(index)} onClick={() => onOpen(result)}
      >
        <span aria-hidden="true">{result.label}</span>
        {result.rowId && <span className="so-result-section" aria-hidden="true">{result.sectionLabel}</span>}
      </button>)}
    </div>}
  </>
}
