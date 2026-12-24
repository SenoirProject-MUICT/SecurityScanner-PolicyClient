import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stopGroupOnExit, stopProcessGroup } from '../../../scripts/process-group.ts'

// Only a real pid: process.kill(0, ...) signals the whole group, which includes the test runner.
const alive = (pid: number) => {
  if (pid <= 0) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

const killPid = (pid: number) => {
  if (pid <= 0) return
  try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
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
    killPid(grandchild)
  }
})

test('@regression interrupting the screenshot script also stops its server group', async () => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zentra-stop-group-'))
  const script = path.join(dir, 'owner.ts')
  const groupModule = path.resolve(__dirname, '../../../scripts/process-group.ts')
  // Stands in for the screenshot script: it starts a detached server group, then waits to be interrupted.
  writeFileSync(script, [
    `import { spawn } from 'node:child_process'`,
    `import { stopGroupOnExit } from ${JSON.stringify(groupModule)}`,
    `const child = spawn('sh', ['-c', 'sleep 120 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })`,
    `stopGroupOnExit(child)`,
    `child.stdout.once('data', (data) => { console.log('GRANDCHILD ' + String(data).trim()); })`,
    `setInterval(() => {}, 1000)`,
  ].join('\n'))
  const owner = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  let grandchild = 0
  let stdout = ''
  owner.stdout!.on('data', (data: Buffer) => { stdout += data; })
  try {
    await expect.poll(() => { const match = stdout.match(/GRANDCHILD (\d+)/); if (match) grandchild = Number(match[1]); return grandchild }, { timeout: 15_000 }).toBeGreaterThan(0)
    expect(alive(grandchild)).toBe(true)
    owner.kill('SIGINT')
    await expect.poll(() => alive(grandchild), { timeout: 5_000 }).toBe(false)
  } finally {
    try { owner.kill('SIGKILL') } catch { /* already gone */ }
    killPid(grandchild)
    rmSync(dir, { recursive: true, force: true })
  }
})
