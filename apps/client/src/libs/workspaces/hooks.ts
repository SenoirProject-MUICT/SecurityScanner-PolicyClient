import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { workspaceMutationKeys, workspaceQueryKeys } from './query-keys'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { createWorkspace, deleteWorkspace, leaveWorkspace as leaveWorkspaceRequest, uploadWorkspaceBanner, deleteWorkspaceBanner, inviteWorkspaceMember, joinWorkspace, listWorkspaceJoinCodes, listWorkspaceMembers, listWorkspaces, removeWorkspaceMember, revokeWorkspaceJoinCode, setWorkspaceMemberRole, setWorkspaceMemberStatus, createWorkspaceJoinCode, revealWorkspaceJoinCode, transferWorkspaceOwnership, updateWorkspace, acceptWorkspaceInvite, declineWorkspaceInvite, listWorkspaceInvites, type WorkspaceMemberStatus, type AssignableRole } from './index'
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
    mutationFn: async (workspaceId: string) => {
      await deleteWorkspace(workspaceId)
      return workspaceId
    },
    onSuccess: async (workspaceId) => {
      if (selectedWorkspaceId === workspaceId) {
        leaveWorkspace()
        resetSelection()
      }
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') })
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
    deleteWorkspace: deleteMutation.mutateAsync,
    leaveWorkspace: leaveMutation.mutateAsync,
    isLeaving: leaveMutation.isPending,
    uploadBanner: (workspaceId: string, files: BannerFiles, options?: BannerUploadOptions) => uploadBannerMutation.mutateAsync({ workspaceId, files, options }),
    removeBanner: removeBannerMutation.mutateAsync,
    isMutating: createMutation.isPending || joinMutation.isPending || updateMutation.isPending || deleteMutation.isPending,
  }
}

/**
 * The signed-in account's pending invitations. A failure here is reported, never thrown: the
 * setup and picker screens must still let someone create or join a workspace.
 */
export function useWorkspaceInvites() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id ?? ''
  const invitesQuery = useQuery({
    queryKey: workspaceQueryKeys.invites(userId),
    queryFn: listWorkspaceInvites,
    enabled: Boolean(user),
    retry: 1,
    refetchOnWindowFocus: true,
  })
  // Accepting changes the workspace list too; declining only removes an invitation.
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.invites(userId) }),
    queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(userId) }),
  ])
  const acceptMutation = useMutation({
    mutationKey: workspaceMutationKeys.acceptInvite(),
    mutationFn: ({ inviteId }: { inviteId: string; open?: OpenWorkspace }) => acceptWorkspaceInvite(inviteId),
    // Open the accepted workspace before the list changes: otherwise the account briefly has a
    // workspace while still on "/", and the picker replaces setup until navigation catches up.
    onSuccess: async (workspaceId, { open }) => {
      await open?.(workspaceId)
      await refresh()
    },
  })
  const declineMutation = useMutation({ mutationKey: workspaceMutationKeys.declineInvite(), mutationFn: (inviteId: string) => declineWorkspaceInvite(inviteId), onSuccess: refresh })
  const pendingInviteId = acceptMutation.isPending ? acceptMutation.variables?.inviteId : declineMutation.isPending ? declineMutation.variables : ''
  return {
    invites: invitesQuery.data ?? [],
    isLoading: Boolean(user) && invitesQuery.isPending,
    error: invitesQuery.error instanceof Error ? invitesQuery.error.message : '',
    refetch: invitesQuery.refetch,
    refresh,
    acceptInvite: (inviteId: string, open?: OpenWorkspace) => acceptMutation.mutateAsync({ inviteId, open }),
    declineInvite: declineMutation.mutateAsync,
    isAccepting: acceptMutation.isPending,
    isDeclining: declineMutation.isPending,
    pendingInviteId,
  }
}

export function useWorkspaceMembers() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const membersQuery = useQuery({ queryKey: workspaceQueryKeys.members(workspaceId), queryFn: () => listWorkspaceMembers(workspaceId), enabled: Boolean(workspaceId) })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.members(workspaceId) })
  const inviteMutation = useMutation({ mutationKey: workspaceMutationKeys.invite(workspaceId), mutationFn: ({ email }: { email: string }) => inviteWorkspaceMember(workspaceId, email), onSuccess: invalidate })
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
  return {
    members: membersQuery.data?.members ?? [],
    canManage: membersQuery.data?.canManage ?? false,
    isLoading: Boolean(workspaceId) && membersQuery.isPending,
    error: membersQuery.error instanceof Error ? membersQuery.error.message : '',
    refetch: membersQuery.refetch,
    invite: (email: string) => inviteMutation.mutateAsync({ email }),
    changeRole: (memberId: string, role: AssignableRole) => roleMutation.mutateAsync({ memberId, role }),
    changeStatus: (memberId: string, status: Exclude<WorkspaceMemberStatus, 'invited'>) => statusMutation.mutateAsync({ memberId, status }),
    remove: removeMutation.mutateAsync,
    transferOwnership: (memberId: string) => transferMutation.mutateAsync({ memberId }),
    isMutating: inviteMutation.isPending || roleMutation.isPending || statusMutation.isPending || removeMutation.isPending || transferMutation.isPending,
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
