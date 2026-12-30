import { useCallback, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { workspaceMutationKeys, workspaceQueryKeys } from './query-keys'
import { deletedWorkspaceQueryKeys } from '@/libs/deleted-workspaces/query-keys'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { createWorkspace, deleteWorkspace, leaveWorkspace as leaveWorkspaceRequest, uploadWorkspaceBanner, deleteWorkspaceBanner, joinWorkspace, listWorkspaceJoinCodes, listWorkspaceMembers, listWorkspaces, removeWorkspaceMember, revokeWorkspaceJoinCode, setWorkspaceMemberRole, setWorkspaceMemberStatus, createWorkspaceJoinCode, revealWorkspaceJoinCode, transferWorkspaceOwnership, updateWorkspace, listEmailInvites, createEmailInvite, rotateEmailInvite, cancelEmailInvite, type WorkspaceMemberStatus, type AssignableRole, type EmailInvite, type InviteEmailAvailability } from './index'
import { WorkspaceAccessDeniedError } from './errors'
import type { BannerFiles, BannerUploadOptions, WorkspaceBanner, WorkspaceOption } from './types'
import {
  canActOnPullRequests, canChangePolicyStatus, canChangeRoles, canConnectGitHub, canCreatePolicy,
  canDeletePolicies, canDeleteWorkspace, canDraftWithAI, canManageAppUpdates, canManageMembers,
  canTransferOwnership, canViewWorkspaceSettings, canWriteLabels, canWritePolicies, isWorkspaceOwner, canManageApiKeys, canManageRiskTypes,
} from './permissions'

const WORKSPACE_QUERY_RETRY_LIMIT = 2

/** Called with the new workspace's id before the list refreshes, so the caller can open it without showing the picker first. */
type OpenWorkspace = (workspaceId: string) => void | Promise<void>

export function useWorkspaces() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const selectedWorkspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const selectWorkspace = useWorkspaceStore((state) => state.selectWorkspace)
  const enterWorkspace = useWorkspaceStore((state) => state.enterWorkspace)
  const leaveWorkspace = useWorkspaceStore((state) => state.leaveWorkspace)
  const resetSelection = useWorkspaceStore((state) => state.resetSelection)
  const workspacesQuery = useQuery({
    queryKey: workspaceQueryKeys.list(user?.id ?? ''),
    queryFn: () => listWorkspaces(user!),
    enabled: Boolean(user),
    // Access denial and setup errors are actionable states. Do not keep the
    // protected shell on its loading screen while retrying them in the
    // background; the user can explicitly check again from the recovery page.
    retry: (failureCount, error) => !(error instanceof WorkspaceAccessDeniedError) && failureCount < WORKSPACE_QUERY_RETRY_LIMIT,
    refetchOnMount: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: false,
  })
  useEffect(() => {
    const rows = workspacesQuery.data
    if (!rows) return
    if (!rows.some((row) => row.id === selectedWorkspaceId)) selectWorkspace(rows.find((row) => row.isDefault)?.id ?? rows[0]?.id ?? '')
  }, [workspacesQuery.data, selectedWorkspaceId, selectWorkspace])

  const createMutation = useMutation({
    mutationKey: workspaceMutationKeys.create(),
    mutationFn: ({ name }: { name: string; open?: OpenWorkspace }) => createWorkspace(name),
    onSuccess: async (workspaceId, { open }) => {
      // A workspace just made is empty, so its Overview need not wait to say so. Dated 0, the
      // server is still asked.
      queryClient.setQueryData(policyQueryKeys.list(workspaceId), [], { updatedAt: 0 })
      queryClient.setQueryData(policyQueryKeys.activity(workspaceId), [], { updatedAt: 0 })
      await open?.(workspaceId)
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
    },
  })
  const joinMutation = useMutation({
    mutationKey: workspaceMutationKeys.join(),
    mutationFn: ({ code }: { code: string; open?: OpenWorkspace }) => joinWorkspace(code),
    onSuccess: async (workspaceId, { open }) => {
      if (workspaceId) await open?.(workspaceId)
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
    },
  })
  const updateMutation = useMutation({ mutationKey: workspaceMutationKeys.update(), mutationFn: ({ workspaceId, name }: { workspaceId: string; name: string }) => updateWorkspace(workspaceId, name), onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') }) })
  const deleteMutation = useMutation({
    mutationKey: workspaceMutationKeys.delete(),
    mutationFn: async ({ workspaceId, workspaceName }: { workspaceId: string; workspaceName?: string }) => {
      const moved = await deleteWorkspace(workspaceId, workspaceName)
      return { workspaceId, ...moved }
    },
    onSuccess: async ({ workspaceId }) => {
      if (selectedWorkspaceId === workspaceId) {
        leaveWorkspace()
        resetSelection()
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') }),
        // A fresh "No deleted workspaces" cache must not hide the workspace just moved to trash.
        queryClient.invalidateQueries({ queryKey: deletedWorkspaceQueryKeys.all(user?.id ?? '') }),
      ])
    },
  })

  const leaveMutation = useMutation({
    mutationKey: workspaceMutationKeys.leave(),
    mutationFn: async (workspaceId: string) => {
      await leaveWorkspaceRequest(workspaceId)
      return workspaceId
    },
    onSuccess: async (workspaceId) => {
      if (selectedWorkspaceId === workspaceId) resetSelection()
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
    },
  })
  const refreshList = () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
  /** Every place reads the workspace list, so the server's answer goes straight into it; a fresh read follows. */
  const showBanner = (workspaceId: string, banner: WorkspaceBanner) => {
    queryClient.setQueryData<WorkspaceOption[]>(workspaceQueryKeys.list(user?.id ?? ''), (list) => list?.map((workspace) => workspace.id === workspaceId ? { ...workspace, ...banner } : workspace))
    void refreshList()
  }
  const uploadBannerMutation = useMutation({
    mutationKey: workspaceMutationKeys.banner(),
    mutationFn: ({ workspaceId, files, options }: { workspaceId: string; files: BannerFiles; options?: BannerUploadOptions }) => uploadWorkspaceBanner(workspaceId, files, options),
    onSuccess: (banner, { workspaceId }) => showBanner(workspaceId, banner),
  })
  const removeBannerMutation = useMutation({
    mutationKey: workspaceMutationKeys.banner(),
    mutationFn: (workspaceId: string) => deleteWorkspaceBanner(workspaceId),
    onSuccess: (_, workspaceId) => showBanner(workspaceId, { bannerUrl: null, bannerIconUrl: null, bannerPlaceholder: null }),
  })

  return {
    workspaces: workspacesQuery.data ?? [],
    selectedWorkspaceId,
    selectWorkspace,
    enterWorkspace,
    isLoading: Boolean(user) && workspacesQuery.isPending,
    error: workspacesQuery.error instanceof Error ? workspacesQuery.error.message : '',
    accessDenied: workspacesQuery.error instanceof WorkspaceAccessDeniedError,
    refetch: workspacesQuery.refetch,
    createWorkspace: (name: string, open?: OpenWorkspace) => createMutation.mutateAsync({ name, open }),
    joinWorkspace: (code: string, open?: OpenWorkspace) => joinMutation.mutateAsync({ code, open }),
    updateWorkspace: (workspaceId: string, name: string) => updateMutation.mutateAsync({ workspaceId, name }),
    deleteWorkspace: (workspaceId: string, workspaceName?: string) => deleteMutation.mutateAsync({ workspaceId, workspaceName }),
    leaveWorkspace: leaveMutation.mutateAsync,
    isLeaving: leaveMutation.isPending,
    uploadBanner: (workspaceId: string, files: BannerFiles, options?: BannerUploadOptions) => uploadBannerMutation.mutateAsync({ workspaceId, files, options }),
    removeBanner: removeBannerMutation.mutateAsync,
    isMutating: createMutation.isPending || joinMutation.isPending || updateMutation.isPending || deleteMutation.isPending,
  }
}

export function useWorkspaceMembers() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const membersQuery = useQuery({ queryKey: workspaceQueryKeys.members(workspaceId), queryFn: () => listWorkspaceMembers(workspaceId), enabled: Boolean(workspaceId) })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.members(workspaceId) })
  const [pendingInviteWrites, setPendingInviteWrites] = useState(0)
  // Run create/rotate OUTSIDE React Query's MutationCache so returned invite URLs are never cached.
  async function runInviteWrite<T>(work: () => Promise<T>): Promise<T> {
    setPendingInviteWrites((count) => count + 1)
    try {
      const issued = await work()
      await invalidate()
      return issued
    } finally {
      setPendingInviteWrites((count) => Math.max(0, count - 1))
    }
  }
  const cancelInviteMutation = useMutation({
    mutationKey: workspaceMutationKeys.cancelEmailInvite(workspaceId),
    mutationFn: (inviteId: string) => cancelEmailInvite(workspaceId, inviteId),
    onSuccess: invalidate,
  })
  const roleMutation = useMutation({ mutationKey: workspaceMutationKeys.changeRole(workspaceId), mutationFn: ({ memberId, role }: { memberId: string; role: AssignableRole }) => setWorkspaceMemberRole(workspaceId, memberId, role), onSuccess: invalidate })
  const statusMutation = useMutation({ mutationKey: workspaceMutationKeys.changeStatus(workspaceId), mutationFn: ({ memberId, status }: { memberId: string; status: Exclude<WorkspaceMemberStatus, 'invited'> }) => setWorkspaceMemberStatus(workspaceId, memberId, status), onSuccess: invalidate })
  const removeMutation = useMutation({ mutationKey: workspaceMutationKeys.removeMember(workspaceId), mutationFn: removeWorkspaceMember.bind(null, workspaceId), onSuccess: invalidate })
  // Transferring ownership changes the caller's own role, so the workspace list is as stale as the member list.
  const transferMutation = useMutation({
    mutationKey: workspaceMutationKeys.transferOwnership(workspaceId),
    mutationFn: ({ memberId }: { memberId: string }) => transferWorkspaceOwnership(workspaceId, memberId),
    // Not awaited: the caller navigates away as soon as this resolves, before the list reports the new role,
    // so the owner-only route guard never sees the caller as a Security admin on the page they are leaving.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.members(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
    },
  })
  const emailInvites: EmailInvite[] = membersQuery.data?.emailInvites?.items ?? []
  const emailInvitesNextCursor = membersQuery.data?.emailInvites?.nextCursor ?? null
  const inviteEmail: InviteEmailAvailability = membersQuery.data?.inviteEmail ?? { state: 'off', service: null }
  const loadMoreEmailInvites = useCallback(
    (cursor: string) => listEmailInvites(workspaceId, { cursor, limit: 20 }),
    [workspaceId],
  )
  return {
    members: membersQuery.data?.members ?? [],
    canManage: membersQuery.data?.canManage ?? false,
    emailInvites,
    emailInvitesNextCursor,
    inviteEmail,
    isLoading: Boolean(workspaceId) && membersQuery.isPending,
    error: membersQuery.error instanceof Error ? membersQuery.error.message : '',
    refetch: membersQuery.refetch,
    loadMoreEmailInvites,
    createEmailInvite: (email: string, delivery: 'email' | 'copy') => runInviteWrite(() => createEmailInvite(workspaceId, email, delivery)),
    rotateEmailInvite: (inviteId: string, delivery: 'email' | 'copy', expectedGeneration: number) => runInviteWrite(() => rotateEmailInvite(workspaceId, inviteId, delivery, expectedGeneration)),
    cancelEmailInvite: (inviteId: string) => cancelInviteMutation.mutateAsync(inviteId),
    changeRole: (memberId: string, role: AssignableRole) => roleMutation.mutateAsync({ memberId, role }),
    changeStatus: (memberId: string, status: Exclude<WorkspaceMemberStatus, 'invited'>) => statusMutation.mutateAsync({ memberId, status }),
    remove: removeMutation.mutateAsync,
    transferOwnership: (memberId: string) => transferMutation.mutateAsync({ memberId }),
    isMutating: pendingInviteWrites > 0 || cancelInviteMutation.isPending || roleMutation.isPending || statusMutation.isPending || removeMutation.isPending || transferMutation.isPending,
  }
}

export function useWorkspaceJoinCodes() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { canManage } = useWorkspaceMembers()
  const codesQuery = useQuery({ queryKey: workspaceQueryKeys.joinCodes(workspaceId), queryFn: () => listWorkspaceJoinCodes(workspaceId), enabled: Boolean(workspaceId) && canManage })
  const createMutation = useMutation({ mutationKey: workspaceMutationKeys.createJoinCode(workspaceId), mutationFn: (days: number) => createWorkspaceJoinCode(workspaceId, days), onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.joinCodes(workspaceId) }) })
  const revealMutation = useMutation({ mutationKey: workspaceMutationKeys.revealJoinCode(workspaceId), mutationFn: (codeId: string) => revealWorkspaceJoinCode(workspaceId, codeId) })
  const revokeMutation = useMutation({ mutationKey: workspaceMutationKeys.revokeJoinCode(workspaceId), mutationFn: revokeWorkspaceJoinCode.bind(null, workspaceId), onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.joinCodes(workspaceId) }) })
  return { codes: codesQuery.data ?? [], isLoading: codesQuery.isPending, error: codesQuery.error instanceof Error ? codesQuery.error.message : '', create: createMutation.mutateAsync, reveal: revealMutation.mutateAsync, isRevealing: revealMutation.isPending, revealingCodeId: revealMutation.variables, revoke: revokeMutation.mutateAsync, isMutating: createMutation.isPending || revokeMutation.isPending }
}

/** The signed-in account's role in the selected workspace, or null while it loads or for a non-member. */
export function useWorkspaceRole() {
  const { workspaces, selectedWorkspaceId, isLoading } = useWorkspaces()
  const role = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.role
  return { role, isLoading }
}

/** Whether this person may start connecting the GitHub App: the owner of the selected workspace, as the server checks. */
export function useCanConnectGithubApp() {
  const { workspaces, selectedWorkspaceId, isLoading } = useWorkspaces()
  const role = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.role
  return { canConnect: Boolean(role && isWorkspaceOwner(role)), isLoading }
}

/** What the current role may do, computed by the permission module. */
export function useWorkspacePermissions() {
  const { role, isLoading } = useWorkspaceRole()
  return {
    role,
    isLoading,
    canViewWorkspaceSettings: canViewWorkspaceSettings(role),
    canManageMembers: canManageMembers(role),
    canChangeRoles: canChangeRoles(role),
    canConnectGitHub: canConnectGitHub(role),
    canDeleteWorkspace: canDeleteWorkspace(role),
    canTransferOwnership: canTransferOwnership(role),
    canManageAppUpdates: canManageAppUpdates(role),
    canCreatePolicy: canCreatePolicy(role),
    canWritePolicies: canWritePolicies(role),
    canDeletePolicies: canDeletePolicies(role),
    canChangePolicyStatus: canChangePolicyStatus(role),
    canWriteLabels: canWriteLabels(role),
    canActOnPullRequests: canActOnPullRequests(role),
    canDraftWithAI: canDraftWithAI(role),
    canManageApiKeys: canManageApiKeys(role),
    canManageRiskTypes: canManageRiskTypes(role),
  }
}
