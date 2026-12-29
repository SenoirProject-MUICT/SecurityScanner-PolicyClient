import { isCompanyServer } from '@/libs/setup/install'

export type SetupStep = 'code' | 'account' | 'registration' | 'email' | 'github' | 'done'
export const STEPS: ReadonlyArray<{ id: SetupStep; title: string; hint: string }> = [
  { id: 'code', title: 'Setup code', hint: isCompanyServer ? 'From the server' : 'From your terminal' },
  { id: 'account', title: 'Owner account', hint: 'Create or sign in' },
  { id: 'registration', title: 'Who can register?', hint: 'You can change it later' },
  { id: 'email', title: 'Email', hint: 'Optional' },
  { id: 'github', title: 'GitHub', hint: 'Optional' },
  { id: 'done', title: 'Done', hint: '' },
]
export const indexOf = (step: SetupStep) => STEPS.findIndex((item) => item.id === step)

