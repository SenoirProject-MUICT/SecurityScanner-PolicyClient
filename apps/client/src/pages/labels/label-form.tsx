import { useEffect, useId, type KeyboardEvent } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { CircleAlert } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const schema = z.object({
  name: z.string().trim().min(2, 'Use at least 2 characters.').superRefine((name, context) => {
    if (name.length > 32) context.addIssue({ code: 'custom', message: `Use 32 characters or fewer. This has ${name.length}.` })
  }),
})
type Values = z.infer<typeof schema>

type Props = {
  title: string
  initialName?: string
  hint: string
  submitLabel: string
  pendingLabel: string
  /** Throwing keeps the form open and shows the message beside the field. */
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/** Creates or renames a label, in the right half of the page. */
export function LabelForm({ title, initialName = '', hint, submitLabel, pendingLabel, onSubmit, onCancel }: Props) {
  const { register, handleSubmit, setError, setFocus, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: initialName } })
  const headingId = useId()
  const inputId = useId()
  const messageId = useId()
  const error = errors.name?.message

  useEffect(() => { setFocus('name', { shouldSelect: true }) }, [setFocus])

  const submit = handleSubmit(async (values) => {
    try {
      await onSubmit(values.name)
    } catch (cause) {
      setError('name', { message: cause instanceof Error ? cause.message : 'Please try again.' }, { shouldFocus: true })
    }
  })

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') onCancel()
  }

  return <section className="labels-pane" aria-labelledby={headingId}>
    <form className="labels-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <h2 id={headingId}>{title}</h2>
      <div className="labels-field">
        <label htmlFor={inputId}>Name</label>
        <Input id={inputId} autoComplete="off" placeholder="For example, Privacy" aria-invalid={Boolean(error)} aria-describedby={messageId} {...register('name')} />
        {error
          ? <p id={messageId} className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" />{error}</p>
          : <p id={messageId} className="labels-form-hint">{hint}</p>}
      </div>
      <div className="labels-form-actions">
        <Button type="submit" disabled={isSubmitting}>{isSubmitting ? pendingLabel : submitLabel}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  </section>
}
