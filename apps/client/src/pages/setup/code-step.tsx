import { ConnectionNotice } from '@/components/connection-notice'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { isCompanyServer } from '@/libs/setup/install'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ApiError } from '@/libs/api/client'
import { isCompleteSetupCode } from '@/libs/setup/code'
import { useVerifySetupCode } from '@/libs/setup/hooks'
import { SetupCodeInput } from './setup-code-input'
import { deadlineIn, formatCountdown, useCountdown, type Deadline } from './use-countdown'

const FALLBACK_PAUSE_SECONDS = 15 * 60
const MESSAGE_KEYS = {
  short: 'setup.code.short',
  wrong: isCompanyServer ? 'setup.lib.wrongCodeCompany' : 'setup.lib.wrongCodeTerminal',
  network: isCompanyServer ? 'setup.lib.noAnswerCompany' : 'setup.lib.noAnswerTerminal',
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
  const { t } = useTranslation()
  const heading = useRef<HTMLHeadingElement>(null)
  const [problem, setProblem] = useState<keyof typeof MESSAGE_KEYS | null>(null)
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
      <h1 ref={heading} tabIndex={-1}>{t('setup.code.title')}</h1>
      <p>{isCompanyServer ? t('setup.code.companyLede') : t('setup.code.terminalLede')}</p>
    </header>
    <form className="setup-stack" noValidate onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <ConnectionNotice before="code" />
      {notice && <p className="setup-message" role="status"><b className="setup-tone-warning">{t('setup.code.changedTitle')}</b>{t('setup.code.changedBody', { source: isCompanyServer ? t('setup.code.sourceServer') : t('setup.code.sourceTerminal'), email: notice.email })}</p>}
      <div className="setup-term" aria-hidden="true">
        <div className="setup-term-bar">{isCompanyServer ? t('setup.code.termBarServer') : t('setup.code.termBarTerminal')}</div>
        <pre><span className="dim">{isCompanyServer ? t('setup.code.termReady') : t('setup.code.termNeeded')}</span>{'\n'}<span className="hi">{isCompanyServer ? t('setup.code.termCodeServer') : t('setup.code.termCodeTerminal')}XXXX-XXXX-XXXX-XXXX</span></pre>
      </div>
      {paused && <p className="setup-message" role="alert"><b className="setup-tone-danger">{t('setup.code.pausedTitle')}</b>{t('setup.code.pausedPrefix')}<span aria-hidden="true" className="tnum">{formatCountdown(seconds)}</span><span className="sr-only">{t('setup.code.pausedMinutes', { minutes: Math.max(1, Math.ceil(seconds / 60)) })}</span>{t('setup.code.pausedSuffix')}</p>}
      {pauseEnded && <p className="setup-message" role="status">{t('setup.code.tryNow')}</p>}
      {problem && <p id="setup-code-error" className="setup-message solo setup-tone-danger" role="alert">{t(MESSAGE_KEYS[problem])}</p>}
      <div className="setup-field">
        <label htmlFor="setup-code">{t('setup.code.label')}</label>
        <SetupCodeInput value={code} disabled={paused} autoFocus={focusInput} focusSignal={focusSignal + (pauseEnded ? 1 : 0)} error={problem === 'short' || problem === 'wrong' ? t(MESSAGE_KEYS[problem]) : undefined} onSubmit={() => void submit()} onChange={(value, hadLookAlike) => { onCodeChange(value); setLookAlike(hadLookAlike); if (problem) setProblem(null) }} />
        <p id="setup-code-hint" className="setup-hint" role={lookAlike ? 'status' : undefined}>{lookAlike ? t('setup.code.lookAlike') : t('setup.code.hint')}</p>
      </div>
      <Button type="submit" className="setup-btn primary block" aria-disabled={paused || undefined} aria-busy={verify.isPending || undefined} onClick={(event) => { if (paused) event.preventDefault() }}>
        {paused ? t('setup.code.tryIn', { time: formatCountdown(seconds) }) : verify.isPending ? t('setup.code.checking') : t('setup.code.continue')}
      </Button>
      <Collapsible>
        <CollapsibleTrigger className="setup-link">{t('setup.code.noCode')}<ChevronDown className="size-3.5" aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <div className="setup-help">
            <p>{isCompanyServer ? t('setup.code.helpCompany') : t('setup.code.helpTerminal')}</p>
            <ul>
              <li>{t('setup.code.askInstaller')}</li>
              {isCompanyServer ? <li>{t('setup.code.code24')}</li> : <li>{t('setup.code.codeExpire')}</li>}
            </ul>
            {isCompanyServer && <div className="mt-2"><CopyTextField value="sudo zentra setup-code" label="command" /></div>}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </form>
  </>
}
