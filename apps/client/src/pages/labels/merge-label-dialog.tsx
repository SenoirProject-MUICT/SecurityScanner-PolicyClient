import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import { LabelDot } from '@/components/label-dot'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { LabelWindowError, type LabelWindowProps } from './label-window'
import { policyCountText, sameName, type LabelEntry } from './types'

// With more labels than this, the list gets a search field.
const SEARCH_FROM = 9

type Props = LabelWindowProps & {
  /** The label that is merged away. */
  entry: LabelEntry
  entries: LabelEntry[]
  /** The name of the label to keep, empty while none is chosen. */
  keep: string
  onKeep: (name: string) => void
  onMerge: () => void
}

export function MergeLabelDialog({ open, entry, entries, keep, isSaving, error, onKeep, onClose, onMerge, finalFocus }: Props) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <DialogContent className="labels-window" showCloseButton={false} finalFocus={finalFocus}>
      <MergeForm entry={entry} entries={entries} keep={keep} isSaving={isSaving} error={error} onKeep={onKeep} onClose={onClose} onMerge={onMerge} />
    </DialogContent>
  </Dialog>
}

/** Mounted with the window, so each opening starts with an empty search. */
function MergeForm({ entry, entries, keep, isSaving, error, onKeep, onClose, onMerge }: Omit<Props, 'open' | 'finalFocus'>) {
  const { t, i18n } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const [query, setQuery] = useState('')
  const others = entries.filter((other) => !sameName(other.name, entry.name))
  const search = query.trim().toLocaleLowerCase()
  const found = others.filter((other) => other.name.toLocaleLowerCase().includes(search))
  const target = others.find((other) => other.name === keep)
  const both = target ? entry.policies.filter((policy) => policy.labels.some((label) => sameName(label, target.name))).length : 0
  const moved = entry.policies.length - both

  return <form className="labels-window-form" onSubmit={(event) => { event.preventDefault(); if (target && !isSaving) onMerge() }}>
    <DialogTitle className="labels-window-title">{t('labels.merge.title', { name: entry.name })}</DialogTitle>
    <DialogDescription>{t('labels.merge.description')}</DialogDescription>
    {entries.length >= SEARCH_FROM && <label className="labels-window-search">
      <Search aria-hidden="true" />
      <span className="sr-only">{t('labels.page.search')}</span>
      <Input value={query} placeholder={t('labels.page.search')} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
    </label>}
    <div className="labels-window-options" role="radiogroup" aria-label={t('labels.merge.keepAria')}>
      {found.map((other) => <label key={other.name} className="labels-window-option">
        <input type="radio" name="keep" checked={other.name === keep} disabled={isSaving} onChange={() => onKeep(other.name)} />
        <LabelDot name={other.name} color={other.record?.color} />
        <span title={other.name}>{other.name}</span>
        <span className="labels-row-count">{other.policies.length || t('labels.list.unused')}</span>
      </label>)}
      {!found.length && <p className="labels-window-none">{t('labels.merge.noMatch')}</p>}
    </div>
    <p className="labels-window-text" aria-live="polite">{target && <>
      {moved > 0 && `${t(moved === 1 ? 'labels.merge.movedOne' : 'labels.merge.movedMany', { policies: policyCountText(moved, i18n.language), name: target.name })} `}
      {both > 0 && `${t(both === 1 ? 'labels.merge.bothOne' : 'labels.merge.bothMany', { policies: policyCountText(both, i18n.language) })} `}
      {t('labels.merge.note', { name: entry.name })}
    </>}</p>
    <LabelWindowError message={error} />
    <div className="labels-window-actions">
      <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>{tCommon('actions.cancel')}</Button>
      <Button type="submit" disabled={!target || isSaving}>{isSaving ? t('labels.merge.merging') : t('labels.merge.submit')}</Button>
    </div>
  </form>
}
