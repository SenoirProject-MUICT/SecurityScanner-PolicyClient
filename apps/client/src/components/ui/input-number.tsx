import type { ComponentProps } from 'react'
import { Input } from '@/components/ui/input'

type InputNumberProps = Omit<
  ComponentProps<typeof Input>,
  'type' | 'inputMode' | 'pattern' | 'value' | 'defaultValue' | 'onChange' | 'min' | 'max' | 'step'
> & {
  value: string
  onValueChange: (draft: string) => void
  allowDecimal?: boolean
}

const integer = /^[0-9]+$/
const decimal = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/
// What may sit in the field while someone is still typing: empty, "1", "1." or ".5".
const integerDraft = /^[0-9]*$/
const decimalDraft = /^[0-9]*\.?[0-9]*$/
const separator = new Intl.NumberFormat().formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'

// Letters, signs and spaces never reach the field: keys are blocked, pasted text is refused as a whole
// and any change that is not a valid draft is ignored, so the old value stays. Invalid-but-complete
// values (for example 2 when the minimum is 3) still show the form's range message.
function toDraft(raw: string, allowDecimal: boolean) {
  return allowDecimal ? raw.replace(separator, '.') : raw
}

function acceptsDraft(draft: string, allowDecimal: boolean) {
  return (allowDecimal ? decimalDraft : integerDraft).test(draft)
}

export function InputNumber({ value, onValueChange, allowDecimal = false, onKeyDown, onPaste, ...props }: InputNumberProps) {
  const format = allowDecimal ? decimal : integer
  return (
    <Input
      {...props}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      pattern={format.source}
      value={value}
      aria-invalid={value !== '' && !format.test(value) ? true : props['aria-invalid']}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
        const typeable = /^[0-9]$/.test(event.key) || (allowDecimal && event.key === separator)
        if (event.key.length === 1 && !typeable) event.preventDefault()
      }}
      onPaste={(event) => {
        onPaste?.(event)
        event.preventDefault()
        const input = event.currentTarget
        const pasted = toDraft(event.clipboardData.getData('text').trim(), allowDecimal)
        const start = input.selectionStart ?? input.value.length
        const end = input.selectionEnd ?? start
        const next = input.value.slice(0, start) + pasted + input.value.slice(end)
        if (pasted !== '' && acceptsDraft(next, allowDecimal)) onValueChange(next)
      }}
      onChange={(event) => {
        const draft = toDraft(event.currentTarget.value.trim(), allowDecimal)
        if (acceptsDraft(draft, allowDecimal)) onValueChange(draft)
      }}
    />
  )
}
