import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { root } from './env'

/** Present while a stack started by these tests is running, so teardown only stops its own. */
export const ownerMarker = path.join(root, '.verify/e2e-owns-stack')

export function runVerifyScript(script: 'up.sh' | 'down.sh' | 'doctor.sh', env: Record<string, string> = {}) {
  const PATH = `${path.join(root, 'apps/backend/node_modules/.bin')}:${process.env.PATH}`
  execFileSync(path.join(root, '.claude/skills/verify/scripts', script), { cwd: root, env: { ...process.env, PATH, ...env }, stdio: 'inherit' })
}
