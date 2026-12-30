export const deletedWorkspaceQueryKeys = {
  all: (userId: string) => ['deleted-workspaces', userId] as const,
}
