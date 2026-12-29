import type { TFunction } from 'i18next'
import type { WorkspaceRole } from '@/libs/workspaces'

const keys = { owner: 'workspace.members.roleOwner', security_admin: 'workspace.members.roleSecurityAdmin', reviewer: 'workspace.members.roleReviewer' } as const

export function roleNames(t: TFunction<'settings'>): Record<WorkspaceRole, string> {
  const tr = t as unknown as (key: string) => string
  return { owner: tr(keys.owner), security_admin: tr(keys.security_admin), reviewer: tr(keys.reviewer) }
}
