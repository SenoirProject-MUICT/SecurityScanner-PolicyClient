import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SEVERITIES, severityLabel } from '@/libs/scan-reviews/format'
import type { ReviewDecision, ReviewDecisionInput, ReviewSeverity, RiskType, ScanReview } from '@/libs/scan-reviews/types'
import { cn } from '@/libs/utils'

type Errors = { decision?: string; types?: string; reason?: string }

/** The decision form. Safe takes no risk types; Risky needs at least one; the reason is always required. */
export function ReviewForm({ review, types, suggestedSeverity, saving, error, onSave, onReload, onTouched, safeBlocked }: {
  review: ScanReview
  types: RiskType[]
  suggestedSeverity: ReviewSeverity | null
  saving: boolean
  error: { message: string; conflict: boolean } | null
  onSave: (input: ReviewDecisionInput) => void
  onReload: () => void
  /** This person has changed something in the form. */
  onTouched: () => void
  /** Why "Safe" is not this person's to choose. */
  safeBlocked?: React.ReactNode
}) {
  const { t } = useTranslation('reviews')
  const edit = Boolean(review.decided_at)
  const [decision, setDecision] = useState<ReviewDecision | null>(review.decision)
  const [keys, setKeys] = useState<string[]>(review.risk_type_keys)
  const [severity, setSeverity] = useState<ReviewSeverity>(review.severity ?? suggestedSeverity ?? 'medium')
  const [reason, setReason] = useState(review.reason ?? '')
  const [errors, setErrors] = useState<Errors>({})
  const active = types.filter((type) => !type.removed_at)
  // A type removed after this review was saved stays readable, and stays ticked, so saving again does not silently drop it.
  const retired = types.filter((type) => type.removed_at && keys.includes(type.key))

  function choose(next: ReviewDecision) { setDecision(next); if (next === 'safe') setKeys([]); setErrors({}) }
  function submit(event: React.FormEvent) {
    event.preventDefault()
    const next: Errors = {}
    if (!decision) next.decision = t('securityReviews.form.errors.chooseDecision')
    if (decision === 'risky' && !keys.length) next.types = t('securityReviews.form.errors.pickType')
    if (!reason.trim()) next.reason = t('securityReviews.form.errors.reasonRequired')
    setErrors(next)
    if (Object.keys(next).length || !decision) return
    if (decision === 'safe' && safeBlocked) return setErrors({ decision: t('securityReviews.form.errors.safeUnavailable') })
    onSave({ decision, risk_type_keys: decision === 'risky' ? keys : [], severity, reason: reason.trim(), revision: review.revision, scan_run_id: review.scan_run_id })
  }
  const toggle = (key: string) => setKeys((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])

  return <form onSubmit={submit} onChange={onTouched} noValidate aria-label={edit ? t('securityReviews.decision.edit') : t('securityReviews.decision.title')} className="flex flex-col gap-5">
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-2 text-[length:var(--type-sm)] font-medium">{t('securityReviews.form.decisionLegend')}</legend>
      <div role="radiogroup" aria-label={t('securityReviews.form.decisionLegend')} aria-describedby={errors.decision ? 'decision-error' : undefined} className="grid grid-cols-2 gap-2">
        {([['safe', 'securityReviews.form.decision.safe', 'securityReviews.form.decision.safeHint'], ['risky', 'securityReviews.form.decision.risky', 'securityReviews.form.decision.riskyHint']] as const).map(([value, label, hint]) => <label key={value} className={cn('flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring has-disabled:cursor-not-allowed has-disabled:opacity-60', decision === value && 'border-foreground bg-muted')}>
          <input type="radio" name="decision" value={value} checked={decision === value} onChange={() => choose(value)} disabled={value === 'safe' && Boolean(safeBlocked)} aria-describedby={value === 'safe' && safeBlocked ? 'safe-blocked' : undefined} className="mt-1 size-4 accent-[var(--text-primary)]" />
          <span><span className="block font-medium">{t(label)}</span><span className="block text-[length:var(--type-sm)] text-muted-foreground">{t(hint)}</span></span>
        </label>)}
      </div>
      {safeBlocked && <div id="safe-blocked" className="mt-2 text-[length:var(--type-sm)] text-muted-foreground">{safeBlocked}</div>}
      {errors.decision && <p id="decision-error" role="alert" className="mt-1.5 text-[length:var(--type-sm)] text-[var(--danger-text)]">{errors.decision}</p>}
    </fieldset>

    {decision === 'risky' && <fieldset className="m-0 border-0 p-0">
      <legend className="mb-1 text-[length:var(--type-sm)] font-medium">{t('securityReviews.form.riskTypes')} <span className="font-normal text-muted-foreground">{t('securityReviews.form.pickAll')}</span></legend>
      <ul className="m-0 list-none p-0" aria-describedby={errors.types ? 'types-error' : undefined}>
        {[...active, ...retired].map((type) => <li key={type.key} className="flex min-h-9 items-center gap-2 max-sm:min-h-11">
          <label className="flex flex-1 cursor-pointer items-center gap-2.5 py-1">
            <input type="checkbox" checked={keys.includes(type.key)} onChange={() => toggle(type.key)} className="size-4 accent-[var(--text-primary)]" />
            <span>{type.name}{type.removed_at && <span className="ml-1.5 text-xs text-muted-foreground">{t('securityReviews.form.removedSuffix')}</span>}</span>
          </label>
          <Tooltip>
            <TooltipTrigger render={<button type="button" aria-label={t('securityReviews.form.whatIs', { name: type.name })} className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground max-sm:size-11" />}><Info aria-hidden="true" className="size-3.5" /></TooltipTrigger>
            <TooltipContent side="left" className="max-w-64">{type.definition}</TooltipContent>
          </Tooltip>
        </li>)}
      </ul>
      {errors.types && <p id="types-error" role="alert" className="mt-1.5 text-[length:var(--type-sm)] text-[var(--danger-text)]">{errors.types}</p>}
    </fieldset>}

    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-2 text-[length:var(--type-sm)] font-medium">{t('securityReviews.form.severity')}</legend>
      <div role="radiogroup" aria-label={t('securityReviews.form.severity')} className="inline-flex w-full overflow-hidden rounded-[var(--radius-control)] border sm:w-auto">
        {SEVERITIES.map((item) => <label key={item} className={cn('flex min-h-9 flex-1 cursor-pointer items-center justify-center border-r px-3 text-[length:var(--type-sm)] last:border-r-0 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring max-sm:min-h-11', severity === item ? 'bg-foreground font-medium text-background' : 'hover:bg-muted')}>
          <input type="radio" name="severity" value={item} checked={severity === item} onChange={() => setSeverity(item)} className="sr-only" />{severityLabel[item]}
        </label>)}
      </div>
      {!edit && suggestedSeverity && <p className="mt-1.5 text-xs text-muted-foreground">{t('securityReviews.form.suggestedHint')}</p>}
    </fieldset>

    <div>
      <label htmlFor="review-reason" className="mb-2 block text-[length:var(--type-sm)] font-medium">{t('securityReviews.form.reason')} <span className="font-normal text-muted-foreground">{t('securityReviews.form.required')}</span></label>
      <Textarea id="review-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={5} maxLength={4000} aria-invalid={Boolean(errors.reason)} aria-describedby={errors.reason ? 'reason-error' : undefined} className="min-h-28 resize-y" />
      {errors.reason && <p id="reason-error" role="alert" className="mt-1.5 text-[length:var(--type-sm)] text-[var(--danger-text)]">{errors.reason}</p>}
    </div>

    {error && <p role="alert" className="text-[length:var(--type-sm)] text-[var(--danger-text)]">{error.message}{error.conflict && <> <button type="button" className="underline" onClick={onReload}>{t('securityReviews.form.reload')}</button></>}</p>}
    <div className="flex items-center gap-3">
      <Button type="submit" disabled={saving} className="max-sm:h-11">{saving ? t('securityReviews.form.saving') : edit ? t('securityReviews.form.saveChanges') : t('securityReviews.form.save')}</Button>
      <span className="text-xs text-muted-foreground">{edit ? t('securityReviews.form.editedHint') : t('securityReviews.form.firstHint')}</span>
    </div>
  </form>
}
