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

// A detached group no longer gets the terminal's Ctrl+C, so the script ends it itself, on normal exit
// too. Returns a function that removes these handlers once stopProcessGroup has run.
export function stopGroupOnExit(child: ChildProcess): () => void {
  const groupKill = () => {
    try { process.kill(-child.pid!, 'SIGTERM') } catch { /* the group has already exited */ }
  }
  const dispose = () => {
    process.off('exit', groupKill)
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
  }
  const onSignal = (signal: NodeJS.Signals) => {
    dispose()
    groupKill()
    // Re-raise so the script ends with the signal's usual exit status.
    process.kill(process.pid, signal)
  }
  const onSigint = () => onSignal('SIGINT')
  const onSigterm = () => onSignal('SIGTERM')
  process.on('exit', groupKill)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  return dispose
}
