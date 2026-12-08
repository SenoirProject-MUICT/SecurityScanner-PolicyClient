export const workspaceSettingsQueryKeys = {
  detail: (workspaceId: string) => ['workspace-settings', workspaceId] as const,
  setPolicyReview: (workspaceId: string) => ['workspace-settings', 'policy-review', workspaceId] as const,
}
