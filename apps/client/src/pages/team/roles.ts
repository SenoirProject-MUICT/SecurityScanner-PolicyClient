import type { WorkspaceRole } from '@/libs/workspaces'

export const roleNames: Record<WorkspaceRole, string> = { owner: 'Owner', security_admin: 'Security admin', reviewer: 'Reviewer' }
