import { useEffect, useId, type KeyboardEvent } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { CircleAlert } from 'lucide-react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { labelTone } from '@/libs/labels/tone'

const schema = z.object({ name: z.string().trim().min(2, 'Use at least 2 characters.').max(32, 'Keep the label under 32 characters.') })
type Values = z.infer<typeof schema>

type Props = {
  initialName?: string
  hint: string
  submitLabel: string
  pendingLabel: string
  /** Throwing keeps the form open and shows the message beside the field. */
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/** The inline row that creates or renames a label. */
export function LabelNameForm({ initialName = '', hint, submitLabel, pendingLabel, onSubmit, onCancel }: Props) {
  const { register, handleSubmit, setError, setFocus, control, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: initialName } })
  const inputId = useId()
  const messageId = useId()
  const name = useWatch({ control, name: 'name' }).trim()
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

  return <form className="labels-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
    <span className="labels-dot" style={{ background: `var(--label-${name ? labelTone(name) : 'neutral'}-text)` }} aria-hidden="true" />
    <label className="sr-only" htmlFor={inputId}>Label name</label>
    <Input id={inputId} className="labels-form-input" autoComplete="off" placeholder="e.g. Security" aria-invalid={Boolean(error)} aria-describedby={messageId} {...register('name')} />
    {error
      ? <p id={messageId} className="labels-form-message labels-form-error" role="alert"><CircleAlert aria-hidden="true" />{error}</p>
      : <p id={messageId} className="labels-form-message">{hint}</p>}
    <div className="labels-form-actions">
      <Button type="button" variant="ghost" className="labels-pill" onClick={onCancel}>Cancel</Button>
      <Button type="submit" className="labels-pill" disabled={isSubmitting}>{isSubmitting ? pendingLabel : submitLabel}</Button>
    </div>
  </form>
}
