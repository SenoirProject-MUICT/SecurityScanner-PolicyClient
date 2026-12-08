import type { PolicyDraftInput } from '@/libs/policies'

export type PolicyStarter = Pick<PolicyDraftInput, 'name' | 'description'>

/** Examples offered in an empty workspace. They only fill the editor; nothing is saved until the user chooses. */
export const POLICY_STARTERS: PolicyStarter[] = [
  { name: 'Secure code review', description: 'Every change to the main branch is reviewed by someone who did not write it. Reviewers check input handling, access control, and committed secrets.' },
  { name: 'Customer data handling', description: 'Customer data stays in approved systems. Do not copy it into tickets, logs, or test environments. Remove access when it is no longer needed.' },
  { name: 'Security incident reporting', description: 'Report a suspected incident to the security lead within one hour. Keep the evidence, write down what happened, and review the cause afterwards.' },
]
