import { isCompanyServer } from '@/libs/setup/install'

export type SetupStep = 'code' | 'account' | 'registration' | 'email' | 'github' | 'done'
export const STEPS = [
  { id: 'code', title: 'setup.steps.codeTitle', hint: isCompanyServer ? 'setup.steps.codeHintCompany' : 'setup.steps.codeHintTerminal' },
  { id: 'account', title: 'setup.steps.accountTitle', hint: 'setup.steps.accountHint' },
  { id: 'registration', title: 'setup.steps.registrationTitle', hint: 'setup.steps.registrationHint' },
  { id: 'email', title: 'setup.steps.emailTitle', hint: 'setup.steps.emailHint' },
  { id: 'github', title: 'setup.steps.githubTitle', hint: 'setup.steps.githubHint' },
  { id: 'done', title: 'setup.steps.doneTitle', hint: '' },
] as const satisfies ReadonlyArray<{ id: SetupStep; title: string; hint: string }>
export const indexOf = (step: SetupStep) => STEPS.findIndex((item) => item.id === step)
