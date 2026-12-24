import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { stopProcessGroup } from '../../../scripts/process-group.ts'

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('@regression stopping a screenshot server also stops the vite process under its pnpm wrapper', async () => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  // A shell with a grandchild stands in for pnpm exec -> vite preview: the wrapper is the direct child.
  const child = spawn('sh', ['-c', 'sleep 120 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  const grandchild = await new Promise<number>((resolve, reject) => {
    child.stdout!.once('data', (data: Buffer) => resolve(Number(String(data).trim())))
    child.once('error', reject)
  })
  try {
    expect(alive(grandchild)).toBe(true)
    await stopProcessGroup(child)
    await expect.poll(() => alive(grandchild), { timeout: 5_000 }).toBe(false)
  } finally {
    try { process.kill(grandchild, 'SIGKILL') } catch { /* already gone */ }
  }
})
