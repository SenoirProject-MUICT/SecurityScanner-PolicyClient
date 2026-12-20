export const apiKeyQueryKeys = {
  all: ['api-keys'] as const,
  list: (workspaceId: string) => ['api-keys', 'list', workspaceId] as const,
} as const
