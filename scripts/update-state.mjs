// What the updater, `pnpm start` and the API share, in .update/ (ignored by git). Node built-ins only.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { root } from './lib.mjs'

export const updateDir = path.join(root, '.update')
export const statusFile = path.join(updateDir, 'status.json')
export const requestFile = path.join(updateDir, 'request.json')
export const lockFile = path.join(updateDir, 'lock')
export const logFile = path.join(updateDir, 'update.log')
export const backupDir = path.join(updateDir, 'backups')

export function prepareUpdateDir() {
  // Holds database backups, so only this user may read it.
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export const readStatus = () => readJson(statusFile)

export function writeStatus(status) {
  prepareUpdateDir()
  // Renamed into place: the API reads this file while it is being written.
  writeFileSync(`${statusFile}.tmp`, JSON.stringify(status, null, 2), { mode: 0o600 })
  renameSync(`${statusFile}.tmp`, statusFile)
}

// The app answered after an update (or after undoing one).
export function finishRestart() {
  const status = readStatus()
  if (status?.state !== 'restarting') return
  const steps = status.steps.map((step) => (step.id === 'restart' ? { ...step, state: 'done' } : step))
  writeStatus({ ...status, steps, state: status.rolledBack ? 'failed' : 'succeeded', finishedAt: new Date().toISOString() })
}

export function takeRequest() {
  const request = existsSync(requestFile) ? readJson(requestFile) : null
  rmSync(requestFile, { force: true })
  return request
}

export function updaterRunning() {
  if (!existsSync(lockFile)) return false
  try {
    process.kill(Number(readFileSync(lockFile, 'utf8')), 0)
    return true
  } catch {
    return false
  }
}
