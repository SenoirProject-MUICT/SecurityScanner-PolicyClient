import { useEffect, useReducer } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { clearFinishFlag, writeFinishFlag } from '@/libs/setup/finish-flag'
import { useAuth } from '@/stores/auth-store'
import { AccountStep } from './account-step'
import { CodeStep } from './code-step'
import { DoneStep } from './done-step'
import { type Deadline } from './use-countdown'
import { GithubStep, type GithubResult } from './github-step'
import { SetupFrame } from './setup-frame'
import { STEPS, type SetupStep } from './setup-steps'

type State = {
  step: SetupStep
  /** Formatted, memory only. Cleared after the claim, and on any 404. */
  code: string
  hasAccounts: boolean
  /** True after the claim: no Back, steps 1 and 2 are final. */
  finishing: boolean
  notice: { email: string } | null
  limitedUntil: Deadline | null
  /** Has left step 1 once, so the heading (not the code field) takes focus when it comes back. */
  leftCode: boolean
}
type Action =
  | { type: 'code'; code: string }
  | { type: 'verified'; hasAccounts: boolean }
  | { type: 'back' }
  | { type: 'claimed' }
  | { type: 'codeChanged'; email: string }
  | { type: 'limited'; until: Deadline }
  | { type: 'githubDone' }

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'code': return { ...state, code: action.code, notice: null }
    case 'verified': return { ...state, step: 'account', leftCode: true, hasAccounts: action.hasAccounts, notice: null, limitedUntil: null }
    case 'back': return state.finishing ? state : { ...state, step: 'code' }
    case 'claimed': return { ...state, step: 'github', code: '', finishing: true }
    case 'codeChanged': return { ...state, step: 'code', code: '', notice: { email: action.email }, finishing: false }
    case 'limited': return { ...state, limitedUntil: action.until }
    case 'githubDone': return { ...state, step: 'done' }
  }
}

type SetupWizardProps = {
  /** Steps 3-4 after the claim, resumed from the finish flag. */
  finishing?: boolean
  initialStep?: 'github' | 'done'
  githubResult?: GithubResult | null
  /** Called when the server says setup is done (404) or this person may not be here. */
  onGone: () => void
}

export function SetupWizard({ finishing = false, initialStep = 'github', githubResult = null, onGone }: SetupWizardProps) {
  const [state, dispatch] = useReducer(reducer, { step: finishing ? initialStep : 'code', code: '', hasAccounts: false, finishing, notice: null, limitedUntil: null, leftCode: finishing })
  const { user } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const title = STEPS.find((item) => item.id === state.step)?.title ?? ''
  const number = STEPS.findIndex((item) => item.id === state.step) + 1

  // Setup finished elsewhere: the code in memory goes with this screen.
  const gone = () => { dispatch({ type: 'code', code: '' }); onGone() }
  const setFinishStep = (step: 'github' | 'done') => { if (user) writeFinishFlag({ userId: user.id, step }) }
  const open = () => {
    clearFinishFlag()
    void queryClient.invalidateQueries()
    navigate('/', { replace: true })
  }

  // The URL stays /setup; steps live in component state, so the browser's Back never moves between them.
  useEffect(() => { if (window.location.pathname !== '/setup') navigate('/setup', { replace: true }) }, [navigate])

  return <SetupFrame step={state.step} finishing={state.finishing}>
    <p className="sr-only" role="status" key={state.step}>Step {number} of {STEPS.length}: {title}</p>
    {state.step === 'code' && <CodeStep code={state.code} onCodeChange={(code) => dispatch({ type: 'code', code })} notice={state.notice} limitedUntil={state.limitedUntil} onLimited={(until) => dispatch({ type: 'limited', until })} focusInput={!state.leftCode && !state.notice} onVerified={(hasAccounts) => dispatch({ type: 'verified', hasAccounts })} onGone={gone} />}
    {state.step === 'account' && <AccountStep code={state.code} hasAccounts={state.hasAccounts} onBack={() => dispatch({ type: 'back' })} onClaimed={() => dispatch({ type: 'claimed' })} onCodeChanged={(email) => dispatch({ type: 'codeChanged', email })} onGone={gone} />}
    {state.step === 'github' && <GithubStep result={githubResult} onContinue={() => { setFinishStep('done'); dispatch({ type: 'githubDone' }) }} onSkip={() => { setFinishStep('done'); dispatch({ type: 'githubDone' }) }} onGone={onGone} />}
    {state.step === 'done' && <DoneStep onOpen={open} />}
  </SetupFrame>
}
