import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { Check, CircleAlert } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { useBlocker } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/libs/api/client'
import { DuplicateName, LABEL_GONE, sameName } from './types'

/** The seven set colours, with the names they are spoken and shown by. */
const COLORS = { green: 'Green', teal: 'Teal', blue: 'Blue', purple: 'Purple', rose: 'Rose', amber: 'Amber', grey: 'Grey' } as const
const DESCRIPTION_LIMIT = 140
const SAVE_FAILED = 'The label wasn’t saved. Check your connection, then try again.'

// The server counts characters, not UTF-16 units.
const length = (text: string) => [...text].length

const schema = z.object({
  name: z.string().trim().superRefine((name, context) => {
    if (length(name) < 2) context.addIssue({ code: 'custom', message: 'Use at least 2 characters.' })
    else if (length(name) > 32) context.addIssue({ code: 'custom', message: `Use 32 characters or fewer. This has ${length(name)}.` })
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
  const { register, handleSubmit, setError, setFocus, getValues, control, formState: { errors, isSubmitting } } = useForm<LabelValues>({ resolver: zodResolver(schema), defaultValues: initial })
  const [color, description] = useWatch({ control, name: ['color', 'description'] })
  const [existing, setExisting] = useState('')
  const id = useId()
  const error = errors.name?.message
  // Another spelling of the edited label is that label, so there is nothing to merge it into.
  const merge = onMergeInto && !sameName(existing, initial.name) ? onMergeInto : undefined
  const left = DESCRIPTION_LIMIT - length(description.trim())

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
      <label htmlFor={`${id}-name`}>Name</label>
      <Input id={`${id}-name`} autoComplete="off" placeholder="For example, Privacy" aria-invalid={Boolean(error)} aria-describedby={`${id}-name-note`} {...register('name')} />
      {error
        ? <p id={`${id}-name-note`} className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" /><span>{error}
          {errors.name?.type === 'duplicate' && <> <button type="button" className="labels-form-link" onClick={() => (merge ?? onOpenExisting)(existing)}>{merge ? `Merge into “${existing}”` : 'Open it'}</button></>}
        </span></p>
        : <p id={`${id}-name-note`} className="labels-form-hint">{hint}</p>}
    </div>
    <div className="labels-field">
      <p className="labels-field-name" aria-hidden="true">Colour <span>{COLORS[color]}</span></p>
      <div className="labels-swatches" role="radiogroup" aria-label="Colour">
        {Object.entries(COLORS).map(([value, name]) => <label key={value} className="labels-swatch" title={name}>
          <input type="radio" value={value} aria-label={name} {...register('color')} />
          <i className="labels-dot" data-color={value} aria-hidden="true">{color === value && <Check />}</i>
        </label>)}
      </div>
    </div>
    <div className="labels-field">
      <div className="labels-field-name"><label htmlFor={`${id}-description`}>When to use it</label><span>Optional</span></div>
      <Textarea id={`${id}-description`} rows={3} placeholder="Anything that collects, stores or shares personal data." aria-invalid={left < 0} aria-describedby={`${id}-description-note`} {...register('description')} />
      <p id={`${id}-description-note`} className={left < 0 ? 'labels-form-error' : 'labels-form-hint'}>
        {left < 20 && `${Math.abs(left)} ${Math.abs(left) === 1 ? 'character' : 'characters'} ${left < 0 ? 'too many' : 'left'}. `}People see this when they choose labels for a policy.
      </p>
    </div>
    {errors.root && <p className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" /><span>{errors.root.message}</span></p>}
    <div className="labels-form-actions">
      <Button type="submit" disabled={isSubmitting}>{isSubmitting ? pendingLabel : submitLabel}</Button>
      <Button type="button" variant={sheet ? 'outline' : 'ghost'} onClick={onCancel}>Cancel</Button>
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
  if (!(cause instanceof ApiError) || cause.status >= 500) return SAVE_FAILED
  return cause.status === 404 ? LABEL_GONE : cause.message
}

const openLabelIn = (location: { search: string }) => new URLSearchParams(location.search).get('label')

/**
 * Asks before Back drops what was typed. It is registered with the form, not with the first keystroke: registering
 * takes two effects, and a quick Back would slip past. The router honours one blocker at a time; Settings, opening
 * over the form, registers later and takes over while it has changes.
 */
function LeaveQuestion({ hasChanges }: { hasChanges: () => boolean }) {
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => historyAction === 'POP' && hasChanges()
    && (currentLocation.pathname !== nextLocation.pathname || openLabelIn(currentLocation) !== openLabelIn(nextLocation)))

  return <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(open) => { if (!open) blocker.reset?.() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
        <AlertDialogDescription>Your changes haven’t been saved yet and will be lost if you leave.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep editing</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>Discard changes</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
