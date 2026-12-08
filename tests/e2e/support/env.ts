import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const root = path.resolve(__dirname, '../../..')
export const runDir = path.join(root, '.verify/run')

/** What the verify skill's up.sh recorded about the running stack, if one is running. */
export function readStack(): Record<string, string> | null {
  const file = path.join(runDir, 'env')
  if (!existsSync(file)) return null
  return Object.fromEntries(readFileSync(file, 'utf8').trim().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2)))
}

export const mockUrl = `http://localhost:${process.env.E2E_MOCK_PORT ?? 5391}`
export const stackWebUrl = readStack()?.VERIFY_WEB_URL ?? `http://127.0.0.1:${process.env.VERIFY_WEB_PORT ?? 5273}`
