import { useEffect, useRef, type ClipboardEvent } from 'react'
import { Input } from '@/components/ui/input'
import { extractSetupCode, formatSetupCode, hasLookAlike, normalizeSetupCode } from '@/libs/setup/code'

type SetupCodeInputProps = {
  value: string
  onChange: (value: string, rawHadLookAlike: boolean) => void
  onSubmit: () => void
  error?: string
  disabled?: boolean
  autoFocus?: boolean
  /** Bump to focus (and select) the field again, e.g. after a wrong code or when a pause ends. */
  focusSignal?: number
}

/** One field, not four boxes: paste, password managers and screen readers all work. The code never leaves memory. */
export function SetupCodeInput({ value, onChange, onSubmit, error, disabled, autoFocus, focusSignal = 0 }: SetupCodeInputProps) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (focusSignal > 0) { input.current?.focus(); input.current?.select() } }, [focusSignal])
  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault()
    onChange(extractSetupCode(event.clipboardData.getData('text')), false)
  }
  return <Input
    ref={input}
    id="setup-code"
    className="setup-input setup-code"
    value={value}
    disabled={disabled}
    autoFocus={autoFocus}
    autoComplete="one-time-code"
    autoCapitalize="characters"
    autoCorrect="off"
    spellCheck={false}
    maxLength={19}
    placeholder="XXXX-XXXX-XXXX-XXXX"
    aria-invalid={error ? true : undefined}
    aria-describedby={error ? 'setup-code-error setup-code-hint' : 'setup-code-hint'}
    onChange={(event) => onChange(formatSetupCode(normalizeSetupCode(event.target.value)), hasLookAlike(event.target.value))}
    onPaste={handlePaste}
    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onSubmit() } }}
  />
}
