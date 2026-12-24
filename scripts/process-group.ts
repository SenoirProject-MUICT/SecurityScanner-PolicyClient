import type { ChildProcess } from 'node:child_process'

// pnpm exec runs vite in its own child, so signalling only the wrapper leaves vite running and the
// script waits on it forever. Stop the whole process group, which the caller starts with detached: true.
export async function stopProcessGroup(child: ChildProcess, graceMs = 3000): Promise<void> {
  const signal = (name: NodeJS.Signals) => {
    try { process.kill(-child.pid!, name) } catch { /* the group has already exited */ }
  }
  signal('SIGTERM')
  const exited = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), graceMs)
    child.once('exit', () => { clearTimeout(timer); resolve(true) })
  })
  if (!(await exited)) signal('SIGKILL')
  child.unref()
}
