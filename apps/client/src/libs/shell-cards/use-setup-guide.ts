import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listPolicies } from '@/libs/policies'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { rememberSetupCardShown, wasSetupCardShown } from '@/libs/policies/overview-cards'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canManageMembers } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import {
  isSetupGuideVisible, nextFinishedSessions, parseSetupGuide, serializeSetupGuide, setupGuideRestorable, snoozeSetupGuide, type SetupGuideState,
} from './snooze'
import { finishedGuideKey, readStored, setupGuideKey, useStoredString, writeStored } from './storage'
import { useTeamStep } from './team-step'
import { useNow } from './use-now'

/** Whether the guide is on, snoozed or off for this person here. Cheap: no requests. */
export function useSetupGuideRecord() {
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  // Inviting people and finishing setup are the workspace owner's, as before.
  const isOwner = canManageMembers(role)
  const key = user && workspaceId ? setupGuideKey(user.id, workspaceId) : undefined
  const record = parseSetupGuide(useStoredString(key))
  const now = useNow(record?.state === 'snoozed' ? record.until : undefined)
  const set = useCallback((next: SetupGuideState) => { if (key) writeStored(key, serializeSetupGuide(next)) }, [key])
  return {
    isOwner,
    record,
    now,
    visible: isOwner && isSetupGuideVisible(record, now),
    restorable: isOwner && setupGuideRestorable(record, now),
    snooze: (days: number) => { const next = snoozeSetupGuide(days, Date.now()); set(next); return next },
    turnOff: () => set({ state: 'off' }),
    turnOn: () => set({ state: 'open' }),
  }
}

export type SetupStage = 'policy' | 'team' | 'done'

/** Where setup stands, from the workspace's policies and members. Mount only where it is needed. */
export function useSetupProgress() {
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const policies = useQuery({ queryKey: policyQueryKeys.list(workspaceId), queryFn: () => listPolicies(workspaceId), enabled: Boolean(workspaceId) })
  const team = useTeamStep(true)
  const loading = policies.isPending || team.isLoading
  // If either check fails the card stays away rather than guess.
  const failed = policies.isError || Boolean(team.error)
  const stage: SetupStage = !policies.data?.length ? 'policy' : team.done ? 'done' : 'team'
  const wasShown = wasSetupCardShown(user?.id, workspaceId)
  return { loading, failed, stage, team, wasShown, remember: (shown: boolean) => rememberSetupCardShown(user?.id, workspaceId, shown), userId: user?.id, workspaceId }
}

/** The finished card's bookkeeping: seen once per session, gone after the third or on "Done". */
function parseFinished(raw: string | null) {
  try {
    const value = JSON.parse(raw ?? 'null') as { count?: number; gone?: boolean } | null
    return value && typeof value.count === 'number' ? { count: value.count, gone: Boolean(value.gone) } : null
  } catch { return null }
}

export const readFinished = (userId: string, workspaceId: string) => parseFinished(readStored(finishedGuideKey(userId, workspaceId)))

export function countFinishedSession(userId: string, workspaceId: string) {
  const key = finishedGuideKey(userId, workspaceId)
  const sessionFlag = `${key}:session`
  const current = readFinished(userId, workspaceId)
  if (current?.gone) return
  let counted = true
  try { counted = window.sessionStorage.getItem(sessionFlag) === '1'; window.sessionStorage.setItem(sessionFlag, '1') } catch { /* No session storage: count it once per load, as seen. */ }
  const next = nextFinishedSessions(current?.count ?? 0, counted && current !== null)
  if (current && current.count === next.count && !next.gone) return
  writeStored(key, JSON.stringify({ count: next.count, gone: next.gone }))
}

export function dismissFinished(userId: string, workspaceId: string) {
  const current = readFinished(userId, workspaceId)
  writeStored(finishedGuideKey(userId, workspaceId), JSON.stringify({ count: current?.count ?? 1, gone: true }))
}

export function useFinishedGuide(userId: string | undefined, workspaceId: string) {
  const raw = useStoredString(userId ? finishedGuideKey(userId, workspaceId) : undefined)
  return parseFinished(raw)
}
