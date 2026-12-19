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
const separator = new Intl.NumberFormat().formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'

// Keep invalid drafts visible: dropping the dot while someone types 1.5 would turn it into 15.
// The form owns required/range checks and converts the draft only after validation.
export function InputNumber({ value, onValueChange, allowDecimal = false, ...props }: InputNumberProps) {
  const format = allowDecimal ? decimal : integer
  return (
    <Input
      {...props}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      pattern={format.source}
      value={value}
      aria-invalid={value !== '' && !format.test(value) ? true : props['aria-invalid']}
      onChange={(event) => {
        const draft = event.currentTarget.value
        onValueChange(allowDecimal ? draft.replace(separator, '.') : draft)
      }}
    />
  )
}
