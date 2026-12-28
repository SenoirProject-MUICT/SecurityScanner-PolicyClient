export const policyQueryKeys = {
  all: () => ['policies'] as const,
  list: (workspaceId: string) => ['policies', workspaceId] as const,
  activity: (workspaceId: string) => ['policy-activity', workspaceId] as const,
  allHistory: (workspaceId: string) => ['policy-history', workspaceId] as const,
  history: (workspaceId: string, policyId: string) => ['policy-history', workspaceId, policyId] as const,
  versions: (workspaceId: string, policyId: string) => ['policy-versions', workspaceId, policyId] as const,
  version: (workspaceId: string, policyId: string, version: number) => ['policy-versions', workspaceId, policyId, version] as const,
  allReadConfirmations: (workspaceId: string) => ['policy-read-confirmations', workspaceId] as const,
  readConfirmations: (workspaceId: string, policyId: string) => ['policy-read-confirmations', workspaceId, policyId] as const,
}

export const policyMutationKeys = {
  create: (workspaceId: string) => ['policies', 'create', workspaceId] as const,
  update: (workspaceId: string) => ['policies', 'update', workspaceId] as const,
  remove: (workspaceId: string) => ['policies', 'delete', workspaceId] as const,
  bulk: (workspaceId: string) => ['policies', 'bulk', workspaceId] as const,
  setStatus: (workspaceId: string) => ['policies', 'status', workspaceId] as const,
  publish: (workspaceId: string) => ['policies', 'publish', workspaceId] as const,
  submit: (workspaceId: string) => ['policies', 'submit', workspaceId] as const,
  review: (workspaceId: string) => ['policies', 'review', workspaceId] as const,
  confirmRead: (workspaceId: string) => ['policies', 'confirm-read', workspaceId] as const,
  setReadConfirmation: (workspaceId: string) => ['policies', 'set-read-confirmation', workspaceId] as const,
  remindReadConfirmations: (workspaceId: string) => ['policies', 'remind-read-confirmations', workspaceId] as const,
}
