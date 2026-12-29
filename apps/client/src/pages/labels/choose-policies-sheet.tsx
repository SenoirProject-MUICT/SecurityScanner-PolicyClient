import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, X } from 'lucide-react'
import { StateView } from '@/components/state-view/state-view'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { compareNames } from '@/libs/format'
import { MAX_POLICY_LABELS } from '@/libs/labels/types'
import { getPolicyLifecycle, type Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getLifecycleEntryLabel } from '@/libs/policies/library'
import { LabelWindowError, type LabelWindowProps } from './label-window'
import { LeaveQuestion } from './leave-question'
import type { LabelEntry } from './types'

type Props = LabelWindowProps & {
  entry: LabelEntry
  /** Every policy of the workspace. */
  policies: Policy[]
  /** A narrow page shows the sheet from the bottom. */
  sheet: boolean
  onSave: (add: string[], remove: string[]) => void
}

/** Ticks the policies that have the label; one Save sends what changed. */
export function ChoosePoliciesSheet({ open, sheet, finalFocus, onClose, ...props }: Props) {
  // A tap beside the sheet must not throw away the ticks; Close and Escape shut it.
  return <Sheet open={open} disablePointerDismissal onOpenChange={(next) => { if (!next) onClose() }}>
    <SheetContent side={sheet ? 'bottom' : 'right'} showCloseButton={false} finalFocus={finalFocus} className="labels-choose">
      <Choices {...props} onClose={onClose} />
    </SheetContent>
  </Sheet>
}

/** Mounted with the sheet, so each opening starts from what the policies have now. */
function Choices({ entry, policies, isSaving, error, onClose, onSave }: Omit<Props, 'open' | 'sheet' | 'finalFocus'>) {
  const { t, i18n } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const [query, setQuery] = useState('')
  // Only the ticks a person changed, so a refresh underneath never flips one.
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  // The order stays as it was when the sheet opened: ticking must not move a row.
  const [labelledAtOpen] = useState(() => new Set(entry.policies.map((policy) => policy.id)))
  const has = new Set(entry.policies.map((policy) => policy.id))
  // A policy that filled up cannot take the label, whatever was ticked before.
  const full = (policy: Policy) => !has.has(policy.id) && policy.labels.length >= MAX_POLICY_LABELS
  const checked = (policy: Policy) => !full(policy) && (ticks[policy.id] ?? has.has(policy.id))
  const add = policies.filter((policy) => checked(policy) && !has.has(policy.id)).map((policy) => policy.id)
  const remove = policies.filter((policy) => !checked(policy) && has.has(policy.id)).map((policy) => policy.id)
  const changed = add.length + remove.length > 0
  const search = query.trim().toLocaleLowerCase()
  const shown = policies
    .filter((policy) => formatPolicyDisplayName(policy.name).toLocaleLowerCase().includes(search))
    .toSorted((a, b) => Number(labelledAtOpen.has(b.id)) - Number(labelledAtOpen.has(a.id)) || compareNames(a.name, b.name))
  const summary = [add.length && t('labels.choose.addTo', { n: add.length }), remove.length && t(add.length ? 'labels.choose.removeFromLower' : 'labels.choose.removeFrom', { n: remove.length })].filter(Boolean).join(', ')
    || t('labels.choose.chosen', { n: policies.filter(checked).length })

  return <>
    <div className="labels-choose-head">
      <SheetTitle className="labels-window-title">{t('labels.choose.title', { name: entry.name })}</SheetTitle>
      <Button variant="ghost" size="icon" aria-label={tCommon('actions.close')} disabled={isSaving} onClick={onClose}><X aria-hidden="true" /></Button>
    </div>
    <label className="labels-window-search labels-choose-search">
      <Search aria-hidden="true" />
      <span className="sr-only">{t('labels.choose.search')}</span>
      <Input value={query} placeholder={t('labels.choose.search')} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
    </label>
    <div className="labels-choose-list">
      {shown.map((policy) => {
        return <label key={policy.id} className="labels-choose-option">
          <input type="checkbox" checked={checked(policy)} disabled={full(policy) || isSaving} onChange={(event) => setTicks({ ...ticks, [policy.id]: event.target.checked })} />
          <span>
            <span>{formatPolicyDisplayName(policy.name)}</span>
            <span className="labels-choose-note">{full(policy) ? t('labels.choose.alreadyFull', { max: MAX_POLICY_LABELS }) : getLifecycleEntryLabel(policy, getPolicyLifecycle(policy), new Date(), i18n.language)}</span>
          </span>
        </label>
      })}
      {!shown.length && (search
        ? <StateView kind="no-results" size="section" headingLevel={3} title={t('labels.choose.noMatchTitle')} description={t('labels.choose.noMatchBody')} />
        : <p className="labels-window-none">{t('labels.choose.none')}</p>)}
    </div>
    <div className="labels-choose-foot">
      <LabelWindowError message={error} />
      <span aria-live="polite">{summary}</span>
      <Button disabled={!changed || isSaving} onClick={() => onSave(add, remove)}>{isSaving ? t('labels.form.saving') : tCommon('actions.save')}</Button>
    </div>
    <LeaveQuestion hasChanges={() => changed && !isSaving} />
  </>
}
