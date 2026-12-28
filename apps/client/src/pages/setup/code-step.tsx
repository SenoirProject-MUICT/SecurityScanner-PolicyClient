import { ConnectionNotice } from '@/components/connection-notice'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer, setupNoAnswer, setupWrongCode } from '@/libs/setup/install'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ApiError } from '@/libs/api/client'
import { isCompleteSetupCode } from '@/libs/setup/code'
import { useVerifySetupCode } from '@/libs/setup/hooks'
import { SetupCodeInput } from './setup-code-input'
import { deadlineIn, formatCountdown, useCountdown, type Deadline } from './use-countdown'

const HINT = '16 letters and numbers. Paste it as it is; spaces and dashes don\'t matter.'
const LOOK_ALIKE_HINT = 'Codes never use 0, 1, I, L or O.'
const FALLBACK_PAUSE_SECONDS = 15 * 60
const MESSAGES = {
  short: 'Enter all 16 characters.',
  wrong: setupWrongCode,
  network: setupNoAnswer,
} as const

type CodeStepProps = {
  code: string
  onCodeChange: (code: string) => void
  notice: { email: string } | null
  limitedUntil: Deadline | null
  onLimited: (until: Deadline) => void
  focusInput: boolean
  onVerified: (hasAccounts: boolean) => void
  /** The server says setup is done (404). */
  onGone: () => void
}

export function CodeStep({ code, onCodeChange, notice, limitedUntil, onLimited, focusInput, onVerified, onGone }: CodeStepProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [problem, setProblem] = useState<keyof typeof MESSAGES | null>(null)
  const [lookAlike, setLookAlike] = useState(false)
  const [focusSignal, setFocusSignal] = useState(0)
  const verify = useVerifySetupCode()
  const seconds = useCountdown(limitedUntil)
  const paused = limitedUntil !== null && seconds > 0
  const pauseEnded = limitedUntil !== null && seconds === 0

  useEffect(() => { if (!focusInput) heading.current?.focus() }, [focusInput])

  async function submit() {
    if (paused || verify.isPending) return
    if (!isCompleteSetupCode(code)) { setProblem('short'); setFocusSignal((value) => value + 1); return }
    setProblem(null)
    try {
      const result = await verify.mutateAsync(code)
      onVerified(result.hasAccounts)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return onGone()
      if (cause instanceof ApiError && cause.status === 429) return onLimited(deadlineIn(cause.retryAfterSeconds ?? FALLBACK_PAUSE_SECONDS))
      setProblem(cause instanceof ApiError && (cause.status === 400 || cause.status === 422) ? 'wrong' : 'network')
      setFocusSignal((value) => value + 1)
    }
  }

  return <>
    <header className="setup-head">
      <h1 ref={heading} tabIndex={-1}>Enter your setup code</h1>
      <p>{isCompanyServer ? 'The installer showed a one-time code on the server.' : 'Zentra printed a one-time code in the terminal running pnpm start.'}</p>
    </header>
    <form className="setup-stack" noValidate onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <ConnectionNotice before="code" />
      {notice && <p className="setup-message" role="status"><b className="setup-tone-warning">The setup code changed</b>The old code stopped working. Enter the new code from the {isCompanyServer ? 'server' : 'terminal'}. You&apos;re still signed in as {notice.email}.</p>}
      <div className="setup-term" aria-hidden="true">
        <div className="setup-term-bar">{isCompanyServer ? 'On the server' : 'Terminal · pnpm start'}</div>
        <pre><span className="dim">{isCompanyServer ? 'Zentra is ready.' : 'Setup needed: this installation has no Platform owner yet.'}</span>{'\n'}<span className="hi">{isCompanyServer ? 'Setup code   ' : 'Setup code:  '}XXXX-XXXX-XXXX-XXXX</span></pre>
      </div>
      {paused && <p className="setup-message" role="alert"><b className="setup-tone-danger">Too many wrong codes</b>Setup is paused for safety. Try again in <span aria-hidden="true" className="tnum">{formatCountdown(seconds)}</span><span className="sr-only">about {Math.max(1, Math.ceil(seconds / 60))} minutes</span>.</p>}
      {pauseEnded && <p className="setup-message" role="status">You can try again now.</p>}
      {problem && <p id="setup-code-error" className="setup-message solo setup-tone-danger" role="alert">{MESSAGES[problem]}</p>}
      <div className="setup-field">
        <label htmlFor="setup-code">Setup code</label>
        <SetupCodeInput value={code} disabled={paused} autoFocus={focusInput} focusSignal={focusSignal + (pauseEnded ? 1 : 0)} error={problem === 'short' || problem === 'wrong' ? MESSAGES[problem] : undefined} onSubmit={() => void submit()} onChange={(value, hadLookAlike) => { onCodeChange(value); setLookAlike(hadLookAlike); if (problem) setProblem(null) }} />
        <p id="setup-code-hint" className="setup-hint" role={lookAlike ? 'status' : undefined}>{lookAlike ? LOOK_ALIKE_HINT : HINT}</p>
      </div>
      <Button type="submit" className="setup-btn primary block" aria-disabled={paused || undefined} aria-busy={verify.isPending || undefined} onClick={(event) => { if (paused) event.preventDefault() }}>
        {paused ? `Try again in ${formatCountdown(seconds)}` : verify.isPending ? 'Checking…' : 'Continue'}
      </Button>
      <Collapsible>
        <CollapsibleTrigger className="setup-link">I don&apos;t have a code<ChevronDown className="size-3.5" aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <div className="setup-help">
            <p>{isCompanyServer ? 'Only someone with access to the server can finish setup.' : 'Only someone with access to the server can finish setup, so there is no way around this screen.'}</p>
            <ul>
              <li>Ask the person who installed Zentra for the code.</li>
              {isCompanyServer ? <li>A code works for 24 hours. To make a new one, run this on the server:</li> : <li>Codes expire after 24 hours. Restarting pnpm start prints a new one.</li>}
            </ul>
            {isCompanyServer && <div className="mt-2"><CopyTextField value="sudo zentra setup-code" label="command" /></div>}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </form>
  </>
}
