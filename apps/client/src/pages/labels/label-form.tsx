import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { zodResolver } from '@hookform/resolvers/zod'
import { Check, CircleAlert } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/libs/api/client'
import i18n from '@/libs/i18n'
import { LeaveQuestion } from './leave-question'
import { DuplicateName, sameName } from './types'

/** The seven set colours, with the names they are spoken and shown by. */
const COLORS = {
  green: 'labels.colors.green',
  teal: 'labels.colors.teal',
  blue: 'labels.colors.blue',
  purple: 'labels.colors.purple',
  rose: 'labels.colors.rose',
  amber: 'labels.colors.amber',
  grey: 'labels.colors.grey',
} as const
const DESCRIPTION_LIMIT = 140

// The server counts characters, not UTF-16 units.
const length = (text: string) => [...text].length

const schema = z.object({
  name: z.string().trim().superRefine((name, context) => {
    if (length(name) < 2) context.addIssue({ code: 'custom', message: i18n.t('policies:labels.form.nameMin') })
    else if (length(name) > 32) context.addIssue({ code: 'custom', message: i18n.t('policies:labels.form.nameMax', { n: length(name) }) })
  }),
  color: z.enum(['green', 'teal', 'blue', 'purple', 'rose', 'amber', 'grey']),
  // The counter under the field already says what is wrong.
  description: z.string().trim().refine((text) => length(text) <= DESCRIPTION_LIMIT),
})

export type LabelValues = z.infer<typeof schema>

type Props = {
  title: string
  initial: LabelValues
  hint: string
  submitLabel: string
  pendingLabel: string
  /** A narrow page shows the form as a sheet from the bottom. */
  sheet: boolean
  /** Throwing keeps the form open with what was typed. */
  onSubmit: (values: LabelValues) => Promise<void>
  onCancel: () => void
  onOpenExisting: (name: string) => void
  /** Given for a label being edited: the way out of a taken name is to merge into its owner. */
  onMergeInto?: (name: string) => void
}

/** Creates or edits a label: in the right half of the page, or in a sheet on a phone. */
export function LabelForm({ title, initial, hint, submitLabel, pendingLabel, sheet, onSubmit, onCancel, onOpenExisting, onMergeInto }: Props) {
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const { register, handleSubmit, setError, setFocus, getValues, control, formState: { errors, isSubmitting } } = useForm<LabelValues>({ resolver: zodResolver(schema), defaultValues: initial })
  const [color, description] = useWatch({ control, name: ['color', 'description'] })
  const [existing, setExisting] = useState('')
  const id = useId()
  const error = errors.name?.message
  // Another spelling of the edited label is that label, so there is nothing to merge it into.
  const merge = onMergeInto && !sameName(existing, initial.name) ? onMergeInto : undefined
  const left = DESCRIPTION_LIMIT - length(description.trim())
  const charsText = left < 0
    ? (Math.abs(left) === 1 ? t('labels.form.charsTooManyOne', { n: 1 }) : t('labels.form.charsTooManyMany', { n: Math.abs(left) }))
    : (Math.abs(left) === 1 ? t('labels.form.charsLeftOne', { n: 1 }) : t('labels.form.charsLeftMany', { n: Math.abs(left) }))

  const focusName = () => setFocus('name', { shouldSelect: true })
  useEffect(() => { setFocus('name', { shouldSelect: true }) }, [setFocus])

  const submit = handleSubmit(async (values) => {
    try {
      await onSubmit(values)
    } catch (cause) {
      if (cause instanceof DuplicateName) {
        setExisting(cause.existing)
        setError('name', { type: 'duplicate', message: cause.message }, { shouldFocus: true })
      } else setError('root', { message: failureMessage(cause) })
    }
  })

  function onKeyDown(event: KeyboardEvent) {
    // A sheet closes itself on Escape.
    if (!sheet && event.key === 'Escape') onCancel()
  }

  const form = <form className="labels-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
    {sheet ? <SheetTitle className="labels-form-title">{title}</SheetTitle> : <h2 id={`${id}-title`}>{title}</h2>}
    <div className="labels-field">
      <label htmlFor={`${id}-name`}>{t('labels.form.fieldName')}</label>
      <Input id={`${id}-name`} autoComplete="off" placeholder={t('labels.form.fieldNamePlaceholder')} aria-invalid={Boolean(error)} aria-describedby={`${id}-name-note`} {...register('name')} />
      {error
        ? <p id={`${id}-name-note`} className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" /><span>{error}
          {errors.name?.type === 'duplicate' && <> <button type="button" className="labels-form-link" onClick={() => (merge ?? onOpenExisting)(existing)}>{merge ? t('labels.form.mergeIntoExisting', { name: existing }) : t('labels.form.openIt')}</button></>}
        </span></p>
        : <p id={`${id}-name-note`} className="labels-form-hint">{hint}</p>}
    </div>
    <div className="labels-field">
      <p className="labels-field-name" aria-hidden="true">{t('labels.form.colour')} <span>{t(COLORS[color])}</span></p>
      <div className="labels-swatches" role="radiogroup" aria-label={t('labels.form.colour')}>
        {(Object.keys(COLORS) as (keyof typeof COLORS)[]).map((value) => <label key={value} className="labels-swatch" title={t(COLORS[value])}>
          <input type="radio" value={value} aria-label={t(COLORS[value])} {...register('color')} />
          <i className="labels-dot" data-color={value} aria-hidden="true">{color === value && <Check />}</i>
        </label>)}
      </div>
    </div>
    <div className="labels-field">
      <div className="labels-field-name"><label htmlFor={`${id}-description`}>{t('labels.form.whenToUse')}</label><span>{t('labels.common.optional')}</span></div>
      <Textarea id={`${id}-description`} rows={3} placeholder={t('labels.form.descriptionPlaceholder')} aria-invalid={left < 0} aria-describedby={`${id}-description-note`} {...register('description')} />
      <p id={`${id}-description-note`} className={left < 0 ? 'labels-form-error' : 'labels-form-hint'}>
        {left < 20 && `${charsText} `}{t('labels.form.counterHint')}
      </p>
    </div>
    {errors.root && <p className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" /><span>{errors.root.message}</span></p>}
    <div className="labels-form-actions">
      <Button type="submit" disabled={isSubmitting}>{isSubmitting ? pendingLabel : submitLabel}</Button>
      <Button type="button" variant={sheet ? 'outline' : 'ghost'} onClick={onCancel}>{tCommon('actions.cancel')}</Button>
    </div>
  </form>
  const leave = <LeaveQuestion hasChanges={() => {
    const values = getValues()
    return !isSubmitting && (values.name !== initial.name || values.color !== initial.color || values.description !== initial.description)
  }} />

  if (!sheet) return <section className="labels-pane" aria-labelledby={`${id}-title`}>{form}{leave}</section>
  // A tap beside the sheet must not throw away what was typed; Cancel and Escape close it.
  return <Sheet open disablePointerDismissal onOpenChange={(open) => { if (!open) onCancel() }}>
    {/* The sheet puts the form on screen after the form's own effect, and the page chooses where focus goes afterwards. */}
    <SheetContent side="bottom" showCloseButton={false} initialFocus={() => { focusName(); return false }} finalFocus={false} className="labels-sheet">{form}{leave}</SheetContent>
  </Sheet>
}

/** A refusal from the server says why; anything else is a save that did not get through. */
function failureMessage(cause: unknown) {
  if (!(cause instanceof ApiError) || cause.status >= 500) return i18n.t('policies:labels.errors.saveFailed')
  return cause.status === 404 ? i18n.t('policies:labels.types.gone') : cause.message
}
