import { isCompanyServer } from '@/libs/setup/install'

export type SetupStep = 'code' | 'account' | 'github' | 'done'
export const STEPS: ReadonlyArray<{ id: SetupStep; title: string; hint: string }> = [
  { id: 'code', title: 'Setup code', hint: isCompanyServer ? 'From the server' : 'From your terminal' },
  { id: 'account', title: 'Owner account', hint: 'Create or sign in' },
  { id: 'github', title: 'GitHub', hint: 'Optional' },
  { id: 'done', title: 'Done', hint: '' },
]
export const indexOf = (step: SetupStep) => STEPS.findIndex((item) => item.id === step)

