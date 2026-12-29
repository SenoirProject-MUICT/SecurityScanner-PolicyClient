import { isAxiosError } from 'axios'
import { apiRequest, ApiError, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'

export type Release = { tag: string; version: string; notes: string; url: string; publishedAt: string | null; hasMigrations: boolean; breaking: boolean }

export type VersionHistory = { currentVersion: string; enabled: boolean; releases: Release[]; releasesUrl: string; checkError: string | null }

export type UpdateInfo = {
  currentVersion: string
  enabled: boolean
  latest: Release | null
  /** Releases newer than the installed one, newest first. */
  releases: Release[]
  releasesUrl: string
  updateAvailable: boolean
  canUpdate: boolean
  blockedReason: string | null
  manualSteps: string[]
  checkError: string | null
}

export type UpdateJob = { token: string; from: string; to: string; installKind?: 'trial' | 'server' }

export type UpdateStep = {
  id: string
  label: string
  state: 'pending' | 'running' | 'done' | 'failed'
  detail?: string
}

export type UpdateProgress = {
  state: 'waiting' | 'running' | 'restarting' | 'succeeded' | 'failed' | 'rollback-failed'
  from: string
  to: string
  steps: UpdateStep[]
  message: string
  log: string[]
  rolledBack: boolean
  installKind?: 'trial' | 'server'
  paused?: boolean
  startedAt?: string | null
  pausedAt?: string | null
  finishedAt?: string | null
}

/** The updater looked first and said no: local changes, not a git clone, and so on. Nothing was changed. */
export class UpdateRefused extends Error {
  readonly manualSteps: string[]

  constructor(message: string, manualSteps: string[]) {
    super(message)
    this.name = 'UpdateRefused'
    this.manualSteps = manualSteps
  }
}

export function getVersionHistory(workspaceId: string) {
  return apiRequest<VersionHistory>(`${ApiRoute.updates.history}?${queryString({ workspace_id: workspaceId })}`)
}

export async function startUpdate(workspaceId: string, version: string) {
  try {
    return await apiRequest<UpdateJob>(`${ApiRoute.updates.collection}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { version } })
  } catch (error) {
    const cause = error instanceof ApiError ? error.cause : null
    const detail = isAxiosError<{ detail?: { message?: string; manualSteps?: string[] } }>(cause) ? cause.response?.data?.detail : undefined
    if (detail?.message) throw new UpdateRefused(detail.message, detail.manualSteps ?? [])
    throw error
  }
}

// No sign-in: the database may be restarting. The token identifies who started the update.
export function getUpdateProgress(token: string) {
  return apiRequest<UpdateProgress>(ApiRoute.updates.progress, { headers: { 'X-Update-Token': token }, timeout: 5000 }, false)
}
